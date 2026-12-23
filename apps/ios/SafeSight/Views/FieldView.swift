import PhotosUI
import SwiftUI

/// The phone screen. The glasses are the main interface: everything here is also
/// spoken, and the buttons are the backup when the capture button is not available.
struct FieldView: View {
  @Bindable var field: FieldModel
  let glasses: GlassesController
  let onSignOut: () -> Void
  @Environment(\.scenePhase) private var scenePhase
  /// Glasses photos and videos picked from the Photos app ("Import from glasses").
  @State private var picked: [PhotosPickerItem] = []

  var body: some View {
    NavigationStack {
      List {
        if !field.newAlerts.isEmpty { alertsSection }
        glassesSection
        placeSection
        actionSection
        if field.useSafi { offlineSection }
        if !field.turns.isEmpty { historySection }
      }
      .refreshable { await field.refreshAlerts() }
      .onChange(of: scenePhase) { _, phase in
        if phase == .active { Task { await field.refreshAlerts(); await field.syncOutbox(); await field.refreshOfflineCount() } }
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
      LabeledContent("Voice", value: field.voiceName)
      LabeledContent("Capture button", value: glasses.buttonsAvailable
        ? (field.useSafi ? "Press = photo + talk · double = talk" : "Press = capture · double = ask")
        : "Not available: use the buttons below")
      Toggle("Talk to Safi (full assistant)", isOn: $field.useSafi)
      if field.useSafi {
        Toggle(isOn: Binding(get: { field.watchOn }, set: { on in Task { await field.setWatch(on) } })) {
          VStack(alignment: .leading, spacing: 2) {
            Text("Safety watch")
            Text(field.watchAllowed
                 ? "Safi tells you about a possible hazard in your photos. She can miss things."
                 : "Not allowed on this project yet. A project admin decides.")
              .font(.caption).foregroundStyle(.secondary)
          }
        }
        .disabled(!field.watchAllowed && !field.watchOn)
      }
    }
  }

  private var placeSection: some View {
    Section("Where you are") {
      if field.projects.count > 1 {
        Picker("Project", selection: $field.project) {
          ForEach(field.projects) { Text($0.name).tag(Optional($0)) }
        }
      }
      Picker("Room", selection: Binding(get: { field.roomId }, set: { field.pickRoom($0) })) {
        if field.useSafi { Text("Safi asks").tag(String?.none) }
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
        HStack(alignment: .center, spacing: 12) {
          SafiFace(thinking: field.phase == .sending, size: 52)
          VStack(alignment: .leading, spacing: 2) {
            Text(field.display)
              .font(.title3.weight(.semibold))
            Text(field.phase == .idle ? "Safi · Ready" : "Safi · \(field.phase.label)")
              .font(.footnote).foregroundStyle(.secondary)
            if field.useSafi {
              // Always on screen, so nobody thinks Safi is watching when she is not.
              Label(field.watchOn ? "Safety watch: On" : "Safety watch: Off", systemImage: field.watchOn ? "eye.fill" : "eye.slash")
                .font(.footnote.weight(field.watchOn ? .semibold : .regular))
                .foregroundStyle(field.watchOn ? Color.primary : Color.secondary)
            }
          }
          .frame(maxWidth: .infinity, alignment: .leading)
        }
        HStack(spacing: 12) {
          Button { Task { await field.capture() } } label: {
            Label(field.useSafi ? "Photo + talk" : "Capture", systemImage: "camera.fill").frame(maxWidth: .infinity, minHeight: 54)
          }
          .buttonStyle(PrimaryActionStyle())
          Button { Task { await field.ask() } } label: {
            Label(field.useSafi ? "Talk" : "Ask", systemImage: field.useSafi ? "waveform" : "questionmark.bubble.fill").frame(maxWidth: .infinity, minHeight: 54)
          }
          .buttonStyle(OutlineActionStyle())
        }
        .disabled(field.isBusy || (!field.useSafi && field.roomId == nil))
        if field.phase == .listening {
          Button("Done talking") { field.stopListening() }.buttonStyle(.bordered)
        }
      }
      .padding(.vertical, 4)
    } footer: {
      if field.useSafi {
        Text("Photo + talk: say what is wrong, or \"check this area\". Talk: \"I'm in Room 214\", \"What do I need to do today?\", \"Start the safety walk\", \"The repair on D214A is done\". When Safi asks a question, just answer. \"Watch mode on\" turns on the safety watch.")
      } else {
        Text("Capture: takes a photo, then tell Safi what is wrong. Ask: \"What is still open here?\" or \"What do I need to do here?\"")
      }
    }
  }

  /// Offline and sync: what is kept on the phone, what still waits to be filed, and the glasses import.
  private var offlineSection: some View {
    Section {
      if !field.isOnline {
        Label("No signal. Captures are kept on the phone and sent later.", systemImage: "wifi.slash")
          .font(.subheadline.weight(.semibold))
      }
      if field.outboxCount > 0 {
        HStack {
          Label("Waiting to send: \(field.outboxCount)", systemImage: "tray.and.arrow.up")
          Spacer()
          if field.syncing { ProgressView() } else {
            Button("Send now") { Task { await field.syncOutbox() } }.disabled(!field.isOnline)
          }
        }
        if let problem = field.outboxProblem {
          Text("Not sent yet: \(problem)").font(.caption).foregroundStyle(.secondary)
        }
      }
      if field.offlineWaiting > 0 && field.isOnline {
        Button {
          Task { await field.goThroughOffline() }
        } label: {
          Label("Go through offline items (\(field.offlineWaiting))", systemImage: "list.bullet.rectangle")
        }
        .disabled(field.isBusy)
      }
      PhotosPicker(selection: $picked, maxSelectionCount: 20, matching: .any(of: [.videos, .images])) {
        Label("Import from glasses", systemImage: "square.and.arrow.down")
      }
      .disabled(field.isBusy || field.project == nil)
      .onChange(of: picked) { _, items in
        guard !items.isEmpty else { return }
        Task {
          await field.importFromGlasses(items)
          picked = []
        }
      }
    } header: {
      Text("Offline")
    } footer: {
      Text("No signal? Keep working: photos and notes are kept on the phone and sent when you are back online. Then say \"go through my offline items\" and Safi asks where each one was. Glasses photos and videos taken without the app: import them here (a video becomes a photo and a voice note).")
    }
  }

  private var alertsSection: some View {
    Section {
      ForEach(field.newAlerts) { alert in
        HStack(alignment: .top, spacing: 10) {
          Circle().fill(alert.urgent ? Color.red : Brand.yellow).frame(width: 9, height: 9).padding(.top, 6)
          VStack(alignment: .leading, spacing: 3) {
            Text(alert.title).font(.subheadline.weight(.semibold))
            if let detail = alert.body { Text(detail).font(.footnote).foregroundStyle(.secondary).lineLimit(3) }
            if field.projects.count > 1 { Text(alert.projectName).font(.caption).foregroundStyle(.secondary) }
          }
        }
        .swipeActions { Button("Read") { Task { await field.markRead(alert) } }.tint(.gray) }
      }
      Button("Mark all read") { Task { await field.markAllRead() } }.font(.footnote)
    } header: {
      Text("Alerts (\(field.newAlerts.count) new)")
    } footer: {
      Text("Swipe left to mark one read. Open app.safesight.ca to act on them.")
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
            Text("\(Text("Safi:").bold()) \(turn.reply)").font(.subheadline)
          }
        }
      }
    }
  }
}

/// Safi's face: her avatar, or her thinking face while a reply is on its way.
struct SafiFace: View {
  var thinking = false
  var size: CGFloat = 44

  var body: some View {
    Image(thinking ? "SafiThinking" : "SafiAvatar")
      .resizable()
      .scaledToFill()
      .frame(width: size, height: size)
      .clipShape(Circle())
      .overlay(Circle().stroke(Brand.yellow, lineWidth: 2))
      .accessibilityLabel("Safi")
      .animation(.easeInOut(duration: 0.2), value: thinking)
  }
}
