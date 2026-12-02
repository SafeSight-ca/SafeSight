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
///   4. Camera: `addCamera` on the started session, then a small video stream (low
///      resolution, few frames). While it streams, `stream.capturePhoto(format: .jpeg)` takes a
///      still and delivers it on `stream.photoDataPublisher` (the in-stream photo path in
///      Meta's CameraAccess sample and camera-streaming guide; the standalone `camera.photo`
///      path is experimental, needs Developer Center camera approval, and cannot share the
///      sensor with a running stream, so it is not used).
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
    case notReady, cameraPermission, timeout, busy, captureFailed(String)
    var errorDescription: String? {
      switch self {
      case .notReady: return "The glasses camera is not ready yet."
      case .cameraPermission: return "Camera access for SafeSight is off in the Meta AI app."
      case .timeout: return "The photo did not arrive from the glasses."
      case .busy: return "The glasses are still busy with the last photo. Try again."
      case .captureFailed(let why): return "Photo failed: \(why)"
      }
    }
  }

  private(set) var status: Status = .notRegistered
  private(set) var registrationState: RegistrationState
  private(set) var hasGlasses = false
  private(set) var photoReady = false
  /// What the glasses camera is doing, for the screen ("Camera waiting for the glasses" ...).
  private(set) var cameraNote: String?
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
    cameraNote = nil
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
      cameraNote = nil
      buttonsAvailable = false
      failPendingPhoto(GlassesError.notReady)
      status = .stopped
    default:
      break // starting, paused, stopping
    }
  }

  // MARK: Camera: a small stream; photos are taken from it

  private func attachCameraIfNeeded() {
    guard camera == nil, let session else { return }
    // Low resolution and few frames: the stream only keeps the camera ready for stills,
    // and costs little battery and Bluetooth/Wi-Fi bandwidth. Valid rates: 2, 7, 15, 24, 30.
    let config = StreamConfiguration(videoCodec: VideoCodec.hvc1, resolution: StreamingResolution.low, frameRate: 7)
    do {
      guard let newCamera = try session.addCamera(config: config) else {
        status = .failed("The glasses camera would not start. Press Stop, then Start.")
        return
      }
      camera = newCamera
      let stream = newCamera.stream

      // Subscribe before start() so no state change is missed.
      stream.statePublisher.listen { [weak self] state in
        Task { @MainActor in self?.streamStateChanged(state) }
      }.store(in: cameraTokens)

      stream.photoDataPublisher.listen { [weak self] photo in
        let data = photo.data
        Task { @MainActor in self?.resolvePendingPhoto(data) }
      }.store(in: cameraTokens)

      stream.errorPublisher.listen { [weak self] error in
        let why = error.localizedDescription
        Task { @MainActor in
          guard let self else { return }
          self.cameraNote = why
          self.failPendingPhoto(GlassesError.captureFailed(why))
        }
      }.store(in: cameraTokens)

      cameraNote = "Starting the glasses camera…"
      stream.start()
    } catch {
      camera = nil
      status = .failed("The glasses camera would not start: \(error.localizedDescription)")
    }
  }

  private func streamStateChanged(_ state: StreamState) {
    switch state {
    case .streaming:
      photoReady = true
      cameraNote = nil
      status = .ready
    case .waitingForDevice:
      photoReady = false
      cameraNote = "Camera waiting for the glasses (open the arms and put them on)."
    case .paused:
      // Paused briefly, for example while a photo is taken: keep what we have.
      break
    case .stopped:
      // The stream ended on its own (error, glasses off): detach the camera so Start can add it again.
      photoReady = false
      camera?.stop()
      camera = nil
      cameraTokens = ListenerTokenBag()
      failPendingPhoto(GlassesError.notReady)
      if session != nil { cameraNote = cameraNote ?? "The glasses camera stopped. Press Stop, then Start." }
    default:
      break // starting, stopping
    }
  }

  /// Takes one still photo on the glasses and returns the image bytes (JPEG).
  func capturePhoto() async throws -> Data {
    guard photoReady, let stream = camera?.stream else { throw GlassesError.notReady }
    guard pendingPhoto == nil else { throw GlassesError.busy }
    let timeout = Task { @MainActor [weak self] in
      try? await Task.sleep(for: .seconds(15))
      if !Task.isCancelled { self?.failPendingPhoto(GlassesError.timeout) }
    }
    defer { timeout.cancel() }
    return try await withCheckedThrowingContinuation { continuation in
      pendingPhoto = continuation
      // false: the capture did not start (another one is in flight), so no photo will come.
      if !stream.capturePhoto(format: .jpeg) {
        failPendingPhoto(GlassesError.busy)
      }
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
