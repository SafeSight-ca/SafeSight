import SwiftUI

/// The phone screen. The glasses are the main interface: everything here is also
/// spoken, and the buttons are the backup when the capture button is not available.
struct FieldView: View {
  @Bindable var field: FieldModel
  let glasses: GlassesController
  let onSignOut: () -> Void

  var body: some View {
    NavigationStack {
      List {
        glassesSection
        placeSection
        actionSection
        if !field.turns.isEmpty { historySection }
      }
      .navigationTitle(field.room?.name ?? "SafeSight")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .topBarLeading) {
          BrandMark(size: 22).foregroundStyle(.primary)
        }
        ToolbarItem(placement: .topBarTrailing) {
          Menu {
            if let name = field.userName { Text("Signed in as \(name)") }
            if let role = field.project?.role { Text("Role: \(role)") }
            Button("Sign out", role: .destructive, action: onSignOut)
          } label: { Image(systemName: "person.crop.circle") }
        }
      }
      .alert("Something went wrong", isPresented: Binding(get: { field.errorMessage != nil }, set: { if !$0 { field.errorMessage = nil } })) {
        Button("OK") { field.errorMessage = nil }
      } message: {
        Text(field.errorMessage ?? "")
      }
    }
  }

  private var glassesSection: some View {
    Section("Glasses") {
      HStack {
        Circle().fill(glasses.status == .ready ? Color.green : Brand.yellow).frame(width: 10, height: 10)
        Text(glasses.status.label)
        Spacer()
        switch glasses.status {
        case .notRegistered:
          Button("Connect to Meta AI") { Task { await glasses.register() } }
        case .waitingForGlasses, .stopped, .failed:
          Button("Start") { Task { await field.startGlasses() } }
        case .ready:
          Button("Stop", role: .destructive) { glasses.disconnect() }
        case .connecting:
          // Stuck while starting: Stop lets the wearer try again.
          HStack { ProgressView(); Button("Stop", role: .destructive) { glasses.disconnect() } }
        default:
          ProgressView()
        }
      }
      if let note = glasses.cameraNote {
        Text(note).font(.footnote).foregroundStyle(.secondary)
      }
      LabeledContent("Photos", value: glasses.photoReady ? "Ready" : "Not ready")
      LabeledContent("Microphone", value: field.micName)
      LabeledContent("Capture button", value: glasses.buttonsAvailable ? "Press = capture · double = ask" : "Not available: use the buttons below")
    }
  }

  private var placeSection: some View {
    Section("Where you are") {
      if field.projects.count > 1 {
        Picker("Project", selection: $field.project) {
          ForEach(field.projects) { Text($0.name).tag(Optional($0)) }
        }
      }
      Picker("Room", selection: $field.roomId) {
        ForEach(field.rooms) { Text($0.name).tag(Optional($0.id)) }
      }
      Picker("Door / asset", selection: $field.assetId) {
        Text("Not chosen").tag(String?.none)
        ForEach(field.roomAssets) { Text("\($0.tag) · \($0.type)").tag(Optional($0.id)) }
      }
    }
  }

  private var actionSection: some View {
    Section {
      VStack(spacing: 12) {
        AccentBar().frame(maxWidth: .infinity, alignment: .leading)
        Text(field.display)
          .font(.title3.weight(.semibold))
          .frame(maxWidth: .infinity, alignment: .leading)
        Text(field.phase.label).font(.footnote).foregroundStyle(.secondary)
          .frame(maxWidth: .infinity, alignment: .leading)
        HStack(spacing: 12) {
          Button { Task { await field.capture() } } label: {
            Label("Capture", systemImage: "camera.fill").frame(maxWidth: .infinity, minHeight: 54)
          }
          .buttonStyle(PrimaryActionStyle())
          Button { Task { await field.ask() } } label: {
            Label("Ask", systemImage: "questionmark.bubble.fill").frame(maxWidth: .infinity, minHeight: 54)
          }
          .buttonStyle(OutlineActionStyle())
        }
        .disabled(field.isBusy || field.roomId == nil)
        if field.phase == .listening {
          Button("Done talking") { field.stopListening() }.buttonStyle(.bordered)
        }
      }
      .padding(.vertical, 4)
    } footer: {
      Text("Capture: takes a photo, then say what is wrong. Ask: \"What is still open here?\" or \"What do I need to do here?\"")
    }
  }

  private var historySection: some View {
    Section("This session") {
      ForEach(field.turns) { turn in
        HStack(alignment: .top, spacing: 12) {
          if let photo = turn.photo {
            Image(uiImage: photo).resizable().scaledToFill().frame(width: 56, height: 56).clipShape(RoundedRectangle(cornerRadius: 8))
          }
          VStack(alignment: .leading, spacing: 4) {
            Text("\(turn.kind) · \(turn.time.formatted(date: .omitted, time: .shortened))").font(.caption).foregroundStyle(.secondary)
            Text("You: \(turn.heard.isEmpty ? "(nothing heard)" : turn.heard)").font(.subheadline)
            Text("\(Text("SafeSight:").bold()) \(turn.reply)").font(.subheadline)
          }
        }
      }
    }
  }
}
