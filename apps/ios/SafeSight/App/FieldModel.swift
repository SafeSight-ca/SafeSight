import Foundation
import MWDATInputs
import Network
import Observation
import PhotosUI
import SwiftUI
import UIKit

/// The field workflow.
///
/// Safi mode (the default): every press is a conversation turn with Safi, the full
/// assistant. Short press = photo + talk; double press = talk. While Safi's reply is
/// a question ("Should I report it?", "Room 214, right?"), the app keeps listening
/// for the answer, so the whole exchange is hands-free.
///
/// Fixed commands (the switch "Talk to Safi" off, the phase 2 behaviour):
/// Capture (capture button short press, or the Capture button):
///   photo from the glasses + "Go ahead" + voice note -> upload both -> /voice capture
///   -> spoken reply. If something required is missing, the reply asks ONE question and
///   the answer is recorded right away (mode "answer").
/// Ask (capture button double press, or the Ask button):
///   "Go ahead" + voice note -> /voice ask -> spoken reply ("what is still open here").
///
/// Capture first: the photo and audio are uploaded before speech-to-text runs, so a
/// failed transcription never loses evidence.
///
/// Offline (phase 7): with no signal, a capture is kept in the outbox on the phone and
/// sent when the signal is back. Then Safi goes through those items with the worker
/// ("go through my offline items"). Glasses photos and videos taken without the app can
/// be imported from the Photos app the same way.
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
  /// Talk to Safi, the full assistant. Off = the fixed commands (a fallback for the site).
  var useSafi: Bool = UserDefaults.standard.object(forKey: "useSafi") as? Bool ?? true {
    didSet {
      UserDefaults.standard.set(useSafi, forKey: "useSafi")
      // The fixed commands need a room chosen on the phone.
      if !useSafi && roomId == nil { roomId = rooms.first?.id }
    }
  }
  /// Watch mode (the safety watch): Safi also mentions a possible hazard after a photo.
  /// Shown on screen at all times, so nobody thinks Safi is watching when she is not.
  private(set) var watchAllowed = false
  private(set) var watchOn = false
  /// A room the worker picked on the phone, to tell Safi with the next turn (as its QR code).
  private var roomToTell: String?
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

  // Offline and sync
  let outbox = Outbox()
  /// Captures kept on the phone, not sent yet.
  private(set) var outboxCount = 0
  /// My captures on the server still waiting to be filed (Safi goes through them with me).
  private(set) var offlineWaiting = 0
  private(set) var isOnline = true
  private(set) var syncing = false
  /// Why the last sending failed, for the phone screen.
  private(set) var outboxProblem: String?
  private let pathMonitor = NWPathMonitor()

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
    outboxCount = outbox.items.count
    // Signal back: send what was kept on the phone.
    pathMonitor.pathUpdateHandler = { [weak self] path in
      Task { @MainActor in
        guard let self else { return }
        let online = path.status == .satisfied
        self.isOnline = online
        if online && self.outboxCount > 0 { await self.syncOutbox() }
      }
    }
    pathMonitor.start(queue: DispatchQueue(label: "safesight.network"))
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
                             "I didn't hear anything.", "Sorry, that was not sent. Please try again.", Self.savedOffline]
  /// Said when there is no signal. Fetched ahead of time, so it plays in Safi's voice offline too.
  static let savedOffline = "No signal. I saved it on the phone, and I'll send it when you're back online."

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
      // Safi asks for the room herself; the phone never picks one for her.
      if roomId != nil && !rooms.contains(where: { $0.id == roomId }) { roomId = nil }
      if roomId == nil && !useSafi { roomId = rooms.first?.id }
    } catch {
      errorMessage = error.localizedDescription
    }
    await loadWatch()
    await refreshOfflineCount()
    await syncOutbox()
  }

  /// Reads this person's Watch mode (quietly: an older server simply has none).
  func loadWatch() async {
    guard let project, let w = try? await api.watchMode(projectId: project.id) else { watchAllowed = false; watchOn = false; return }
    watchAllowed = w.allowed
    watchOn = w.on
  }

  /// The switch on the phone (the same as "Safi, watch mode on").
  func setWatch(_ on: Bool) async {
    guard let project else { return }
    do {
      let w = try await api.setWatchMode(projectId: project.id, on: on)
      watchAllowed = w.allowed
      watchOn = w.on
    } catch {
      errorMessage = error.localizedDescription
      await loadWatch()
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

  /// The worker chose a room on the phone: Safi hears about it with the next turn.
  func pickRoom(_ id: String?) {
    roomId = id
    roomToTell = id.flatMap { id in rooms.first { $0.id == id }?.qrCode }
  }

  // MARK: Turns

  func capture() async {
    if useSafi { await talkToSafi(withPhoto: true); return }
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
    if useSafi { await talkToSafi(withPhoto: false); return }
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

  // MARK: Safi mode

  /// One press: (photo +) what the worker says, then Safi's reply. While her reply is a
  /// question, the app listens for the answer and sends it too (at most 4 answers a press).
  private func talkToSafi(withPhoto: Bool) async {
    guard let project, !isBusy else { return }
    await prepareAudio()
    guard audioReady else { return }

    var photoTask: Task<Data?, Never>?
    if withPhoto && glasses.photoReady {
      phase = .takingPhoto
      photoTask = Task {
        do { return try await self.glasses.capturePhoto() } catch {
          self.errorMessage = "No photo this time: \(error.localizedDescription)"
          return nil
        }
      }
    }
    let prompt = !withPhoto ? "Go ahead." : (glasses.photoReady ? "Photo. Go ahead." : "No glasses photo. Go ahead.")
    guard let first = await listen(prompt: prompt, requireSpeech: photoTask == nil) else {
      _ = await photoTask?.value
      phase = .idle
      return
    }
    var voice: VoiceRecorder.Result? = first
    var photoData = await photoTask?.value
    var answers = 0
    while let v = voice {
      let at = Date()
      // The parts' ids are made first: if the signal drops halfway, the outbox finishes the same upload.
      let photoClientId = Self.newId(), voiceClientId = Self.newId()
      var photoId: String?, voiceId: String?
      if !isOnline {
        await keepOffline(project: project, photo: photoData, voice: v, at: at, photoClientId: photoClientId, voiceClientId: voiceClientId)
        break
      }
      phase = .sending
      display = "Safi is thinking…"
      do {
        photoId = try await photoData.asyncMap { data in
          try await api.saveEvidence(projectId: project.id, clientId: photoClientId, kind: "photo", data: data,
                                     contentType: Self.imageType(data), locationId: roomId, assetId: assetId, capturedAt: at)
        }
        voiceId = try await saveVoice(v, project: project, roomId: roomId, at: at, clientId: voiceClientId)
        let code = roomToTell
        let response = try await api.agent(projectId: project.id, AgentRequest(voiceEvidenceId: voiceId, photoEvidenceId: photoId, qrCode: code))
        try? FileManager.default.removeItem(at: v.url)
        if code != nil && roomToTell == code { roomToTell = nil }
        if let w = response.watch { watchOn = w; if w { watchAllowed = true } }
        record(kind: answers == 0 ? (photoData != nil ? "Photo" : "Talk") : "Answer", heard: response.transcript ?? "",
               reply: response.message, photo: photoData.flatMap(UIImage.init(data:)))
        await reply(response.message)
        // A question: listen for the answer (no prompt: Safi just asked). Silence ends the conversation.
        guard Self.isQuestion(response.message.speak), response.degraded != true, answers < 4 else { break }
        answers += 1
        photoData = nil
        voice = await listen(prompt: nil)
      } catch {
        if Self.isNoSignal(error) {
          // Lost on the way: keep it (parts already sent are not sent twice).
          await keepOffline(project: project, photo: photoData, voice: v, at: at, photoClientId: photoClientId,
                            voiceClientId: voiceClientId, photoEvidenceId: photoId, voiceEvidenceId: voiceId)
        } else {
          try? FileManager.default.removeItem(at: v.url)
          await fail(error, whileDoing: "talking to Safi")
        }
        break
      }
    }
    phase = .idle
    await refreshAlerts()
  }

  // MARK: Offline and sync

  /// No signal: the photo and voice note go to the outbox, with the time and the room picked on the phone.
  private func keepOffline(project: ProjectRef, photo: Data?, voice: VoiceRecorder.Result, at: Date,
                           photoClientId: String, voiceClientId: String, photoEvidenceId: String? = nil, voiceEvidenceId: String? = nil) async {
    do {
      var item = try outbox.add(projectId: project.id, capturedAt: at, photo: photo, photoType: photo.map { Self.imageType($0) },
                                voiceAt: voice.url, voiceType: "audio/wav", roomId: roomId, assetId: assetId,
                                roomSource: "voice_confirmed", source: "app", photoClientId: photoClientId, voiceClientId: voiceClientId)
      if photoEvidenceId != nil || voiceEvidenceId != nil {
        item.photoEvidenceId = photoEvidenceId
        item.voiceEvidenceId = voiceEvidenceId
        outbox.update(item)
      }
      outboxCount = outbox.items.count
      record(kind: "Saved offline", heard: "", reply: SpokenMessage(speak: Self.savedOffline, display: "Saved on the phone"),
             photo: photo.flatMap { UIImage(data: $0) })
      display = "Saved on the phone"
      phase = .speaking
      await speak(Self.savedOffline)
      if outbox.totalBytes > 500_000_000 { errorMessage = "Over 500 MB is waiting on the phone. Find a signal soon to send it." }
    } catch {
      await fail(error, whileDoing: "saving on the phone")
    }
  }

  /// Sends what the outbox holds, oldest first: the photo, the voice note, then the capture.
  /// Safe to repeat: every part has its own id, and an item is deleted only after the server has it.
  func syncOutbox() async {
    guard !syncing, isOnline, !outbox.items.isEmpty else { return }
    syncing = true
    defer { syncing = false; outboxCount = outbox.items.count }
    let iso = ISO8601DateFormatter()
    iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    for var item in outbox.items {
      do {
        if item.photoEvidenceId == nil, let file = item.photoFile {
          item.photoEvidenceId = try await api.saveEvidence(projectId: item.projectId, clientId: item.photoClientId, kind: "photo",
                                                            data: try outbox.data(file), contentType: item.photoType ?? "image/jpeg",
                                                            locationId: item.roomId, assetId: item.assetId, capturedAt: item.capturedAt)
          outbox.update(item)
        }
        if item.voiceEvidenceId == nil, let file = item.voiceFile {
          item.voiceEvidenceId = try await api.saveEvidence(projectId: item.projectId, clientId: item.voiceClientId, kind: "voice_note",
                                                            data: try outbox.data(file), contentType: item.voiceType ?? "audio/wav",
                                                            locationId: item.roomId, assetId: nil, capturedAt: item.capturedAt)
          outbox.update(item)
        }
        let out = try await api.registerOffline(projectId: item.projectId, OfflineCaptureRequest(
          clientId: item.id, photoEvidenceId: item.photoEvidenceId, voiceEvidenceId: item.voiceEvidenceId,
          capturedAt: iso.string(from: item.capturedAt), locationId: item.roomId, assetId: item.assetId,
          locationSource: item.roomSource, source: item.source))
        outbox.remove(item)
        outboxCount = outbox.items.count
        if item.projectId == project?.id { offlineWaiting = out.waiting }
        outboxProblem = nil
      } catch {
        item.lastError = error.localizedDescription
        outbox.update(item)
        outboxProblem = error.localizedDescription
        if Self.isNoSignal(error) { break }  // try again when the signal is back
      }
    }
  }

  /// How many of my captures still wait to be filed (quietly: an older server has none).
  func refreshOfflineCount() async {
    guard let project, let w = try? await api.offlineWaiting(projectId: project.id) else { return }
    offlineWaiting = w.waiting
  }

  /// "Go through offline items": Safi opens them one by one and asks what she needs (the room).
  func goThroughOffline() async {
    guard let project, !isBusy, isOnline else { return }
    await prepareAudio()
    phase = .sending
    display = "Safi is thinking…"
    do {
      let response = try await api.agent(projectId: project.id, AgentRequest(text: "Let's go through my offline items."))
      record(kind: "Offline items", heard: "", reply: response.message, photo: nil)
      await reply(response.message)
      if audioReady && Self.isQuestion(response.message.speak) && response.degraded != true {
        phase = .idle
        await followUp(project: project)
      }
    } catch {
      await fail(error, whileDoing: "opening the offline items")
    }
    phase = .idle
    await refreshOfflineCount()
  }

  /// The worker answers Safi's questions (up to 6 replies), as in a normal conversation.
  private func followUp(project: ProjectRef) async {
    var answers = 0
    while answers < 6, let v = await listen(prompt: nil) {
      answers += 1
      phase = .sending
      display = "Safi is thinking…"
      do {
        let voiceId = try await saveVoice(v, project: project, roomId: nil, at: Date(), clientId: Self.newId())
        try? FileManager.default.removeItem(at: v.url)
        let response = try await api.agent(projectId: project.id, AgentRequest(voiceEvidenceId: voiceId))
        record(kind: "Answer", heard: response.transcript ?? "", reply: response.message, photo: nil)
        await reply(response.message)
        guard Self.isQuestion(response.message.speak), response.degraded != true else { break }
      } catch {
        try? FileManager.default.removeItem(at: v.url)
        await fail(error, whileDoing: "talking to Safi")
        break
      }
    }
    phase = .idle
  }

  /// "Import from glasses": photos and videos from the Photos app become outbox items, then are sent.
  func importFromGlasses(_ picked: [PhotosPickerItem]) async {
    guard let project, !picked.isEmpty else { return }
    display = "Importing \(picked.count)…"
    var done = 0, failed = 0
    for item in picked {
      guard let c = await GlassesImport.capture(from: item) else { failed += 1; continue }
      do {
        try outbox.add(projectId: project.id, capturedAt: c.takenAt, photo: c.photo, photoType: c.photoType,
                       voiceAt: c.voiceURL, voiceType: c.voiceType, roomId: nil, assetId: nil, roomSource: nil, source: "import")
        done += 1
      } catch { failed += 1 }
    }
    outboxCount = outbox.items.count
    display = failed == 0 ? "Imported \(done)" : "Imported \(done), \(failed) could not be read"
    await syncOutbox()
    if isOnline && done > 0 {
      await refreshOfflineCount()
      display = "Imported \(done). Say \"go through my offline items\"."
    }
  }

  /// An item the server keeps refusing (shown with a Delete button).
  func discardOutboxItem(_ item: OutboxItem) {
    outbox.remove(item)
    outboxCount = outbox.items.count
  }

  /// No signal, or it dropped on the way.
  nonisolated static func isNoSignal(_ error: Error) -> Bool {
    if let e = error as? APIError { return e.code == "NETWORK" }
    if let u = error as? URLError {
      return [.notConnectedToInternet, .networkConnectionLost, .timedOut, .cannotConnectToHost, .cannotFindHost,
              .dataNotAllowed, .internationalRoamingOff, .secureConnectionFailed].contains(u.code)
    }
    return false
  }

  /// Safi's reply ends with a question: the wearer will answer it.
  static func isQuestion(_ text: String) -> Bool {
    text.trimmingCharacters(in: .whitespacesAndNewlines.union(.init(charactersIn: "\"'”’)"))).hasSuffix("?")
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

  /// Uploads a voice note. With no clientId (the fixed commands) the file is deleted right away; Safi
  /// mode passes one and keeps the file until the turn is through, so a dropped signal can still keep it.
  private func saveVoice(_ voice: VoiceRecorder.Result, project: ProjectRef, roomId: String?, at: Date, clientId: String? = nil) async throws -> String {
    let data = try Data(contentsOf: voice.url)
    if clientId == nil { try? FileManager.default.removeItem(at: voice.url) }
    return try await api.saveEvidence(projectId: project.id, clientId: clientId ?? Self.newId(), kind: "voice_note", data: data,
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

  nonisolated static func newId() -> String { UUID().uuidString.lowercased() }

  /// The glasses send JPEG or HEIC; the bytes say which.
  nonisolated static func imageType(_ data: Data) -> String {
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
