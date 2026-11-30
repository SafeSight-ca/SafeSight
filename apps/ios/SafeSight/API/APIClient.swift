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
