import AVFoundation
import Foundation

/// Records short voice notes from the glasses microphone (Bluetooth HFP),
/// falling back to the phone microphone when no glasses are connected.
///
/// Meta's rules this follows (docs: "Microphones and speakers"):
/// - category .playAndRecord with Bluetooth HFP allowed, HFP chosen as the input;
/// - the HFP route must settle BEFORE a glasses camera stream starts, so
///   `prepare()` runs before the glasses session is connected;
/// - if the route changes, the engine stops: reinstall the tap and restart.
///
/// The engine keeps running while the app is in use; audio is only written to
/// a file between `startRecording()` and the stop (silence, time limit, or `stop()`).
final class VoiceRecorder: @unchecked Sendable {
  struct Result { let url: URL; let duration: TimeInterval; let heardSpeech: Bool }

  enum RecorderError: LocalizedError {
    case permissionDenied, notPrepared, fileFailed(String)
    var errorDescription: String? {
      switch self {
      case .permissionDenied: return "Microphone access is off. Turn it on in Settings > SafeSight."
      case .notPrepared: return "The microphone is not ready yet."
      case .fileFailed(let why): return "Could not record: \(why)"
      }
    }
  }

  /// Plain-language name of the microphone in use, for the screen.
  private(set) var inputName: String = "—"
  var usingGlasses: Bool { inputName.localizedCaseInsensitiveContains("bluetooth") || isHFP }

  private let engine = AVAudioEngine()
  private let lock = NSLock()
  private var file: AVAudioFile?
  private var fileURL: URL?
  private var startedAt = Date()
  private var lastSpeechAt: Date?
  private var heardSpeech = false
  private var noiseFloor: Float = 0.003
  private var finish: CheckedContinuation<Result, Error>?
  private var limits = (maxSeconds: 12.0, silenceSeconds: 1.2, waitForSpeechSeconds: 6.0)
  private var isHFP = false
  private var prepared = false
  private var configObserver: NSObjectProtocol?

  /// Asks for the microphone, routes audio to the glasses, starts the engine.
  func prepare() async throws {
    guard await AVAudioApplication.requestRecordPermission() else { throw RecorderError.permissionDenied }
    let session = AVAudioSession.sharedInstance()
    var options: AVAudioSession.CategoryOptions = []
    if #available(iOS 26.0, *) {
      options.insert(.allowBluetoothHFP)
    } else {
      options.insert(.allowBluetooth)
    }
    try session.setCategory(.playAndRecord, mode: .default, options: options)
    try session.setActive(true, options: .notifyOthersOnDeactivation)
    if let hfp = session.availableInputs?.first(where: { $0.portType == .bluetoothHFP }) {
      try? session.setPreferredInput(hfp)
    }
    try startEngine()
    // Meta: give the HFP route about two seconds to settle before starting the camera.
    try? await Task.sleep(for: .seconds(2))
    refreshRouteName()
    if configObserver == nil {
      configObserver = NotificationCenter.default.addObserver(
        forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil
      ) { [weak self] _ in
        try? self?.startEngine()
        self?.refreshRouteName()
      }
    }
    prepared = true
  }

  /// Records until the speaker stops talking (or the time limit). Returns the WAV file.
  func record(maxSeconds: Double = 12, silenceSeconds: Double = 1.2) async throws -> Result {
    guard prepared else { throw RecorderError.notPrepared }
    if !engine.isRunning { try startEngine() }
    let format = engine.inputNode.outputFormat(forBus: 0)
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("voice-\(UUID().uuidString).wav")
    let settings: [String: Any] = [
      AVFormatIDKey: kAudioFormatLinearPCM,
      AVSampleRateKey: format.sampleRate,
      AVNumberOfChannelsKey: format.channelCount,
      AVLinearPCMBitDepthKey: 16,
      AVLinearPCMIsFloatKey: false,
      AVLinearPCMIsBigEndianKey: false,
    ]
    let newFile: AVAudioFile
    do {
      newFile = try AVAudioFile(forWriting: url, settings: settings, commonFormat: format.commonFormat, interleaved: format.isInterleaved)
    } catch {
      throw RecorderError.fileFailed(error.localizedDescription)
    }
    return try await withCheckedThrowingContinuation { continuation in
      lock.lock()
      finish?.resume(throwing: CancellationError())
      file = newFile
      fileURL = url
      startedAt = Date()
      lastSpeechAt = nil
      heardSpeech = false
      limits = (maxSeconds, silenceSeconds, 6.0)
      finish = continuation
      lock.unlock()
    }
  }

  /// Ends the current recording now (the on-screen Stop button).
  func stop() { complete() }

  private func startEngine() throws {
    let input = engine.inputNode
    input.removeTap(onBus: 0)
    let format = input.outputFormat(forBus: 0)
    guard format.sampleRate > 0 else { throw RecorderError.fileFailed("no microphone input") }
    input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
      self?.handle(buffer)
    }
    engine.prepare()
    if !engine.isRunning { try engine.start() }
  }

  private func refreshRouteName() {
    let input = AVAudioSession.sharedInstance().currentRoute.inputs.first
    lock.lock()
    isHFP = input?.portType == .bluetoothHFP
    inputName = input.map { $0.portType == .bluetoothHFP ? "Glasses mic (\($0.portName))" : "Phone mic (\($0.portName))" } ?? "No microphone"
    lock.unlock()
  }

  /// Runs on the audio thread for every buffer.
  private func handle(_ buffer: AVAudioPCMBuffer) {
    let level = Self.rms(buffer)
    lock.lock()
    guard let file else {
      // Not recording: learn the background noise level.
      noiseFloor = noiseFloor * 0.95 + min(level, 0.05) * 0.05
      lock.unlock()
      return
    }
    do { try file.write(from: buffer) } catch { /* keep going; the file may be short */ }
    let now = Date()
    let threshold = max(0.01, noiseFloor * 3)
    if level > threshold { lastSpeechAt = now; heardSpeech = true }
    let elapsed = now.timeIntervalSince(startedAt)
    let silentFor = lastSpeechAt.map { now.timeIntervalSince($0) } ?? 0
    let done = elapsed >= limits.maxSeconds
      || (heardSpeech && silentFor >= limits.silenceSeconds)
      || (!heardSpeech && elapsed >= limits.waitForSpeechSeconds)
    lock.unlock()
    if done { complete() }
  }

  private func complete() {
    lock.lock()
    guard let continuation = finish, let url = fileURL else { lock.unlock(); return }
    let result = Result(url: url, duration: Date().timeIntervalSince(startedAt), heardSpeech: heardSpeech)
    file = nil // closes the WAV file
    fileURL = nil
    finish = nil
    lock.unlock()
    continuation.resume(returning: result)
  }

  private static func rms(_ buffer: AVAudioPCMBuffer) -> Float {
    let frames = Int(buffer.frameLength)
    guard frames > 0 else { return 0 }
    if let data = buffer.floatChannelData?[0] {
      var sum: Float = 0
      for i in 0..<frames { sum += data[i] * data[i] }
      return (sum / Float(frames)).squareRoot()
    }
    if let data = buffer.int16ChannelData?[0] {
      var sum: Float = 0
      for i in 0..<frames { let v = Float(data[i]) / 32768; sum += v * v }
      return (sum / Float(frames)).squareRoot()
    }
    return 0
  }
}
