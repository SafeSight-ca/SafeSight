import SwiftUI

/// Sign-in, in the SafeSight identity: black, white logo, Safety Yellow tagline.
struct SignInView: View {
  let auth: AuthService
  @State private var email = ""
  @State private var password = ""
  @State private var working = false
  @State private var error: String?

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        VStack(alignment: .leading, spacing: 14) {
          BrandLogo(height: 30).foregroundStyle(.white)
          Spacer().frame(height: 28)
          BrandTagline()
          Text(Brand.descriptor)
            .font(.system(size: 30, weight: .bold))
            .foregroundStyle(.white)
            .fixedSize(horizontal: false, vertical: true)
          Text("Less paperwork. Clearer review. Better follow-through.")
            .font(.subheadline)
            .foregroundStyle(.white.opacity(0.7))
        }
        .padding(.horizontal, 24)
        .padding(.top, 36)
        .padding(.bottom, 32)

        VStack(alignment: .leading, spacing: 14) {
          Text("Sign in").font(.title2.weight(.bold))
          AccentBar()
          if let problem = AppConfig.problem {
            Label(problem, systemImage: "exclamationmark.triangle").font(.footnote).foregroundStyle(.orange)
          }
          TextField("Email", text: $email)
            .textContentType(.username)
            .keyboardType(.emailAddress)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .padding(12)
            .background(RoundedRectangle(cornerRadius: 10).strokeBorder(Color.secondary.opacity(0.4)))
          SecureField("Password", text: $password)
            .textContentType(.password)
            .padding(12)
            .background(RoundedRectangle(cornerRadius: 10).strokeBorder(Color.secondary.opacity(0.4)))
          Button {
            Task {
              working = true
              defer { working = false }
              do { try await auth.signIn(email: email.trimmingCharacters(in: .whitespaces), password: password) }
              catch { self.error = error.localizedDescription }
            }
          } label: {
            HStack(spacing: 10) {
              Text("Sign in")
              if working { ProgressView().tint(.black) }
            }
            .frame(maxWidth: .infinity, minHeight: 52)
          }
          .buttonStyle(PrimaryActionStyle())
          .disabled(email.isEmpty || password.isEmpty || working)
          if let error {
            Text(error).font(.footnote).foregroundStyle(.red)
          }
          Text("Demo users are in seed/.demo-users.json on your computer (Worker A, Worker B, Supervisor, Door contractor).")
            .font(.footnote)
            .foregroundStyle(.secondary)
        }
        .padding(24)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(.systemBackground), in: UnevenRoundedRectangle(topLeadingRadius: 24, topTrailingRadius: 24))
      }
    }
    .background {
      // Black behind the brand area, the system background behind the form.
      VStack(spacing: 0) {
        Color.black.overlay(alignment: .topTrailing) {
          BrandMark(size: 240).foregroundStyle(.white.opacity(0.06)).offset(x: 70, y: 90)
        }
        .clipped()
        Color(.systemBackground)
      }
      .ignoresSafeArea()
    }
    .scrollBounceBehavior(.basedOnSize)
  }
}
