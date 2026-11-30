import AVFoundation

/// Speaks short replies. With the audio session on Bluetooth HFP, the voice
/// comes out of the glasses speakers.
@MainActor
final class Speaker: NSObject, AVSpeechSynthesizerDelegate {
  private let synthesizer = AVSpeechSynthesizer()
  private var finished: CheckedContinuation<Void, Never>?

  override init() {
    super.init()
    synthesizer.delegate = self
    // Keep our own audio session (playAndRecord + HFP) instead of the system's.
    synthesizer.usesApplicationAudioSession = true
  }

  /// Speaks and returns when done, so recording never picks up our own voice.
  func say(_ text: String) async {
    guard !text.isEmpty else { return }
    stop()
    let utterance = AVSpeechUtterance(string: text)
    utterance.voice = AVSpeechSynthesisVoice(language: "en-US")
    utterance.rate = AVSpeechUtteranceDefaultSpeechRate * 1.02
    await withCheckedContinuation { continuation in
      finished = continuation
      synthesizer.speak(utterance)
    }
  }

  func stop() {
    if synthesizer.isSpeaking { synthesizer.stopSpeaking(at: .immediate) }
    finished?.resume()
    finished = nil
  }

  nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
    Task { @MainActor in self.finishCurrent() }
  }

  nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
    Task { @MainActor in self.finishCurrent() }
  }

  private func finishCurrent() {
    finished?.resume()
    finished = nil
  }
}
