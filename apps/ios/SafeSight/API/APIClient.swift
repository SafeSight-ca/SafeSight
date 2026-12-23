import Foundation

struct APIError: LocalizedError {
  let status: Int
  let code: String
  let message: String
  var errorDescription: String? { message }
}

/// Talks to the SafeSight API with the signed-in user's token.
@MainActor
final class APIClient {
  private let auth: AuthService
  private let session: URLSession

  init(auth: AuthService) {
    self.auth = auth
    let config = URLSessionConfiguration.default
    config.timeoutIntervalForRequest = 45 // speech-to-text can take a few seconds
    self.session = URLSession(configuration: config)
  }

  func me() async throws -> MeResponse { try await send("GET", "/api/me") }

  func places(projectId: String) async throws -> PlacesResponse {
    try await send("GET", "/api/projects/\(projectId)/locations")
  }

  func voice(projectId: String, _ body: VoiceRequest) async throws -> VoiceResponse {
    try await send("POST", "/api/projects/\(projectId)/voice", body: body)
  }

  /// One conversation turn with Safi (the full assistant: rooms, reports, checklists, repairs, hazard checks).
  func agent(projectId: String, _ body: AgentRequest) async throws -> AgentResponse {
    try await send("POST", "/api/projects/\(projectId)/agent", body: body)
  }

  /// Offline and sync: registers a capture whose photo and voice note are uploaded. Returns how many wait.
  func registerOffline(projectId: String, _ body: OfflineCaptureRequest) async throws -> OfflineWaiting {
    try await send("POST", "/api/projects/\(projectId)/offline-captures", body: body)
  }

  func offlineWaiting(projectId: String) async throws -> OfflineWaiting {
    try await send("GET", "/api/projects/\(projectId)/offline-captures")
  }

  /// Watch mode (the safety watch) for this person.
  func watchMode(projectId: String) async throws -> WatchMode {
    try await send("GET", "/api/projects/\(projectId)/watch-mode")
  }

  func setWatchMode(projectId: String, on: Bool) async throws -> WatchMode {
    try await send("POST", "/api/projects/\(projectId)/watch-mode", body: WatchModeRequest(on: on))
  }

  /// Safi's voice for a reply (MP3), from the same voice service as the dashboard.
  /// nil when the server has no voice set up (503): the phone's own voice is used.
  func speech(_ text: String) async throws -> Data? {
    let (data, status) = try await raw("POST", "/api/tts", json: try JSONEncoder().encode(SpeechRequest(text: text)), timeout: 8)
    if status == 503 { return nil }
    guard (200..<300).contains(status), !data.isEmpty else { throw APIError(status: status, code: "HTTP", message: "No voice (\(status)).") }
    return data
  }

  /// The signed-in person's latest alerts (all projects), new ones first.
  func alerts() async throws -> AlertsResponse { try await send("GET", "/api/alerts") }

  func markAlertsRead(ids: [String]) async throws {
    let _: MarkedResponse = try await send("POST", "/api/alerts/read", body: MarkReadRequest(ids: ids))
  }

  /// Saves a file as evidence: signed upload URL, PUT the bytes, then record it.
  /// Returns the evidence id. A retry with the same clientId returns the same item.
  func saveEvidence(projectId: String, clientId: String, kind: String, data: Data, contentType: String,
                    locationId: String?, assetId: String?, capturedAt: Date) async throws -> String {
    let up: UploadURLResponse = try await send("POST", "/api/projects/\(projectId)/evidence/upload-url",
                                               body: UploadURLRequest(clientId: clientId, contentType: contentType))
    guard let uploadURL = URL(string: up.uploadUrl) else { throw APIError(status: 0, code: "INVALID", message: "Bad upload URL") }
    var put = URLRequest(url: uploadURL)
    put.httpMethod = "PUT"
    put.setValue(contentType, forHTTPHeaderField: "Content-Type")
    put.setValue("false", forHTTPHeaderField: "x-upsert")
    let (putData, putResponse) = try await session.upload(for: put, from: data)
    let putStatus = (putResponse as? HTTPURLResponse)?.statusCode ?? 0
    // 409/400 "already exists" means an earlier try uploaded it: carry on.
    let alreadyThere = String(data: putData, encoding: .utf8)?.localizedCaseInsensitiveContains("exists") == true
    guard (200..<300).contains(putStatus) || alreadyThere else {
      throw APIError(status: putStatus, code: "UPLOAD", message: "Upload failed (\(putStatus)).")
    }
    let iso = ISO8601DateFormatter()
    iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    let saved: EvidenceResponse = try await send("POST", "/api/projects/\(projectId)/evidence", body: EvidenceRequest(
      clientId: clientId, kind: kind, fileRef: up.fileRef, contentType: contentType,
      locationId: locationId, assetId: assetId, capturedAt: iso.string(from: capturedAt)))
    return saved.evidence.id
  }

  private struct Empty: Encodable {}

  /// A signed-in request that returns the raw bytes and status (for audio).
  private func raw(_ method: String, _ path: String, json: Data?, timeout: TimeInterval) async throws -> (Data, Int) {
    guard let base = AppConfig.apiBaseURL else {
      throw APIError(status: 0, code: "CONFIG", message: AppConfig.problem ?? "API_BASE_URL is not set.")
    }
    var request = URLRequest(url: base.appendingPathComponent(path))
    request.httpMethod = method
    request.timeoutInterval = timeout
    let token = try await auth.validAccessToken()
    request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    if let json {
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = json
    }
    let (data, response) = try await session.data(for: request)
    return (data, (response as? HTTPURLResponse)?.statusCode ?? 0)
  }

  private func send<T: Decodable>(_ method: String, _ path: String) async throws -> T {
    try await send(method, path, body: Optional<Empty>.none)
  }

  private func send<T: Decodable, B: Encodable>(_ method: String, _ path: String, body: B?) async throws -> T {
    guard let base = AppConfig.apiBaseURL else {
      throw APIError(status: 0, code: "CONFIG", message: AppConfig.problem ?? "API_BASE_URL is not set.")
    }
    var request = URLRequest(url: base.appendingPathComponent(path))
    request.httpMethod = method
    let token = try await auth.validAccessToken()
    request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    if let body {
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = try JSONEncoder().encode(body)
    }
    let result: (Data, URLResponse)
    do {
      result = try await session.data(for: request)
    } catch {
      throw APIError(status: 0, code: "NETWORK", message: "Can't reach the SafeSight server. Check Wi-Fi and API_BASE_URL.")
    }
    let (data, response) = result
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    guard (200..<300).contains(status) else {
      if let err = try? JSONDecoder().decode(APIErrorBody.self, from: data) {
        throw APIError(status: status, code: err.error.code, message: err.error.message)
      }
      throw APIError(status: status, code: "HTTP", message: "Server error \(status).")
    }
    return try JSONDecoder().decode(T.self, from: data)
  }
}
