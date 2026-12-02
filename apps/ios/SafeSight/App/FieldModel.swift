import Foundation
import MWDATInputs
import Observation
import UIKit

/// The field workflow for phase 2 (no agent yet: fixed commands).
///
/// Capture (capture button short press, or the Capture button):
///   photo from the glasses + "Go ahead" + voice note -> upload both -> /voice capture
///   -> spoken reply. If something required is missing, the reply asks ONE question and
///   the answer is recorded right away (mode "answer").
/// Ask (capture button double press, or the Ask button):
///   "Go ahead" + voice note -> /voice ask -> spoken reply ("what is still open here").
///
/// Capture first: the photo and audio are uploaded before speech-to-text runs, so a
/// failed transcription never loses evidence.
@MainActor
@Observable
final class FieldModel {
  struct Turn: Identifiable {
    let id = UUID()
    let time = Date()
    let kind: String
    let heard: String
    let reply: String
    let photo: UIImage?
  }

  enum Phase: Equatable {
    case idle, takingPhoto, listening, sending, speaking
    var label: String {
      switch self {
      case .idle: return "Ready"
      case .takingPhoto: return "Taking photo…"
      case .listening: return "Listening…"
      case .sending: return "Sending…"
      case .speaking: return "Speaking…"
      }
    }
  }

  // Setup
  private(set) var projects: [ProjectRef] = []
  var project: ProjectRef? { didSet { if project != oldValue { Task { await loadPlaces() } } } }
  private(set) var rooms: [Location] = []
  private(set) var assets: [Asset] = []
  var roomId: String? { didSet { if roomId != oldValue { assetId = nil } } }
  var assetId: String?
  private(set) var userName: String?

  // Live state
  private(set) var phase: Phase = .idle
  private(set) var display: String = "Ready"
  private(set) var turns: [Turn] = []
  private(set) var micName: String = "—"
  /// "Safi" (her own voice from the server) or "Phone voice" (the backup).
  private(set) var voiceName: String = "—"
  var errorMessage: String?

  // Alerts: new jobs, repairs to check, urgent hazards (from the server).
  private(set) var alerts: [AlertItem] = []
  var newAlerts: [AlertItem] { alerts.filter(\.isNew) }

  let glasses: GlassesController
  private let api: APIClient
  private let recorder = VoiceRecorder()
  private let speaker: Speaker
  private var audioReady = false

  var room: Location? { rooms.first { $0.id == roomId } }
  var asset: Asset? { assets.first { $0.id == assetId } }
  var roomAssets: [Asset] { assets.filter { $0.locationId == roomId } }
  var isBusy: Bool { phase != .idle }

  init(api: APIClient, glasses: GlassesController) {
    self.api = api
    self.glasses = glasses
    self.speaker = Speaker(voiceSource: { [api] text in try await api.speech(text) })
    glasses.onCaptureButton = { [weak self] press in
      guard let self, !self.isBusy else { return }
      switch press {
      case .shortPress: Task { await self.capture() }
      case .doublePress: Task { await self.ask() }
      default: break
      }
    }
  }

  // MARK: Setup

  func load() async {
    do {
      let me = try await api.me()
      userName = me.user.name
      projects = me.projects
      if project == nil { project = me.projects.first }
    } catch {
      errorMessage = error.localizedDescription
    }
    await refreshAlerts()
    // Safi's fixed phrases, fetched now so the first "Go ahead." plays at once.
    Task { await speaker.warmUp(Self.fixedPhrases) }
  }

  static let fixedPhrases = ["Photo. Go ahead.", "No glasses photo. Go ahead.", "Go ahead.",
                             "I didn't hear anything.", "Sorry, that was not sent. Please try again."]

  // MARK: Alerts

  /// Quietly reloads alerts (no error box: they are not worth interrupting work for).
  func refreshAlerts() async {
    if let fresh = try? await api.alerts() { alerts = fresh.alerts }
  }

  func markRead(_ alert: AlertItem) async {
    try? await api.markAlertsRead(ids: [alert.id])
    await refreshAlerts()
  }

  func markAllRead() async {
    let ids = newAlerts.map(\.id)
    guard !ids.isEmpty else { return }
    try? await api.markAlertsRead(ids: ids)
    await refreshAlerts()
  }

  private func loadPlaces() async {
    guard let project else { return }
    do {
      let places = try await api.places(projectId: project.id)
      rooms = places.locations.filter { $0.kind == "room" || $0.kind == "area" }.sorted { $0.name < $1.name }
      assets = places.assets
      if roomId == nil || !rooms.contains(where: { $0.id == roomId }) { roomId = rooms.first?.id }
    } catch {
      errorMessage = error.localizedDescription
    }
  }

  /// Microphone first (the Bluetooth route must settle), then the glasses session.
  func startGlasses() async {
    await prepareAudio()
    await glasses.connect()
  }

  private func prepareAudio() async {
    guard !audioReady else { return }
    do {
      try await recorder.prepare()
      audioReady = true
      micName = recorder.inputName
    } catch {
      errorMessage = error.localizedDescription
    }
  }

  // MARK: Turns

  func capture() async {
    guard let project, let roomId, !isBusy else { return }
    await prepareAudio()
    guard audioReady else { return }

    // Photo and voice run together: the photo transfers while the wearer talks.
    var photoTask: Task<Data?, Never>?
    if glasses.photoReady {
      phase = .takingPhoto
      photoTask = Task {
        do { return try await self.glasses.capturePhoto() } catch {
          // Say why, instead of silently saving the note without a photo.
          self.errorMessage = "No photo this time: \(error.localizedDescription)"
          return nil
        }
      }
    }
    // Speech is not required here: a photo with a silent note is still saved, and the
    // server answers with one question ("What is wrong?").
    guard let voice = await listen(prompt: glasses.photoReady ? "Photo. Go ahead." : "No glasses photo. Go ahead.",
                                   requireSpeech: photoTask == nil) else {
      _ = await photoTask?.value
      return
    }
    phase = .sending
    let capturedAt = Date()
    let photoData = await photoTask?.value
    do {
      let photoId: String? = try await photoData.asyncMap { data in
        try await api.saveEvidence(projectId: project.id, clientId: Self.newId(), kind: "photo", data: data,
                                   contentType: Self.imageType(data), locationId: roomId, assetId: assetId, capturedAt: capturedAt)
      }
      let voiceId = try await saveVoice(voice, project: project, roomId: roomId, at: capturedAt)
      let response = try await api.voice(projectId: project.id, VoiceRequest(
        mode: "capture", voiceEvidenceId: voiceId, photoEvidenceId: photoId, locationId: roomId,
        assetId: assetId, recordClientId: Self.newId()))
      record(kind: "Capture", heard: response.transcript, reply: response.message, photo: photoData.flatMap(UIImage.init(data:)))
      await reply(response.message)
      // One question at a time: answer it now while the context is fresh.
      if let recordId = response.recordId, let missing = response.missingFields, !missing.isEmpty {
        await answer(recordId: recordId, project: project, roomId: roomId)
      }
    } catch {
      await fail(error, whileDoing: "saving the capture")
    }
    phase = .idle
    await refreshAlerts()
  }

  func ask() async {
    guard let project, let roomId, !isBusy else { return }
    await prepareAudio()
    guard audioReady, let voice = await listen(prompt: "Go ahead.") else { return }
    phase = .sending
    do {
      let voiceId = try await saveVoice(voice, project: project, roomId: roomId, at: Date())
      let response = try await api.voice(projectId: project.id, VoiceRequest(mode: "ask", voiceEvidenceId: voiceId, locationId: roomId))
      record(kind: "Ask", heard: response.transcript, reply: response.message, photo: nil)
      await reply(response.message)
    } catch {
      await fail(error, whileDoing: "asking")
    }
    phase = .idle
    await refreshAlerts()
  }

  private func answer(recordId: String, project: ProjectRef, roomId: String) async {
    guard let voice = await listen(prompt: nil) else { return }
    phase = .sending
    do {
      let voiceId = try await saveVoice(voice, project: project, roomId: roomId, at: Date())
      let response = try await api.voice(projectId: project.id, VoiceRequest(
        mode: "answer", voiceEvidenceId: voiceId, locationId: roomId, recordId: recordId))
      record(kind: "Answer", heard: response.transcript, reply: response.message, photo: nil)
      await reply(response.message)
    } catch {
      await fail(error, whileDoing: "saving your answer")
    }
  }

  /// Ends listening early (on-screen Stop).
  func stopListening() { recorder.stop() }

  // MARK: Helpers

  /// Says the prompt, then records until the wearer stops talking.
  /// With `requireSpeech`, silence ends the turn ("I didn't hear anything").
  private func listen(prompt: String?, requireSpeech: Bool = true) async -> VoiceRecorder.Result? {
    if let prompt {
      phase = .speaking
      await speak(prompt)
    }
    phase = .listening
    display = "Listening…"
    do {
      let result = try await recorder.record()
      micName = recorder.inputName
      guard result.heardSpeech || !requireSpeech else {
        phase = .speaking
        display = "Nothing heard"
        await speak("I didn't hear anything.")
        phase = .idle
        return nil
      }
      return result
    } catch {
      await fail(error, whileDoing: "recording")
      phase = .idle
      return nil
    }
  }

  private func saveVoice(_ voice: VoiceRecorder.Result, project: ProjectRef, roomId: String, at: Date) async throws -> String {
    let data = try Data(contentsOf: voice.url)
    defer { try? FileManager.default.removeItem(at: voice.url) }
    return try await api.saveEvidence(projectId: project.id, clientId: Self.newId(), kind: "voice_note", data: data,
                                      contentType: "audio/wav", locationId: roomId, assetId: nil, capturedAt: at)
  }

  /// Safi speaks (her own voice, or the phone's when hers is not available).
  private func speak(_ text: String) async {
    await speaker.say(text)
    voiceName = speaker.lastVoice
  }

  private func reply(_ message: SpokenMessage) async {
    display = message.display ?? message.speak
    phase = .speaking
    await speak(message.speak)
  }

  private func record(kind: String, heard: String, reply: SpokenMessage, photo: UIImage?) {
    turns.insert(Turn(kind: kind, heard: heard, reply: reply.speak, photo: photo), at: 0)
    if turns.count > 20 { turns.removeLast() }
  }

  private func fail(_ error: Error, whileDoing what: String) async {
    errorMessage = "Problem \(what): \(error.localizedDescription)"
    display = "Not sent"
    phase = .speaking
    await speak("Sorry, that was not sent. Please try again.")
  }

  static func newId() -> String { UUID().uuidString.lowercased() }

  /// The glasses send JPEG or HEIC; the bytes say which.
  static func imageType(_ data: Data) -> String {
    if data.starts(with: [0xFF, 0xD8]) { return "image/jpeg" }
    if data.count > 12, String(data: data[4..<12], encoding: .ascii)?.hasPrefix("ftyp") == true { return "image/heic" }
    if data.starts(with: [0x89, 0x50, 0x4E, 0x47]) { return "image/png" }
    return "image/jpeg"
  }
}

private extension Optional {
  func asyncMap<T>(_ transform: (Wrapped) async throws -> T) async rethrows -> T? {
    guard let value = self else { return nil }
    return try await transform(value)
  }
}
