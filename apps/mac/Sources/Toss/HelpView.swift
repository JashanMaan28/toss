import SwiftUI
import TossCore

/// Works out which step between this Mac and the TV is broken, and what to do about it.
struct Checkup: Equatable {
    enum State { case good, bad, unknown }
    enum Action { case address, localNetwork, adb }

    var steps: [(name: String, state: State)] = []
    var title = "Everything works"
    var detail = "Can’t find an app on your TV? Open it from the row below."
    var action: Action?

    init(isOnline: Bool, link: AppModel.Link, answer: ADB.Answer?, kind: TV.Kind) {
        let isDebugging = [.approve, .pair, .ready].contains(link)
        // A TV that never connected but announces itself is on, even if it ignores the knock.
        let isOn = isDebugging || link == .setup || answer == .open || answer == .closed
        let results = [isOnline && link != .blocked && link != .missingADB, isOn, isDebugging || answer == .open, link == .ready]
        let broken = results.firstIndex(of: false) ?? results.count
        steps = zip(["This Mac", "Your TV", "Debugging", "Approval"], results.indices).map { name, i in
            (name, i < broken ? .good : i == broken ? .bad : .unknown)
        }
        switch broken {
        case 0 where !isOnline: (title, detail) = ("You’re offline", "Connect this Mac to the same Wi-Fi as your TV.")
        case 0 where link == .blocked: (title, detail, action) = ("Allow local network access", "Toss needs it to find your TV.", .localNetwork)
        case 0: (title, detail, action) = ("ADB is missing", "Toss needs it to talk to your TV.", .adb)
        case 1 where link == .choose: (title, detail, action) = ("TV not listed?", "Turn it on and check that debugging is on. Use the same Wi-Fi as this Mac.", .address)
        case 1 where link == .searching: (title, detail, action) = ("Can’t find your TV", "Turn it on. Use the same Wi-Fi as this Mac, without a VPN.", .address)
        case 1 where link == .connecting || answer == nil: (title, detail) = ("Checking your TV", "This takes a few seconds.")
        case 1: (title, detail, action) = ("Your TV isn’t answering", "Turn it on. Use the same Wi-Fi as this Mac, without a VPN.", .address)
        case 2: (title, detail) = ("Debugging is off", kind == .android
            ? "On your TV, open Settings, System, Developer options. Turn on USB debugging."
            : "On your TV, open Settings, My Fire TV, Developer options. Turn on ADB debugging.")
        case 3: (title, detail) = ("Your TV hasn’t said yes", "Tick Always allow on your TV. If it isn’t asking, restart the TV.")
        default: break
        }
        if title == "Checking your TV" { steps[1].state = .unknown }
    }

    static func == (a: Checkup, b: Checkup) -> Bool { a.title == b.title && a.detail == b.detail && a.steps.map(\.state) == b.steps.map(\.state) }
}

struct HelpView: View {
    @Environment(AppModel.self) private var model
    let scale: Double
    @Binding var isAddingAddress: Bool
    @Environment(\.openURL) private var openURL

    var body: some View {
        let checkup = model.checkup
        VStack(alignment: .leading, spacing: 18 * scale) {
            Headline(title: checkup.title, detail: checkup.detail, scale: scale)
                .id(checkup.title)
                .transition(.blurReplace)
            VStack(alignment: .leading, spacing: 9 * scale) {
                ForEach(Array(checkup.steps.enumerated()), id: \.offset) { _, step in row(step.name, step.state) }
            }
            HStack(spacing: 8 * scale) {
                Button("Done") { model.closeHelp() }
                    .buttonStyle(ScreenButtonStyle(isPrimary: checkup.action == nil, scale: scale))
                    .keyboardShortcut(.cancelAction)
                if let action = checkup.action {
                    Button(label(action)) { run(action) }.buttonStyle(ScreenButtonStyle(scale: scale))
                }
                Spacer(minLength: 0)
                Button("Report a problem") { openURL(Self.report(model.updates.version)) }
                    .buttonStyle(.plain).font(.system(size: 12.5 * scale)).underline()
            }
        }
        .animation(Motion.swap, value: checkup)
    }

    private func row(_ name: String, _ state: Checkup.State) -> some View {
        HStack(spacing: 11 * scale) {
            Image(systemName: state == .good ? "checkmark" : state == .bad ? "exclamationmark" : "minus")
                .font(.system(size: 10 * scale, weight: .bold))
                .foregroundStyle(state == .unknown ? Palette.screenQuiet : Palette.screen)
                .contentTransition(.symbolEffect(.replace))
                .frame(width: 20 * scale, height: 20 * scale)
                .background(state == .good ? Color(hex: 0x4CC583) : state == .bad ? Color(hex: 0xF2B84B) : Palette.screenInk.opacity(0.13), in: .circle)
            Text(name).font(.system(size: 14.5 * scale, weight: state == .bad ? .semibold : .regular))
                .foregroundStyle(state == .unknown ? Palette.screenQuiet : Palette.screenInk)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(name)
        .accessibilityValue(state == .good ? "OK" : state == .bad ? "Needs attention" : "Not checked yet")
    }

    private func label(_ action: Checkup.Action) -> String {
        switch action {
        case .address: "Enter address"
        case .localNetwork: "Open Settings"
        case .adb: "Get ADB"
        }
    }

    private func run(_ action: Checkup.Action) {
        switch action {
        case .address: isAddingAddress = true
        case .localNetwork: openURL(.localNetworkSettings)
        case .adb: model.closeHelp(); model.getADB()
        }
    }

    /// Fills in the versions, which everyone forgets. Nothing about the TV or the network.
    static func report(_ version: String) -> URL {
        let system = ProcessInfo.processInfo.operatingSystemVersion
        return URL(string: "https://github.com/JashanMaan28/toss/issues/new")!.appending(queryItems: [
            URLQueryItem(name: "template", value: "bug.yml"), URLQueryItem(name: "version", value: version),
            URLQueryItem(name: "system", value: "macOS \(system.majorVersion).\(system.minorVersion)"),
        ])
    }
}

extension URL {
    static let localNetworkSettings = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork")!
}
