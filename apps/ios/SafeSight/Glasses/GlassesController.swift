import Foundation
import MWDATCamera
import MWDATCore
import MWDATInputs
import Observation

/// Everything that talks to the Meta glasses, through the Wearables Device Access Toolkit.
///
/// Sequence (from Meta's CameraAccess and BirdSpotter samples, DAT 1.1.0):
///   1. `Wearables.configure()` at launch (SafeSightApp).
///   2. Register the app with Meta AI once (`startRegistration`). With Developer Mode
///      on in the Meta AI app, no Developer Center app ID is needed.
///   3. `createSession(deviceSelector:)` -> `start()` -> wait for `.started`.
///   4. Camera: a cold camera only wakes when a child asks, and a standalone Photo cannot
///      do the asking. So a tiny video stream is started to wake the sensor, Photo is
///      started once frames flow, and the stream is stopped once Photo is `.started`.
///      Stream and Photo cannot run at the same time.
///   5. Inputs (experimental): the capture button arrives as `.capture(press, source, _)`.
@MainActor
@Observable
final class GlassesController {
  enum Status: Equatable {
    case notRegistered, registering, waitingForGlasses, connecting, ready, stopped
    case failed(String)

    var label: String {
      switch self {
      case .notRegistered: return "Not connected to Meta AI"
      case .registering: return "Connecting to Meta AI…"
      case .waitingForGlasses: return "Waiting for glasses"
      case .connecting: return "Starting glasses…"
      case .ready: return "Glasses ready"
      case .stopped: return "Glasses session stopped"
      case .failed(let why): return why
      }
    }
  }

  enum GlassesError: LocalizedError {
    case notReady, cameraPermission, timeout, captureFailed(String)
    var errorDescription: String? {
      switch self {
      case .notReady: return "The glasses camera is not ready yet."
      case .cameraPermission: return "Camera access for SafeSight is off in the Meta AI app."
      case .timeout: return "The photo did not arrive from the glasses."
      case .captureFailed(let why): return "Photo failed: \(why)"
      }
    }
  }

  private(set) var status: Status = .notRegistered
  private(set) var registrationState: RegistrationState
  private(set) var hasGlasses = false
  private(set) var photoReady = false
  private(set) var buttonsAvailable = false

  /// Called on the main actor when the wearer presses the capture button.
  var onCaptureButton: ((CapturePressType) -> Void)?

  private let wearables: any WearablesInterface
  private var session: DeviceSession?
  private var camera: MWDATCamera.Camera?
  private var sessionTokens = ListenerTokenBag()
  private var cameraTokens = ListenerTokenBag()
  private var inputsTask: Task<Void, Never>?
  private var pendingPhoto: CheckedContinuation<Data, Error>?
  private var photoStartRequested = false
  private var watchers: [Task<Void, Never>] = []

  init(wearables: any WearablesInterface = Wearables.shared) {
    self.wearables = wearables
    self.registrationState = wearables.registrationState
    updateStatusFromRegistration()
    watchers.append(Task { [weak self] in
      guard let stream = self?.wearables.registrationStateStream() else { return }
      for await state in stream {
        guard let self else { return }
        self.registrationState = state
        self.updateStatusFromRegistration()
      }
    })
    watchers.append(Task { [weak self] in
      guard let stream = self?.wearables.devicesStream() else { return }
      for await devices in stream {
        self?.hasGlasses = !devices.isEmpty
      }
    })
  }

  // MARK: Registration (once per phone)

  /// Opens the Meta AI app so the wearer approves SafeSight. Meta AI calls back via safesight://
  func register() async {
    status = .registering
    do {
      try await wearables.startRegistration()
    } catch {
      status = .failed("Meta AI registration failed: \(String(describing: error))")
    }
  }

  /// Forward Meta AI callback URLs here (from `.onOpenURL`).
  func handle(url: URL) async {
    guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
          components.queryItems?.contains(where: { $0.name == "metaWearablesAction" }) == true else { return }
    do {
      _ = try await Wearables.shared.handleUrl(url)
    } catch {
      status = .failed("Meta AI callback failed: \(String(describing: error))")
    }
  }

  // MARK: Session

  /// Starts a session with the connected glasses. Call after the microphone route is set
  /// (VoiceRecorder.prepare), because the HFP route must settle before the camera starts.
  func connect() async {
    guard registrationState == .registered else { status = .notRegistered; return }
    guard session == nil else { return }
    do {
      if try await wearables.checkPermissionStatus(.camera) != .granted {
        guard try await wearables.requestPermission(.camera) == .granted else {
          status = .failed(GlassesError.cameraPermission.localizedDescription)
          return
        }
      }
    } catch {
      status = .failed("Camera permission check failed: \(String(describing: error))")
      return
    }

    status = .connecting
    do {
      let newSession = try wearables.createSession(deviceSelector: AutoDeviceSelector(wearables: wearables))
      session = newSession
      newSession.statePublisher.listen { [weak self] state in
        Task { @MainActor in self?.sessionStateChanged(state) }
      }.store(in: sessionTokens)
      newSession.errorPublisher.listen { [weak self] error in
        Task { @MainActor in self?.status = .failed("Glasses: \(String(describing: error))") }
      }.store(in: sessionTokens)
      try newSession.start()
    } catch {
      session = nil
      status = hasGlasses ? .failed("Could not start the glasses: \(String(describing: error))") : .waitingForGlasses
    }
  }

  func disconnect() {
    inputsTask?.cancel()
    inputsTask = nil
    camera?.stop()
    camera = nil
    session?.stop()
    session = nil
    sessionTokens = ListenerTokenBag()
    cameraTokens = ListenerTokenBag()
    photoReady = false
    photoStartRequested = false
    buttonsAvailable = false
    failPendingPhoto(GlassesError.notReady)
    updateStatusFromRegistration()
  }

  private func sessionStateChanged(_ state: DeviceSessionState) {
    switch state {
    case .started:
      attachCameraIfNeeded()
      attachInputsIfNeeded()
      status = photoReady ? .ready : .connecting
    case .stopped:
      session = nil
      camera = nil
      sessionTokens = ListenerTokenBag()
      cameraTokens = ListenerTokenBag()
      inputsTask?.cancel()
      inputsTask = nil
      photoReady = false
      photoStartRequested = false
      buttonsAvailable = false
      failPendingPhoto(GlassesError.notReady)
      status = .stopped
    default:
      break // starting, paused, stopping
    }
  }

  // MARK: Camera: wake with a small stream, then hand the sensor to Photo

  private func attachCameraIfNeeded() {
    guard camera == nil, let session else { return }
    let config = StreamConfiguration(videoCodec: VideoCodec.hvc1, resolution: StreamingResolution.low, frameRate: 7)
    guard let newCamera = try? session.addCamera(config: config) else {
      status = .failed("The glasses camera would not start.")
      return
    }
    camera = newCamera
    let photo = newCamera.photo

    photo.statePublisher.listen { [weak self] state in
      Task { @MainActor in
        guard let self else { return }
        switch state {
        case .started:
          self.photoReady = true
          self.status = .ready
          // The stream has done its job (waking the sensor). Photo needs the sensor alone.
          self.camera?.stream.stop()
        case .stopped, .stopping:
          self.photoReady = false
          self.photoStartRequested = false
          self.failPendingPhoto(GlassesError.notReady)
        default:
          break
        }
      }
    }.store(in: cameraTokens)

    photo.photoDataPublisher.listen { [weak self] capture in
      let data = capture.imageData
      Task { @MainActor in self?.resolvePendingPhoto(data) }
    }.store(in: cameraTokens)

    photo.errorPublisher.listen { [weak self] error in
      Task { @MainActor in self?.failPendingPhoto(GlassesError.captureFailed(String(describing: error))) }
    }.store(in: cameraTokens)

    newCamera.stream.statePublisher.listen { [weak self] state in
      Task { @MainActor in
        guard let self, state == .streaming, !self.photoStartRequested else { return }
        // Frames prove the sensor is awake: now Photo can start.
        self.photoStartRequested = true
        self.camera?.photo.start()
      }
    }.store(in: cameraTokens)

    newCamera.stream.start()
  }

  /// Takes one still photo on the glasses and returns the image bytes (JPEG or HEIC).
  func capturePhoto() async throws -> Data {
    guard photoReady, let photo = camera?.photo else { throw GlassesError.notReady }
    failPendingPhoto(GlassesError.captureFailed("a new photo was requested"))
    let timeout = Task { @MainActor [weak self] in
      try? await Task.sleep(for: .seconds(15))
      if !Task.isCancelled { self?.failPendingPhoto(GlassesError.timeout) }
    }
    defer { timeout.cancel() }
    return try await withCheckedThrowingContinuation { continuation in
      pendingPhoto = continuation
      // Large (1080p class) keeps the Bluetooth transfer to a few seconds. Use .full for 12 MP.
      photo.capturePhoto(resolution: .large, quality: .high)
    }
  }

  private func resolvePendingPhoto(_ data: Data) {
    pendingPhoto?.resume(returning: data)
    pendingPhoto = nil
  }

  private func failPendingPhoto(_ error: Error) {
    pendingPhoto?.resume(throwing: error)
    pendingPhoto = nil
  }

  // MARK: Capture button (experimental Inputs)

  private func attachInputsIfNeeded() {
    guard inputsTask == nil, let session else { return }
    let configuration = InputsConfiguration(sources: [.captureButton], consumeBack: false)
    guard let inputs = try? session.addInputs(configuration: configuration) else {
      buttonsAvailable = false // not offered on this pair, or not approved: use the phone buttons
      return
    }
    buttonsAvailable = true
    let events = inputs.events
    inputsTask = Task { [weak self] in
      for await event in events {
        if case let .capture(pressType, source, _) = event, source == .captureButton {
          self?.onCaptureButton?(pressType)
        }
      }
    }
  }

  private func updateStatusFromRegistration() {
    switch registrationState {
    case .registered:
      if session == nil { status = hasGlasses ? .stopped : .waitingForGlasses }
    case .registering:
      status = .registering
    default:
      status = .notRegistered
    }
  }
}
