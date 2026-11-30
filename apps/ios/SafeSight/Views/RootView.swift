import SwiftUI

struct RootView: View {
  let auth: AuthService
  let field: FieldModel
  let glasses: GlassesController

  var body: some View {
    if auth.isSignedIn {
      FieldView(field: field, glasses: glasses, onSignOut: { glasses.disconnect(); auth.signOut() })
        .task { await field.load() }
    } else {
      SignInView(auth: auth)
    }
  }
}
