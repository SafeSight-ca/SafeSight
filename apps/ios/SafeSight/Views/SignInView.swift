import SwiftUI

struct SignInView: View {
  let auth: AuthService
  @State private var email = ""
  @State private var password = ""
  @State private var working = false
  @State private var error: String?

  var body: some View {
    NavigationStack {
      Form {
        if let problem = AppConfig.problem {
          Section { Label(problem, systemImage: "exclamationmark.triangle").foregroundStyle(.orange) }
        }
        Section("Sign in") {
          TextField("Email", text: $email)
            .textContentType(.username)
            .keyboardType(.emailAddress)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
          SecureField("Password", text: $password)
            .textContentType(.password)
        }
        Section {
          Button {
            Task {
              working = true
              defer { working = false }
              do { try await auth.signIn(email: email.trimmingCharacters(in: .whitespaces), password: password) }
              catch { self.error = error.localizedDescription }
            }
          } label: {
            HStack { Text("Sign in"); if working { Spacer(); ProgressView() } }
          }
          .disabled(email.isEmpty || password.isEmpty || working)
        } footer: {
          Text("Demo users are in seed/.demo-users.json on your computer (Worker A, Worker B, Supervisor, Door contractor).")
        }
        if let error {
          Section { Text(error).foregroundStyle(.red) }
        }
      }
      .navigationTitle("SafeSight")
    }
  }
}
