import Foundation
import Observation

struct AuthError: LocalizedError {
  let message: String
  var errorDescription: String? { message }
}

/// Signs in with Supabase Auth (email + password) and keeps the access token fresh.
@MainActor
@Observable
final class AuthService {
  private struct Session: Codable {
    var accessToken: String
    var refreshToken: String
    var expiresAt: Date
    var email: String
  }

  private struct TokenResponse: Decodable {
    let access_token: String
    let refresh_token: String
    let expires_in: Double
  }

  private static let keychainKey = "session"
  private var session: Session?

  var isSignedIn: Bool { session != nil }
  var email: String? { session?.email }

  init() {
    if let data = Keychain.load(Self.keychainKey) {
      session = try? JSONDecoder().decode(Session.self, from: data)
    }
  }

  func signIn(email: String, password: String) async throws {
    let token = try await tokenRequest(grant: "password", body: ["email": email, "password": password])
    store(Session(accessToken: token.access_token, refreshToken: token.refresh_token,
                  expiresAt: Date().addingTimeInterval(token.expires_in), email: email))
  }

  func signOut() {
    session = nil
    Keychain.delete(Self.keychainKey)
  }

  /// A token that is valid for at least another minute; refreshes it when needed.
  func validAccessToken() async throws -> String {
    guard let current = session else { throw AuthError(message: "Sign in first.") }
    if current.expiresAt.timeIntervalSinceNow > 60 { return current.accessToken }
    do {
      let token = try await tokenRequest(grant: "refresh_token", body: ["refresh_token": current.refreshToken])
      store(Session(accessToken: token.access_token, refreshToken: token.refresh_token,
                    expiresAt: Date().addingTimeInterval(token.expires_in), email: current.email))
      return token.access_token
    } catch {
      signOut()
      throw AuthError(message: "Your session ended. Please sign in again.")
    }
  }

  private func store(_ s: Session) {
    session = s
    if let data = try? JSONEncoder().encode(s) { Keychain.save(data, for: Self.keychainKey) }
  }

  private func tokenRequest(grant: String, body: [String: String]) async throws -> TokenResponse {
    guard let base = AppConfig.supabaseURL else { throw AuthError(message: AppConfig.problem ?? "Missing Supabase URL.") }
    var components = URLComponents(url: base.appendingPathComponent("auth/v1/token"), resolvingAgainstBaseURL: false)!
    components.queryItems = [URLQueryItem(name: "grant_type", value: grant)]
    var request = URLRequest(url: components.url!)
    request.httpMethod = "POST"
    request.setValue(AppConfig.supabaseAnonKey, forHTTPHeaderField: "apikey")
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try JSONEncoder().encode(body)
    let (data, response) = try await URLSession.shared.data(for: request)
    guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
      let text = String(data: data, encoding: .utf8) ?? ""
      throw AuthError(message: text.contains("Invalid login") ? "Wrong email or password." : "Sign-in failed. \(text.prefix(120))")
    }
    return try JSONDecoder().decode(TokenResponse.self, from: data)
  }
}
