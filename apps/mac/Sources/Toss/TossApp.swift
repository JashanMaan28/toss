import SwiftUI

@main
struct TossApp: App {
    @NSApplicationDelegateAdaptor private var delegate: AppDelegate

    var body: some Scene {
        Window("Toss", id: "main") {
            RoomView()
                .environment(delegate.model)
                .task {
                    #if DEBUG
                    let environment = ProcessInfo.processInfo.environment
                    if let look = environment["TOSS_LOOK"] {
                        NSApp.appearance = NSAppearance(named: look == "light" ? .aqua : .darkAqua)
                    }
                    if let state = environment["TOSS_DEMO"] {
                        await delegate.model.demo(state, file: environment["TOSS_FILE"].map { URL(filePath: $0) })
                        return
                    }
                    if let files = environment["TOSS_OPEN"] {
                        delegate.model.install(files.split(separator: ":").map { URL(filePath: String($0)) })
                    }
                    #endif
                    await delegate.model.run()
                }
        }
        .windowStyle(.hiddenTitleBar)
        .defaultSize(width: 940, height: 680)
        .commands { FileCommands(model: delegate.model) }
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    let model = AppModel()

    func applicationDidFinishLaunching(_ notification: Notification) { Appearance.current.apply() }

    func application(_ application: NSApplication, open urls: [URL]) { model.install(urls) }
    func applicationWillTerminate(_ notification: Notification) { model.updates.installOnQuit() }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}

private struct FileCommands: Commands {
    let model: AppModel
    @FocusedValue(\.chooseFile) private var chooseFile

    var body: some Commands {
        CommandGroup(replacing: .appSettings) {
            Button("Settings…") { model.openSettings() }.keyboardShortcut(",")
        }
        CommandGroup(after: .appInfo) {
            Button("Check for Updates…") { model.openSettings(); model.updates.check() }
        }
        CommandGroup(replacing: .help) {
            Button("Something’s Not Working") { model.openHelp() }
            Link("What’s New", destination: Updates.notes)
        }
        CommandGroup(replacing: .newItem) {
            Button("Choose File…") { chooseFile?.wrappedValue = true }
                .keyboardShortcut("o")
                .disabled(chooseFile == nil)
        }
    }
}

extension FocusedValues {
    @Entry var chooseFile: Binding<Bool>?
}
