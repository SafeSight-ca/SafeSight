import AVFoundation

/// Speaks Safi's replies. With the audio session on Bluetooth HFP, the voice
/// comes out of the glasses speakers.
///
/// Safi's own voice comes from the server (/api/tts, Fish Audio), the same voice as
/// the dashboard. If that is not set up, slow, or the phone is offline, the phone's
/// own voice says it instead, so a reply is never lost.
@MainActor
final class Speaker: NSObject, AVSpeechSynthesizerDelegate, AVAudioPlayerDelegate {
  /// Gets Safi's voice for a text: MP3 bytes, or nil when the server has no voice set up.
  typealias VoiceSource = @Sendable (String) async throws -> Data?

  private let synthesizer = AVSpeechSynthesizer()
  private var player: AVAudioPlayer?
  private var finished: CheckedContinuation<Void, Never>?
  private let voiceSource: VoiceSource?
  /// Short fixed phrases ("Go ahead.") are kept, so they play at once.
  private var cache: [String: Data] = [:]
  /// After the server says "no voice set up" (or fails), use the phone's voice for a while.
  private var serverVoiceOffUntil: Date?

  /// Which voice spoke last, for the phone screen.
  private(set) var lastVoice: String = "—"

  init(voiceSource: VoiceSource? = nil) {
    self.voiceSource = voiceSource
    super.init()
    synthesizer.delegate = self
    // Keep our own audio session (playAndRecord + HFP) instead of the system's.
    synthesizer.usesApplicationAudioSession = true
  }

  /// Speaks and returns when done, so recording never picks up our own voice.
  func say(_ text: String) async {
    let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else { return }
    stop()
    if let audio = await safiVoice(for: text), let p = makePlayer(audio) {
      var played = true
      await withCheckedContinuation { continuation in
        finished = continuation
        player = p
        if !p.play() { played = false; player = nil; finishCurrent() }
      }
      if played { lastVoice = "Safi"; return }
    }
    lastVoice = "Phone voice"
    let utterance = AVSpeechUtterance(string: text)
    utterance.voice = AVSpeechSynthesisVoice(language: "en-US")
    utterance.rate = AVSpeechUtteranceDefaultSpeechRate * 1.02
    await withCheckedContinuation { continuation in
      finished = continuation
      synthesizer.speak(utterance)
    }
  }

  /// Fetches the fixed phrases ahead of time, so the first "Go ahead." is not slow.
  func warmUp(_ phrases: [String]) async {
    for p in phrases where cache[p] == nil {
      guard let data = await safiVoice(for: p) else { return }
      cache[p] = data
    }
  }

  func stop() {
    if synthesizer.isSpeaking { synthesizer.stopSpeaking(at: .immediate) }
    player?.stop()
    player = nil
    finishCurrent()
  }

  // MARK: Safi's voice

  private func safiVoice(for text: String) async -> Data? {
    if let hit = cache[text] { return hit }
    guard let voiceSource else { return nil }
    if let until = serverVoiceOffUntil, until > Date() { return nil }
    do {
      // Never keep the wearer waiting long for a voice: after 6 s, use the phone's.
      let data = try await withTimeout(seconds: 6) { try await voiceSource(text) }
      guard let data else {
        serverVoiceOffUntil = Date().addingTimeInterval(10 * 60) // not set up on the server
        return nil
      }
      if text.count <= 60 {
        if cache.count > 40 { cache.removeAll() }
        cache[text] = data
      }
      return data
    } catch {
      serverVoiceOffUntil = Date().addingTimeInterval(60) // offline or slow: try again in a minute
      return nil
    }
  }

  private func makePlayer(_ data: Data) -> AVAudioPlayer? {
    guard let p = try? AVAudioPlayer(data: data) else { return nil }
    p.delegate = self
    p.prepareToPlay()
    return p
  }

  private func finishCurrent() {
    finished?.resume()
    finished = nil
  }

  nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
    Task { @MainActor in self.finishCurrent() }
  }

  nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
    Task { @MainActor in self.finishCurrent() }
  }

  nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
    Task { @MainActor in
      if self.player === player { self.player = nil }
      self.finishCurrent()
    }
  }

  nonisolated func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
    Task { @MainActor in
      if self.player === player { self.player = nil }
      self.finishCurrent()
    }
  }
}

struct TimeoutError: Error {}

/// Runs `work`, or throws TimeoutError after `seconds`.
func withTimeout<T: Sendable>(seconds: Double, _ work: @escaping @Sendable () async throws -> T) async throws -> T {
  try await withThrowingTaskGroup(of: T.self) { group in
    group.addTask { try await work() }
    group.addTask {
      try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
      throw TimeoutError()
    }
    defer { group.cancelAll() }
    guard let first = try await group.next() else { throw TimeoutError() }
    return first
  }
}
