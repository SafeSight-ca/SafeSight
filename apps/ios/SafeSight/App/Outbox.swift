import Foundation

/// Offline and sync (phase 7): what the worker captured while the phone had no signal.
///
/// Each item is a photo and/or a voice note, with the time it was taken and the room
/// picked on the phone (if any). Files live in the app's own folder (Application
/// Support/Outbox), never in the Photos app, and survive the app closing or the phone
/// restarting. An item is deleted only after the server confirms it has it.
struct OutboxItem: Codable, Identifiable, Equatable {
  /// The capture's id on the server too (its clientId), so a retry never makes a second one.
  let id: String
  let projectId: String
  let capturedAt: Date
  var photoFile: String?
  var photoType: String?
  var voiceFile: String?
  var voiceType: String?
  var roomId: String?
  var assetId: String?
  /// How the room was chosen at the time: "voice_confirmed" (picked from the list) or "qr_scanned".
  var roomSource: String?
  /// "app" (captured with no signal) or "import" (a glasses photo or video from the Photos app).
  var source: String
  // The parts' own ids: an upload that stopped halfway is finished, not repeated.
  let photoClientId: String
  let voiceClientId: String
  var photoEvidenceId: String?
  var voiceEvidenceId: String?
  /// The last reason sending failed (shown on the phone).
  var lastError: String?
}

@MainActor
final class Outbox {
  private(set) var items: [OutboxItem] = []
  private let folder: URL

  init() {
    let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    folder = base.appendingPathComponent("Outbox", isDirectory: true)
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    load()
  }

  /// Bytes kept on the phone (the app warns when this gets large).
  var totalBytes: Int64 {
    let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.fileSizeKey])) ?? []
    return files.reduce(0) { $0 + Int64((try? $1.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0) }
  }

  /// Keeps a capture. The voice file is moved in (the recorder's temporary file is gone after this).
  @discardableResult
  func add(projectId: String, capturedAt: Date, photo: Data?, photoType: String?, voiceAt voiceURL: URL?, voiceType: String?,
           roomId: String?, assetId: String?, roomSource: String?, source: String,
           photoClientId: String = FieldModel.newId(), voiceClientId: String = FieldModel.newId()) throws -> OutboxItem {
    let id = FieldModel.newId()
    var item = OutboxItem(id: id, projectId: projectId, capturedAt: capturedAt, photoFile: nil, photoType: photoType,
                          voiceFile: nil, voiceType: voiceType, roomId: roomId, assetId: assetId,
                          roomSource: roomId == nil ? nil : (roomSource ?? "voice_confirmed"), source: source,
                          photoClientId: photoClientId, voiceClientId: voiceClientId)
    if let photo {
      let name = "\(id)-photo.\(Self.ext(photoType))"
      try photo.write(to: folder.appendingPathComponent(name), options: .atomic)
      item.photoFile = name
    }
    if let voiceURL {
      let name = "\(id)-voice.\(Self.ext(voiceType))"
      let target = folder.appendingPathComponent(name)
      if (try? FileManager.default.moveItem(at: voiceURL, to: target)) == nil {
        try FileManager.default.copyItem(at: voiceURL, to: target)
      }
      item.voiceFile = name
    }
    guard item.photoFile != nil || item.voiceFile != nil else { throw CocoaError(.fileNoSuchFile) }
    try save(item)
    items.append(item)
    items.sort { $0.capturedAt < $1.capturedAt }
    return item
  }

  func update(_ item: OutboxItem) {
    try? save(item)
    if let i = items.firstIndex(where: { $0.id == item.id }) { items[i] = item }
  }

  /// The server has it: the files go.
  func remove(_ item: OutboxItem) {
    for name in [item.photoFile, item.voiceFile, "\(item.id).json"].compactMap({ $0 }) {
      try? FileManager.default.removeItem(at: folder.appendingPathComponent(name))
    }
    items.removeAll { $0.id == item.id }
  }

  func data(_ name: String) throws -> Data { try Data(contentsOf: folder.appendingPathComponent(name)) }

  // MARK: Files

  private func save(_ item: OutboxItem) throws {
    let enc = JSONEncoder()
    enc.dateEncodingStrategy = .iso8601
    try enc.encode(item).write(to: folder.appendingPathComponent("\(item.id).json"), options: .atomic)
  }

  private func load() {
    let dec = JSONDecoder()
    dec.dateDecodingStrategy = .iso8601
    let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
    items = files.filter { $0.pathExtension == "json" }
      .compactMap { try? dec.decode(OutboxItem.self, from: Data(contentsOf: $0)) }
      .sorted { $0.capturedAt < $1.capturedAt }
  }

  private static func ext(_ type: String?) -> String {
    switch type {
    case "image/heic": return "heic"
    case "image/png": return "png"
    case "audio/wav": return "wav"
    case "audio/m4a", "audio/mp4", "audio/x-m4a": return "m4a"
    default: return type?.hasPrefix("audio/") == true ? "m4a" : "jpg"
    }
  }
}
