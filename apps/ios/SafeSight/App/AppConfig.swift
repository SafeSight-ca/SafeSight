import Foundation

/// Settings from Config/Local.xcconfig, passed in through Info.plist.
enum AppConfig {
  private static func value(_ key: String) -> String {
    (Bundle.main.object(forInfoDictionaryKey: key) as? String)?
      .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  }

  static var apiBaseURL: URL? { URL(string: value("SafeSightAPIBaseURL")) }
  static var supabaseURL: URL? { URL(string: value("SafeSightSupabaseURL")) }
  static var supabaseAnonKey: String { value("SafeSightSupabaseAnonKey") }

  /// Shown on the sign-in screen when Local.xcconfig is missing or incomplete.
  static var problem: String? {
    if apiBaseURL?.host == nil { return "API_BASE_URL is not set in Config/Local.xcconfig." }
    if supabaseURL?.host == nil { return "SUPABASE_URL is not set in Config/Local.xcconfig." }
    if supabaseAnonKey.isEmpty { return "SUPABASE_ANON_KEY is not set in Config/Local.xcconfig." }
    return nil
  }
}
