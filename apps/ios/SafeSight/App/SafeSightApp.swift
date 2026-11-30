import MWDATCore
import SwiftUI

@main
struct SafeSightApp: App {
  @State private var auth: AuthService
  @State private var glasses: GlassesController
  @State private var field: FieldModel

  init() {
    do {
      try Wearables.configure()
    } catch {
      NSLog("[SafeSight] Wearables SDK configure failed: \(error)")
    }
    let auth = AuthService()
    let glasses = GlassesController()
    _auth = State(wrappedValue: auth)
    _glasses = State(wrappedValue: glasses)
    _field = State(wrappedValue: FieldModel(api: APIClient(auth: auth), glasses: glasses))
  }

  var body: some Scene {
    WindowGroup {
      RootView(auth: auth, field: field, glasses: glasses)
        .onOpenURL { url in
          Task { await glasses.handle(url: url) }
        }
    }
  }
}
