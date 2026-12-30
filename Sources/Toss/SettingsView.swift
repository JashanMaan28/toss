import SwiftUI
import TossCore

enum Appearance: String, CaseIterable, Identifiable {
    case system = "System", light = "Light", dark = "Dark"
    var id: Self { self }

    static var current: Appearance {
        UserDefaults.standard.string(forKey: "appearance").flatMap(Appearance.init) ?? .system
    }

    func apply() {
        NSApp.appearance = switch self {
        case .system: nil
        case .light: NSAppearance(named: .aqua)
        case .dark: NSAppearance(named: .darkAqua)
        }
    }
}

/// Settings, shown on the TV like a TV's own.
struct SettingsView: View {
    @Environment(AppModel.self) private var model
    let scale: Double
    @AppStorage("openAfterInstall") private var opensAfterInstall = false
    @AppStorage("appearance") private var appearance = Appearance.system

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8 * scale) {
                Headline(title: "Settings", scale: scale)
                Spacer()
                Button("Help") { model.openHelp() }
                    .buttonStyle(ScreenButtonStyle(isPrimary: false, scale: scale))
                Button("Done") { model.closeSettings() }
                    .buttonStyle(ScreenButtonStyle(scale: scale))
                    .keyboardShortcut(.cancelAction)
            }
            Spacer(minLength: 8 * scale)
            row("Scan for malware", scanDetail) {
                HStack(spacing: 12 * scale) {
                    if model.protection.state == .failed {
                        Button("Try again") { model.protection.setUp() }
                            .buttonStyle(ScreenButtonStyle(isPrimary: false, scale: scale))
                    }
                    toggle("Scan for malware", Binding { model.protection.isOn } set: { model.protection.toggle($0) })
                }
            }
            .overlay(alignment: .bottomLeading) { SetupBar(state: model.protection.state, scale: scale) }
            row("Open after installing", "Starts the app on your TV when it’s ready.") {
                toggle("Open after installing", $opensAfterInstall)
            }
            row("Appearance") {
                Picker("Appearance", selection: $appearance) {
                    ForEach(Appearance.allCases) { Text($0.rawValue).tag($0) }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .fixedSize()
                .onChange(of: appearance) { appearance.apply() }
            }
            row("Update automatically", updateDetail) {
                HStack(spacing: 12 * scale) {
                    if model.updates.ready != nil {
                        Button("Restart") { model.updates.restart() }.buttonStyle(ScreenButtonStyle(scale: scale)).disabled(model.job?.isActive == true)
                    } else if !model.updates.isAutomatic || model.updates.state == .failed {
                        Button(model.updates.state == .failed ? "Try again" : "Check") { model.updates.check() }
                            .buttonStyle(ScreenButtonStyle(isPrimary: false, scale: scale))
                    }
                    toggle("Update automatically", Binding { model.updates.isAutomatic } set: { model.updates.isAutomatic = $0 })
                }
            }
            if model.selectedID != nil {
                row(model.tvName, "Forget it to choose another TV.") {
                    Button("Forget") { model.forgetTV() }
                        .buttonStyle(ScreenButtonStyle(isPrimary: false, scale: scale))
                }
            }
        }
        .environment(\.colorScheme, .dark)
    }

    private var scanDetail: String {
        switch model.protection.state {
        case .off: "Checks apps on this Mac before they install. Downloads 250 MB."
        case .settingUp: "Setting up, \((model.protection.setupProgress ?? 0).formatted(.percent.precision(.fractionLength(0))))"
        case .updating: "Getting the latest definitions"
        case .ready:
            if let date = model.protection.updatedAt {
                "On. Definitions checked \(date.formatted(.relative(presentation: .named)))."
            } else { "On" }
        case .failed: "Couldn’t set up. Check your connection."
        }
    }

    private var updateDetail: String {
        let mine = "Version \(model.updates.version)."
        return switch model.updates.state {
        case .idle: mine
        case .checking: "\(mine) Checking for a new one."
        case .downloading: "\(mine) Getting the new one."
        case .current: "\(mine) That’s the latest."
        case .ready(let version): "Version \(version) goes in when you quit."
        case .failed: "\(mine) Couldn’t check for a new one."
        case .stuck: "\(mine) Move Toss to Applications to update it."
        }
    }

    private func toggle(_ label: String, _ isOn: Binding<Bool>) -> some View {
        Toggle(label, isOn: isOn).toggleStyle(ScreenSwitchStyle(scale: scale))
    }

    private func row(_ title: String, _ detail: String? = nil, @ViewBuilder control: () -> some View) -> some View {
        HStack(spacing: 16 * scale) {
            VStack(alignment: .leading, spacing: 2 * scale) {
                Text(title).font(.system(size: 14.5 * scale, weight: .semibold)).lineLimit(1)
                if let detail {
                    Text(detail)
                        .font(.system(size: 12.5 * scale).monospacedDigit())
                        .foregroundStyle(Palette.screenQuiet)
                        .lineLimit(1)
                        .contentTransition(.opacity)
                }
            }
            Spacer(minLength: 0)
            control()
        }
        .frame(height: 44 * scale)
    }
}

/// Unlike the system switch, keeps its color when the window is in the background.
private struct ScreenSwitchStyle: ToggleStyle {
    let scale: Double
    @Environment(\.isFocused) private var isFocused

    func makeBody(configuration: Configuration) -> some View {
        Button { configuration.isOn.toggle() } label: {
            Capsule()
                .fill(configuration.isOn ? Color(hex: 0x35B36B) : Palette.screenInk.opacity(0.2))
                .frame(width: 44 * scale, height: 26 * scale)
                .overlay(alignment: configuration.isOn ? .trailing : .leading) {
                    Circle().fill(.white).shadow(color: .black.opacity(0.25), radius: 2, y: 1).padding(3 * scale)
                }
                .overlay { if isFocused { Capsule().strokeBorder(Palette.idleGlow, lineWidth: 2).padding(-3) } }
                .animation(.snappy(duration: 0.2), value: configuration.isOn)
                .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .accessibilityRepresentation { Toggle(isOn: configuration.$isOn) { configuration.label } }
    }
}

private struct SetupBar: View {
    let state: Protection.State
    let scale: Double

    var body: some View {
        if case .settingUp(let done) = state {
            GeometryReader { box in
                Capsule().fill(Palette.screenInk.opacity(0.16))
                Capsule().fill(Palette.screenInk)
                    .frame(width: max(box.size.height, box.size.width * done))
                    .animation(.linear(duration: 0.2), value: done)
            }
            .frame(height: 3 * scale)
            .transition(.opacity)
            .accessibilityHidden(true)
        }
    }
}
