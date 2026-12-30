import SwiftUI
import TossCore

/// The room is neutral. Color only ever comes from the app on screen.
enum Palette {
    static let wall = dynamic(light: 0xDDE4E8, dark: 0x1B2631)
    static let shelf = dynamic(light: 0xF1F4F5, dark: 0x131B23)
    static let shelfEdge = dynamic(light: 0xFFFFFF, dark: 0x2B3946)
    static let ink = dynamic(light: 0x17222C, dark: 0xE8EEF2)
    static let quietInk = dynamic(light: 0x51606C, dark: 0x9AABB8)
    static let idleGlow = Color(hex: 0x86AFCB)
    static let bezel = Color(hex: 0x07090C)
    static let screen = Color(hex: 0x0E151C)
    static let screenInk = Color(hex: 0xF3F7F9)
    static let screenQuiet = Color(hex: 0xA9B8C3)

    private static func dynamic(light: Int, dark: Int) -> Color {
        Color(nsColor: NSColor(name: nil) { appearance in
            NSColor(Color(hex: appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? dark : light))
        })
    }
}

enum Motion {
    static let swap = Animation.smooth(duration: 0.32)
    static let glow = Animation.smooth(duration: 0.7)
    static let land = Animation.spring(duration: 0.45, bounce: 0.18)
    static let press = Animation.easeOut(duration: 0.12)
}

extension Color {
    init(hex: Int) {
        self.init(.sRGB, red: Double(hex >> 16 & 0xff) / 255, green: Double(hex >> 8 & 0xff) / 255, blue: Double(hex & 0xff) / 255)
    }

    init(artwork: Artwork) {
        self.init(.sRGB, red: artwork.tint[0], green: artwork.tint[1], blue: artwork.tint[2])
    }
}

/// Buttons on the TV screen: a filled one for the main action, a quiet one for the rest.
struct ScreenButtonStyle: ButtonStyle {
    var isPrimary = true
    var scale = 1.0
    @State private var isHovered = false
    @Environment(\.isFocused) private var isFocused

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 13 * scale, weight: .semibold))
            .foregroundStyle(isPrimary ? Palette.screen : Palette.screenInk)
            .padding(.horizontal, 15 * scale)
            .frame(height: 32 * scale)
            .background(
                isPrimary ? Palette.screenInk.opacity(isHovered ? 1 : 0.92) : Palette.screenInk.opacity(isHovered ? 0.2 : 0.13),
                in: .capsule)
            .overlay { if isFocused { Capsule().strokeBorder(Palette.idleGlow, lineWidth: 2).padding(-3) } }
            .contentShape(.capsule)
            .scaleEffect(configuration.isPressed ? 0.96 : 1)
            .animation(Motion.press, value: configuration.isPressed)
            .onHover { isHovered = $0 }
    }
}

/// An app as the TV's home screen shows it: its banner, or its icon on its own color.
struct TileArt: View {
    let artwork: Artwork?
    let name: String

    var body: some View {
        GeometryReader { box in
            if let artwork, let image = ImageStore.image(artwork) {
                if artwork.isBanner {
                    Image(nsImage: image).resizable().interpolation(.high).scaledToFill()
                        .frame(width: box.size.width, height: box.size.height)
                } else {
                    ZStack {
                        Color(artwork: artwork).mix(with: .black, by: 0.45)
                        Image(nsImage: image).resizable().interpolation(.high).scaledToFit()
                            .clipShape(.rect(cornerRadius: box.size.height * 0.13, style: .continuous))
                            .frame(height: box.size.height * 0.58)
                    }
                }
            } else {
                ZStack {
                    Color(hex: 0x33424F)
                    Text(name.prefix(1).uppercased())
                        .font(.system(size: box.size.height * 0.42, weight: .semibold).width(.expanded))
                        .foregroundStyle(Palette.screenInk.opacity(0.75))
                }
            }
        }
        .clipped()
        .accessibilityHidden(true)
    }
}

private enum ImageStore {
    private static let cache = NSCache<NSData, NSImage>()

    static func image(_ artwork: Artwork) -> NSImage? {
        let key = artwork.png as NSData
        if let hit = cache.object(forKey: key) { return hit }
        guard let image = NSImage(data: artwork.png) else { return nil }
        cache.setObject(image, forKey: key)
        return image
    }
}
