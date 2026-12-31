import CoreGraphics
import Foundation
import ImageIO

/// App artwork, stored as PNG so it can be cached and sent between tasks.
public struct Artwork: Sendable, Codable, Equatable {
    public let png: Data
    public let isBanner: Bool
    /// Average vivid color, 0...1 RGB.
    public let tint: [Double]

    init?(_ image: CGImage, isBanner: Bool) {
        let output = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(output, "public.png" as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, image, nil)
        guard CGImageDestinationFinalize(destination) else { return nil }
        png = output as Data
        self.isBanner = isBanner
        tint = Self.vividColor(of: image)
    }

    static func vividColor(of image: CGImage) -> [Double] {
        let side = 24
        guard let context = makeContext(side, side) else { return [0.5, 0.65, 0.8] }
        context.interpolationQuality = .medium
        context.draw(image, in: CGRect(x: 0, y: 0, width: side, height: side))
        guard let data = context.data?.assumingMemoryBound(to: UInt8.self) else { return [0.5, 0.65, 0.8] }

        // Vote by hue, then average only the winner, so two-color icons don't blend into mud.
        var votes = Array(repeating: (weight: 0.0, sum: [0.0, 0.0, 0.0]), count: 12)
        for i in 0..<side * side {
            let alpha = Double(data[i * 4 + 3]) / 255
            guard alpha > 0.5 else { continue }
            let rgb = (0..<3).map { min(1, Double(data[i * 4 + $0]) / 255 / alpha) }
            let high = rgb.max()!, chroma = high - rgb.min()!
            let sector = switch high {
            case _ where chroma == 0: 0.0
            case rgb[0]: (rgb[1] - rgb[2]) / chroma + 6
            case rgb[1]: (rgb[2] - rgb[0]) / chroma + 2
            default: (rgb[0] - rgb[1]) / chroma + 4
            }
            let w = chroma * chroma + 0.0005
            let hue = Int((sector * 2).rounded()) % 12
            votes[hue].weight += w
            for c in 0..<3 { votes[hue].sum[c] += rgb[c] * w }
        }
        let (weight, total) = votes.max { $0.weight < $1.weight }!
        guard weight > 0 else { return [0.5, 0.65, 0.8] }
        let color = total.map { $0 / weight }
        let lift = max(color.max()!, 0.01)
        return color.map { min(1, $0 / lift * max(lift, 0.8)) }
    }
}

func makeContext(_ width: Int, _ height: Int) -> CGContext? {
    CGContext(
        data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
        space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
}
