import SwiftUI
import TossCore

struct ShelfView: View {
    @Environment(AppModel.self) private var model
    @State private var toRemove: TVApp?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if model.link == .ready {
                Text("On this TV")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Palette.quietInk)
                    .padding(.horizontal, 28)
                    .accessibilityAddTraits(.isHeader)
                if model.apps.isEmpty {
                    Text(model.appsLoaded ? "Apps you install show up here." : "Loading")
                        .font(.system(size: 14))
                        .foregroundStyle(Palette.quietInk)
                        .padding(.horizontal, 28)
                } else {
                    ScrollView(.horizontal) {
                        HStack(alignment: .top, spacing: 16) {
                            ForEach(model.apps) { app in
                                AppTile(app: app, isRemoving: model.removing.contains(app.package)) { toRemove = app }
                                    .transition(.asymmetric(
                                        insertion: .offset(y: -70).combined(with: .scale(scale: 0.92)).combined(with: .opacity),
                                        removal: .scale(scale: 0.92).combined(with: .opacity)))
                            }
                        }
                        .padding(.horizontal, 28)
                        .padding(.vertical, 6)
                    }
                    .scrollIndicators(.never)
                    .scrollClipDisabled()
                    .padding(.vertical, -6)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .confirmationDialog(
            "Remove \(toRemove?.name ?? "")?",
            isPresented: Binding { toRemove != nil } set: { if !$0 { toRemove = nil } },
            presenting: toRemove
        ) { app in
            Button("Remove", role: .destructive) { model.remove(app) }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text("This deletes the app and its data from your TV.")
        }
    }
}

private struct AppTile: View {
    @Environment(AppModel.self) private var model
    let app: TVApp
    let isRemoving: Bool
    let askToRemove: () -> Void
    @State private var isHovered = false

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            Button { model.open(package: app.package) } label: {
                TileArt(artwork: app.info?.artwork, name: app.name)
                    .frame(width: 148, height: 83)
                    .clipShape(.rect(cornerRadius: 9, style: .continuous))
            }
            .buttonStyle(TileButtonStyle(isHovered: isHovered))
            .accessibilityLabel("Open \(app.name) on TV")
            .help("Open on TV")
            .overlay(alignment: .topTrailing) {
                Button(action: askToRemove) {
                    Image(systemName: "xmark")
                        .font(.system(size: 9, weight: .bold))
                        .foregroundStyle(.white)
                        .frame(width: 22, height: 22)
                        .background(.black.opacity(0.7), in: .circle)
                        .contentShape(.circle.inset(by: -4))
                }
                .buttonStyle(.plain)
                .padding(5)
                .opacity(isHovered ? 1 : 0)
                .offset(y: isHovered ? -3 : 0)
                .accessibilityLabel("Remove \(app.name)")
                .help("Remove")
            }
            Text(app.name)
                .font(.system(size: 12.5, weight: .medium))
                .foregroundStyle(Palette.ink)
                .lineLimit(1)
                .frame(width: 148, alignment: .leading)
        }
        .opacity(isRemoving ? 0.4 : 1)
        .disabled(isRemoving)
        .onHover { isHovered = $0 }
        .animation(.easeOut(duration: 0.16), value: isHovered)
        .contextMenu {
            Button("Open on TV") { model.open(package: app.package) }
            Button("Remove", role: .destructive, action: askToRemove)
        }
    }
}

private struct TileButtonStyle: ButtonStyle {
    let isHovered: Bool
    @Environment(\.isFocused) private var isFocused

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .overlay { if isFocused { RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Palette.ink, lineWidth: 2).padding(-4) } }
            .shadow(color: .black.opacity(isHovered ? 0.28 : 0.14), radius: isHovered ? 9 : 3, y: isHovered ? 6 : 2)
            .offset(y: isHovered ? -3 : 0)
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .animation(Motion.press, value: configuration.isPressed)
    }
}
