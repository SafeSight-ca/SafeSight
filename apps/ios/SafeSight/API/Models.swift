import Foundation

// Shapes of the SafeSight API responses (apps/web/README.md lists the routes).

struct MeResponse: Decodable {
  struct User: Decodable { let id: String; let name: String? }
  let user: User
  let projects: [ProjectRef]
}

struct ProjectRef: Decodable, Identifiable, Hashable {
  let id: String
  let name: String
  let role: String
}

struct PlacesResponse: Decodable {
  let locations: [Location]
  let assets: [Asset]
}

struct Location: Decodable, Identifiable, Hashable {
  let id: String
  let parentId: String?
  let kind: String
  let name: String
  let qrCode: String?

  enum CodingKeys: String, CodingKey {
    case id, kind, name
    case parentId = "parent_id"
    case qrCode = "qr_code"
  }
}

struct Asset: Decodable, Identifiable, Hashable {
  let id: String
  let locationId: String
  let tag: String
  let type: String

  enum CodingKeys: String, CodingKey {
    case id, tag, type
    case locationId = "location_id"
  }
}

struct UploadURLResponse: Decodable {
  let fileRef: String
  let uploadUrl: String
}

struct EvidenceResponse: Decodable {
  struct Evidence: Decodable { let id: String }
  let evidence: Evidence
  let created: Bool
}

/// What the glasses say (always) and show (when they have a display).
struct SpokenMessage: Decodable, Equatable {
  let speak: String
  let display: String?
}

struct VoiceResponse: Decodable {
  let transcript: String
  let intent: String
  let message: SpokenMessage
  let recordId: String?
  let missingFields: [String]?
}

struct AlertItem: Decodable, Identifiable, Equatable {
  let id: String
  let projectId: String
  let projectName: String
  let recordId: String?
  let kind: String
  let title: String
  let body: String?
  let urgent: Bool
  let readAt: String?
  var isNew: Bool { readAt == nil }

  enum CodingKeys: String, CodingKey {
    case id, kind, title, body, urgent
    case readAt = "read_at"
    case projectId = "project_id"
    case projectName = "project_name"
    case recordId = "record_id"
  }
}

struct AlertsResponse: Decodable {
  let alerts: [AlertItem]
  let unread: Int
}

struct MarkedResponse: Decodable { let marked: Int }

struct APIErrorBody: Decodable {
  struct Inner: Decodable { let code: String; let message: String }
  let error: Inner
}

// Request bodies. Optional properties that are nil are left out of the JSON.

struct UploadURLRequest: Encodable { let clientId: String; let contentType: String }

struct EvidenceRequest: Encodable {
  let clientId: String
  let kind: String
  let fileRef: String
  let contentType: String
  let locationId: String?
  let assetId: String?
  let capturedAt: String
}

struct VoiceRequest: Encodable {
  let mode: String
  let voiceEvidenceId: String
  var photoEvidenceId: String?
  let locationId: String
  var assetId: String?
  var recordClientId: String?
  var recordId: String?
}

struct SpeechRequest: Encodable { let text: String }

struct MarkReadRequest: Encodable { let ids: [String] }

/// One turn with Safi, the full assistant (POST /api/projects/:p/agent).
/// The photo and voice note are uploaded first; the server transcribes the note.
struct AgentRequest: Encodable {
  var voiceEvidenceId: String?
  var photoEvidenceId: String?
  /// A room's QR code: tells Safi the room (counts as confirmed). Sent once when the worker picks a room.
  var qrCode: String?
  var newSession: Bool?
  /// Typed words instead of a voice note ("Let's go through my offline items.").
  var text: String?
}

/// Offline and sync: a capture from the outbox, after its photo and voice note are uploaded.
struct OfflineCaptureRequest: Encodable {
  let clientId: String
  var photoEvidenceId: String?
  var voiceEvidenceId: String?
  let capturedAt: String
  var locationId: String?
  var assetId: String?
  var locationSource: String?
  var source: String?
}

/// How many of my offline captures still wait to be filed (with Safi or by a supervisor).
struct OfflineWaiting: Decodable { let waiting: Int }

struct AgentResponse: Decodable {
  let transcript: String?
  let message: SpokenMessage
  /// The model failed: the evidence is still saved, and the reply says so.
  let degraded: Bool?
  /// Watch mode (the safety watch) is on for this person after this turn.
  let watch: Bool?
}

/// Watch mode for the signed-in person (GET/POST /api/projects/:p/watch-mode).
struct WatchMode: Decodable {
  /// A project admin allowed it.
  let allowed: Bool
  /// This person's own switch.
  let mine: Bool
  /// What counts: allowed and switched on.
  let on: Bool
}

struct WatchModeRequest: Encodable { let on: Bool }
