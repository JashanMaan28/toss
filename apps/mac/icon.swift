// Draws the app icon: swift apps/mac/icon.swift out.iconset
import AppKit

let folder = URL(filePath: CommandLine.arguments[1])
try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)

func color(_ hex: Int, _ alpha: CGFloat = 1) -> NSColor {
    NSColor(srgbRed: CGFloat(hex >> 16 & 255) / 255, green: CGFloat(hex >> 8 & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: alpha)
}
func shape(_ rect: NSRect, _ radius: CGFloat) -> NSBezierPath { NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius) }
func shadow(_ color: NSColor, _ blur: CGFloat, _ y: CGFloat = 0) {
    let shadow = NSShadow()
    shadow.shadowColor = color
    shadow.shadowBlurRadius = blur
    shadow.shadowOffset = NSSize(width: 0, height: y)
    shadow.set()
}

func draw(_ pixels: Int) -> Data {
    let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels, bitsPerSample: 8, samplesPerPixel: 4,
        hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    let context = NSGraphicsContext(bitmapImageRep: rep)!
    NSGraphicsContext.current = context
    let k = CGFloat(pixels) / 1024
    context.cgContext.scaleBy(x: k, y: k)

    let tile = shape(NSRect(x: 100, y: 100, width: 824, height: 824), 186)
    NSGradient(starting: color(0x223140), ending: color(0x35495B))!.draw(in: tile, angle: 90)
    tile.addClip()

    // Shelf
    color(0x141D26).setFill()
    NSRect(x: 100, y: 100, width: 824, height: 190).fill()

    // Light behind the TV, then the TV. Shadow offsets and blurs ignore the CTM, so scale them.
    let tv = NSRect(x: 212, y: 312, width: 600, height: 338)
    for blur in [230.0, 110.0] {
        NSGraphicsContext.saveGraphicsState()
        shadow(color(0xFFB454), blur * k)
        color(0xFFB454).setFill()
        shape(tv, 40).fill()
        NSGraphicsContext.restoreGraphicsState()
    }
    color(0x07090C).setFill()
    shape(tv, 40).fill()
    for x in [330.0, 670.0] { NSRect(x: x, y: 288, width: 24, height: 28).fill() }
    NSGradient(starting: color(0x121C26), ending: color(0x4A3A2A))!.draw(in: shape(tv.insetBy(dx: 18, dy: 18), 24), angle: 60)

    // An app in mid-throw
    context.cgContext.translateBy(x: 512, y: 610)
    context.cgContext.rotate(by: -0.16)
    NSGraphicsContext.saveGraphicsState()
    shadow(color(0x000000, 0.45), 46 * k, -22 * k)
    color(0xFFB454).setFill()
    shape(NSRect(x: -168, y: -95, width: 336, height: 190), 34).fill()
    NSGraphicsContext.restoreGraphicsState()
    let play = NSBezierPath()
    play.move(to: NSPoint(x: -30, y: 48))
    play.line(to: NSPoint(x: 50, y: 0))
    play.line(to: NSPoint(x: -30, y: -48))
    play.close()
    play.lineJoinStyle = .round
    play.lineWidth = 22
    color(0x2A1B08).set()
    play.fill()
    play.stroke()

    NSGraphicsContext.restoreGraphicsState()
    return rep.representation(using: .png, properties: [:])!
}

for size in [16, 32, 128, 256, 512] {
    try draw(size).write(to: folder.appending(path: "icon_\(size)x\(size).png"))
    try draw(size * 2).write(to: folder.appending(path: "icon_\(size)x\(size)@2x.png"))
}
