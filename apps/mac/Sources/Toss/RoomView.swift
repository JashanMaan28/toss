import SwiftUI
import TossCore
import UniformTypeIdentifiers

struct RoomView: View {
    @Environment(AppModel.self) private var model
    @State private var isChoosingFile = false
    @State private var isAddingAddress = false
    @State private var address = ""

    private struct Layout {
        let size: CGSize
        let shelfHeight = 178.0
        var floor: Double { size.height - shelfHeight }
        var tv: CGRect {
            let top = 62.0, feet = 13.0
            let height = min(floor - top - feet, (size.width - 120) * 9 / 16)
            let width = height * 16 / 9
            return CGRect(x: (size.width - width) / 2, y: floor - feet - height, width: width, height: height)
        }
        var scale: Double { tv.width / 560 }
        var art: CGRect {
            CGRect(x: tv.minX + 5 + 28 * scale, y: tv.minY + 5 + 28 * scale, width: 176 * scale, height: 99 * scale)
        }
    }

    var body: some View {
        GeometryReader { box in
            let layout = Layout(size: box.size)
            ZStack(alignment: .topLeading) {
                Palette.wall
                Glow(tint: model.tint, level: glowLevel)
                    .frame(width: layout.tv.width, height: layout.tv.height)
                    .position(x: layout.tv.midX, y: layout.tv.midY)
                shelf(layout)
                television(layout)
                    .scaleEffect(model.isHovering ? 1.02 : 1, anchor: .bottom)
                    .animation(Motion.land, value: model.isHovering)
                if model.link == .ready, model.launching == nil, model.isHovering || (model.job == nil && !model.isShowingSettings && !model.isShowingHelp) {
                    LandingSlot(isActive: model.isHovering)
                        .frame(width: layout.art.width, height: layout.art.height)
                        .position(x: layout.art.midX, y: layout.art.midY)
                        .transition(.opacity)
                }
                if let job = model.job, job.info != nil, model.launching == nil, !model.isHovering, !model.isShowingSettings, !model.isShowingHelp {
                    ThrownArt(job: job, target: layout.art)
                        .id(job.id)
                        .transition(.asymmetric(insertion: .identity, removal: .opacity))
                }
                TVPicker(isAddingAddress: $isAddingAddress)
                    .frame(maxWidth: .infinity)
                    .padding(.top, 12)
                HStack(spacing: 8) {
                    if model.updates.ready != nil, model.job?.isActive != true { UpdateButton().transition(.blurReplace) }
                    SettingsButton()
                }
                    .frame(maxWidth: .infinity, alignment: .trailing)
                    .padding(.top, 12)
                    .padding(.trailing, 14)
            }
        }
        .ignoresSafeArea()
        .onDrop(of: [.fileURL], delegate: Catcher(model: model))
        .fileImporter(
            isPresented: $isChoosingFile,
            allowedContentTypes: AppPackage.extensions.compactMap { UTType(filenameExtension: $0) },
            allowsMultipleSelection: true
        ) { result in
            if let urls = try? result.get() { model.install(urls) }
        }
        .alert("TV’s IP address", isPresented: $isAddingAddress) {
            TextField("192.168.1.20", text: $address)
            Button("Connect") { model.add(address: address); address = "" }
            Button("Cancel", role: .cancel) { address = "" }
        } message: {
            Text("On your TV, look in Settings, Network.")
        }
        .focusedSceneValue(\.chooseFile, $isChoosingFile)
        // Keyboard focus starts nowhere, so no control opens with a ring around it.
        .task { NSApp.keyWindow?.makeFirstResponder(nil) }
        .frame(minWidth: 780, minHeight: 580)
    }

    private var glowLevel: Double {
        if model.isHovering || model.launching != nil { return 0.85 }
        guard let job = model.job else { return model.link == .ready ? 0.45 : 0.28 }
        switch job.step {
        case .failed: return 0.2
        case .clean: return 0.6
        case .done: return 1
        default: return 0.25 + 0.6 * (job.progress ?? 0)
        }
    }

    private func television(_ layout: Layout) -> some View {
        let tv = layout.tv
        return ZStack(alignment: .topLeading) {
            Feet()
                .fill(Palette.bezel)
                .frame(width: tv.width * 0.62, height: 14)
                .position(x: tv.midX, y: tv.maxY + 6)
            ScreenView(scale: layout.scale, isChoosingFile: $isChoosingFile, isAddingAddress: $isAddingAddress)
                .clipShape(.rect(cornerRadius: 7, style: .continuous))
                .padding(5)
                .background(Palette.bezel, in: .rect(cornerRadius: 12, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .strokeBorder(LinearGradient(colors: [.white.opacity(0.28), .white.opacity(0.06)], startPoint: .top, endPoint: .bottom))
                }
                .shadow(color: .black.opacity(0.3), radius: 16, y: 10)
                .frame(width: tv.width, height: tv.height)
                .position(x: tv.midX, y: tv.midY)
        }
    }

    private func shelf(_ layout: Layout) -> some View {
        ZStack(alignment: .top) {
            Palette.shelf
            // The TV's light catching the front edge of the shelf.
            Palette.shelfEdge.frame(height: 1)
            LinearGradient(colors: [.clear, model.tint, .clear], startPoint: .leading, endPoint: .trailing)
                .frame(width: layout.tv.width * 1.1, height: 1)
                .opacity(glowLevel)
                .animation(Motion.glow, value: glowLevel)
            ShelfView().padding(.top, 18)
        }
        .frame(height: layout.shelfHeight)
        .offset(y: layout.floor)
    }
}

/// Light on the wall behind the TV. Takes the app's color and brightens as it installs.
private struct Glow: View {
    let tint: Color
    let level: Double

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: 40).fill(tint).padding(-46).blur(radius: 80).opacity(level * 0.6)
            RoundedRectangle(cornerRadius: 24).fill(tint).padding(-8).blur(radius: 26).opacity(level * 0.75)
        }
        .animation(Motion.glow, value: level)
        .animation(Motion.glow, value: tint)
        .allowsHitTesting(false)
    }
}

private nonisolated struct Feet: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        for (x, lean) in [(rect.minX, -9.0), (rect.maxX, 9.0)] {
            path.move(to: CGPoint(x: x - 3, y: rect.minY))
            path.addLine(to: CGPoint(x: x + 3, y: rect.minY))
            path.addLine(to: CGPoint(x: x + lean + 2, y: rect.maxY))
            path.addLine(to: CGPoint(x: x + lean - 2, y: rect.maxY))
            path.closeSubpath()
        }
        return path
    }
}

/// Where a dropped app will land.
private struct LandingSlot: View {
    let isActive: Bool

    var body: some View {
        GeometryReader { box in
            let shape = RoundedRectangle(cornerRadius: box.size.height * 0.1, style: .continuous)
            shape.fill(Palette.screenInk.opacity(isActive ? 0.14 : 0.05))
                .overlay { shape.strokeBorder(Palette.screenInk.opacity(isActive ? 0.75 : 0.16), lineWidth: isActive ? 2 : 1) }
                .overlay {
                    Image(systemName: "arrow.down")
                        .font(.system(size: box.size.height * 0.26, weight: .medium))
                        .foregroundStyle(Palette.screenInk.opacity(isActive ? 0.95 : 0.4))
                        .offset(y: isActive ? box.size.height * 0.05 : 0)
                }
        }
        .animation(Motion.land, value: isActive)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// The app's banner, thrown from where it was dropped onto the screen.
private struct ThrownArt: View {
    @Environment(AppModel.self) private var model
    let job: AppModel.Job
    let target: CGRect
    @State private var hasLanded = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let start = reduceMotion ? nil : job.origin
        let dx = (start?.x ?? target.midX) - target.midX
        let dy = (start?.y ?? target.midY) - target.midY
        TileArt(artwork: job.info?.artwork, name: job.name)
            .overlay { if job.step == .scanning, model.protection.setupProgress == nil, hasLanded { ScanBeam().transition(.opacity) } }
            .frame(width: target.width, height: target.height)
            .clipShape(.rect(cornerRadius: target.height * 0.1, style: .continuous))
            .shadow(color: .black.opacity(hasLanded ? 0.35 : 0.5), radius: hasLanded ? 8 : 24, y: hasLanded ? 4 : 18)
            .scaleEffect(hasLanded || start == nil ? 1 : 1.25)
            .rotationEffect(.degrees(hasLanded ? 0 : max(-9, min(9, dx / 28))))
            // Separate springs per axis bend the path into an arc.
            .offset(x: hasLanded ? 0 : dx).animation(.spring(duration: 0.6, bounce: 0.12), value: hasLanded)
            .offset(y: hasLanded ? 0 : dy).animation(.spring(duration: 0.5, bounce: 0.28), value: hasLanded)
            .opacity(hasLanded || start != nil ? 1 : 0).animation(Motion.swap, value: hasLanded)
            .position(x: target.midX, y: target.midY)
            .allowsHitTesting(false)
            .onAppear { hasLanded = true }
    }
}

private struct UpdateButton: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Button { model.updates.restart() } label: {
            Text("Restart to update")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Palette.ink)
                .padding(.horizontal, 14)
                .frame(height: 30)
                .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.interactive(), in: .capsule)
        .help("Version \(model.updates.ready ?? "")")
    }
}

private struct SettingsButton: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Button { model.isShowingSettings ? model.closeSettings() : model.openSettings() } label: {
            Image(systemName: "gearshape")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Palette.ink)
                .rotationEffect(.degrees(model.isShowingSettings ? 60 : 0))
                .frame(width: 30, height: 30)
                .contentShape(.circle)
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.interactive(), in: .circle)
        .help("Settings")
        .accessibilityLabel("Settings")
    }
}

/// A line of light passing back and forth over an app while it's scanned.
private struct ScanBeam: View {
    @State private var isAcross = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        GeometryReader { box in
            if reduceMotion {
                Color.white.opacity(0.12)
            } else {
                LinearGradient(colors: [.clear, .white.opacity(0.28), .clear], startPoint: .leading, endPoint: .trailing)
                    .overlay { Color.white.opacity(0.9).frame(width: 1.5) }
                    .frame(width: box.size.width * 0.4)
                    .offset(x: box.size.width * (isAcross ? 0.8 : -0.2))
                    .onAppear { withAnimation(.easeInOut(duration: 1.3).repeatForever()) { isAcross = true } }
            }
        }
        .accessibilityHidden(true)
    }
}

private struct TVPicker: View {
    @Environment(AppModel.self) private var model
    @Binding var isAddingAddress: Bool

    var body: some View {
        Menu {
            ForEach(model.tvs) { tv in
                Toggle(tv.name, isOn: Binding { tv.id == model.selectedID } set: { _ in model.select(tv) })
            }
            if !model.tvs.isEmpty { Divider() }
            Button("Enter address") { isAddingAddress = true }
        } label: {
            HStack(spacing: 8) {
                Circle()
                    .fill(model.link == .ready ? Color(hex: 0x35B36B) : Palette.quietInk.opacity(0.6))
                    .frame(width: 7, height: 7)
                Text(model.selectedID == nil ? "Choose TV" : model.tvName)
                    .font(.system(size: 13, weight: .semibold))
                    .lineLimit(1)
                Image(systemName: "chevron.down").font(.system(size: 9, weight: .bold)).foregroundStyle(Palette.quietInk)
            }
            .foregroundStyle(Palette.ink)
            .padding(.horizontal, 14)
            .frame(height: 30)
            .frame(maxWidth: 280)
            .fixedSize()
            .contentShape(.capsule)
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .glassEffect(.regular.interactive(), in: .capsule)
        .accessibilityLabel("TV")
        .accessibilityValue("\(model.selected?.name ?? "None"), \(model.link == .ready ? "connected" : "not connected")")
    }
}

private struct Catcher: DropDelegate {
    let model: AppModel

    /// Readable during the drag, so the room can react before you let go.
    private var files: [URL] {
        NSPasteboard(name: .drag).readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []
    }

    func validateDrop(info: DropInfo) -> Bool { info.hasItemsConforming(to: [.fileURL]) }
    func dropEntered(info: DropInfo) { model.hover(files) }
    func dropExited(info: DropInfo) { model.endHover() }
    func dropUpdated(info: DropInfo) -> DropProposal? { DropProposal(operation: .copy) }
    func performDrop(info: DropInfo) -> Bool {
        let dropped = files, location = info.location
        model.endHover()
        guard dropped.isEmpty else {
            model.install(dropped, from: location)
            return true
        }
        for provider in info.itemProviders(for: [.fileURL]) {
            _ = provider.loadObject(ofClass: URL.self) { url, _ in
                if let url { Task { @MainActor in model.install([url], from: location) } }
            }
        }
        return true
    }
}
