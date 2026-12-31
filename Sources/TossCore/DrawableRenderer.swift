import AppKit

/// Draws the Android drawables that launcher icons are made of: bitmaps, vectors, adaptive icons and flat colors.
struct DrawableRenderer {
    let archive: ZipArchive
    let table: ResourceTable
    // Drawings can refer to each other, so one small file could ask for endless work.
    private let steps = Budget(400), bytes = Budget(48 << 20)

    init(archive: ZipArchive, table: ResourceTable) {
        self.archive = archive
        self.table = table
    }

    private func read(_ path: String, limit: Int) async -> Data? {
        guard steps.take(), let entry = archive.entries[path], bytes.take(entry.size) else { return nil }
        return try? await archive.data(path, limit: limit)
    }

    func image(for value: ResourceValue?) async -> CGImage? {
        for path in files(for: value) {
            if let image = await image(at: path, size: 432, depth: 0) { return image }
        }
        return nil
    }

    /// Best first: scalable XML, then the sharpest bitmap.
    private func files(for value: ResourceValue?) -> [String] {
        table.resolve(value)
            .compactMap { c in c.value.string.map { (path: $0, density: c.density) } }
            .sorted { a, b in
                let ax = a.path.hasSuffix(".xml"), bx = b.path.hasSuffix(".xml")
                return ax == bx ? a.density > b.density : ax
            }
            .map(\.path)
    }

    private func image(at path: String, size: Int, depth: Int) async -> CGImage? {
        guard depth < 5, let data = await read(path, limit: 16 << 20) else { return nil }
        if let node = BinaryXML.parse(data), !node.name.isEmpty {
            return await draw(node, size: size, depth: depth)
        }
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let facts = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = facts[kCGImagePropertyPixelWidth] as? Int, let height = facts[kCGImagePropertyPixelHeight] as? Int,
              width <= 8192, height <= 8192 else { return nil }
        return CGImageSourceCreateImageAtIndex(source, 0, nil)
    }

    private func layer(_ node: XMLNode?, size: Int, depth: Int) async -> CGImage? {
        guard let node else { return nil }
        if let value = node["drawable"] {
            if let color = color(value) { return flat(color, size) }
            for path in files(for: value) {
                if let image = await image(at: path, size: size, depth: depth + 1) { return image }
            }
            return nil
        }
        guard let child = node.children.first else { return nil }
        return await draw(child, size: size, depth: depth + 1)
    }

    private func draw(_ node: XMLNode, size: Int, depth: Int) async -> CGImage? {
        guard depth < 5, steps.take() else { return nil }
        switch node.name {
        case "adaptive-icon":
            // Layers are 108dp with the middle 72dp visible.
            let full = size * 3 / 2
            let back = await layer(node.children.first { $0.name == "background" }, size: full, depth: depth)
            let front = await layer(node.children.first { $0.name == "foreground" }, size: full, depth: depth)
            guard front != nil || back != nil, let context = makeContext(size, size) else { return nil }
            let frame = CGRect(x: -size / 4, y: -size / 4, width: full, height: full)
            if let back { context.draw(back, in: frame) }
            if let front { context.draw(front, in: frame) }
            return context.makeImage()
        case "layer-list", "transition":
            guard let context = makeContext(size, size) else { return nil }
            var drew = false
            for item in node.children {
                if let image = await layer(item, size: size, depth: depth) {
                    context.draw(image, in: CGRect(x: 0, y: 0, width: size, height: size))
                    drew = true
                }
            }
            return drew ? context.makeImage() : nil
        case "bitmap":
            guard let path = files(for: node["src"]).first else { return nil }
            return await image(at: path, size: size, depth: depth + 1)
        case "inset":
            return await layer(node, size: size, depth: depth)
        case "color":
            return color(node["color"]).flatMap { flat($0, size) }
        case "shape":
            if let fill = color(node.children.first { $0.name == "solid" }?["color"]) { return flat(fill, size) }
            guard let gradient = node.children.first(where: { $0.name == "gradient" }),
                  let start = color(gradient["startColor"]), let end = color(gradient["endColor"]) else { return nil }
            return svg("""
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><defs>\
                <linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" \(paint("stop", start))/>\
                <stop offset="1" \(paint("stop", end))/></linearGradient></defs><rect width="1" height="1" fill="url(#g)"/></svg>
                """, size)
        case "vector":
            return await vector(node, size: size)
        default:
            return nil
        }
    }

    // MARK: Colors

    private func color(_ value: ResourceValue?) -> Int? {
        guard let value else { return nil }
        if let color = value.color { return color }
        switch value.reference {
        case 0x0106_000b: return 0xffff_ffff
        case 0x0106_000c: return 0xff00_0000
        case 0x0106_000d: return 0
        default: return table.resolve(value).lazy.compactMap(\.value.color).first
        }
    }

    private func flat(_ color: Int, _ size: Int) -> CGImage? {
        guard let context = makeContext(size, size) else { return nil }
        let c = [16, 8, 0, 24].map { CGFloat(color >> $0 & 0xff) / 255 }
        context.setFillColor(CGColor(srgbRed: c[0], green: c[1], blue: c[2], alpha: c[3]))
        context.fill(CGRect(x: 0, y: 0, width: size, height: size))
        return context.makeImage()
    }

    private func paint(_ kind: String, _ color: Int, alpha: Double = 1) -> String {
        let hex = String(format: "#%06x", color & 0xffffff)
        let opacity = Double(color >> 24 & 0xff) / 255 * alpha
        return kind == "stop"
            ? "stop-color=\"\(hex)\" stop-opacity=\"\(opacity)\""
            : "\(kind)=\"\(hex)\" \(kind)-opacity=\"\(opacity)\""
    }

    // MARK: Vectors, by way of SVG

    private func vector(_ node: XMLNode, size: Int) async -> CGImage? {
        let width = node["viewportWidth"]?.number ?? 24, height = node["viewportHeight"]?.number ?? 24
        guard width > 0, height > 0 else { return nil }
        var definitions = "", counter = 0
        let body = await markup(node.children, &definitions, &counter)
        return svg("""
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 \(width) \(height)"><defs>\(definitions)</defs>\(body)</svg>
            """, size)
    }

    private func markup(_ nodes: [XMLNode], _ definitions: inout String, _ counter: inout Int) async -> String {
        var result = "", clip = ""
        for node in nodes {
            switch node.name {
            case "group":
                let n = { (key: String, fallback: Double) in node[key]?.number ?? fallback }
                let px = n("pivotX", 0), py = n("pivotY", 0)
                let transform = "translate(\(n("translateX", 0) + px) \(n("translateY", 0) + py)) "
                    + "rotate(\(n("rotation", 0))) scale(\(n("scaleX", 1)) \(n("scaleY", 1))) translate(\(-px) \(-py))"
                result += "<g transform=\"\(transform)\"\(clip)>\(await markup(node.children, &definitions, &counter))</g>"
            case "clip-path":
                guard let path = pathData(node) else { continue }
                counter += 1
                definitions += "<clipPath id=\"c\(counter)\"><path d=\"\(path)\"/></clipPath>"
                clip = " clip-path=\"url(#c\(counter))\""
            case "path":
                guard let path = pathData(node) else { continue }
                var style = "fill=\"none\""
                if let value = node["fillColor"] {
                    if let color = color(value) {
                        style = paint("fill", color, alpha: node["fillAlpha"]?.number ?? 1)
                    } else if let gradient = await gradient(value, id: counter + 1) {
                        counter += 1
                        definitions += gradient
                        style = "fill=\"url(#g\(counter))\""
                    }
                }
                if node["fillType"]?.int == 1 { style += " fill-rule=\"evenodd\"" }
                if let stroke = color(node["strokeColor"]), let width = node["strokeWidth"]?.number, width > 0 {
                    let cap = ["butt", "round", "square"], join = ["miter", "round", "bevel"]
                    style += " " + paint("stroke", stroke, alpha: node["strokeAlpha"]?.number ?? 1)
                    style += " stroke-width=\"\(width)\""
                    if let i = node["strokeLineCap"]?.int, cap.indices.contains(i) { style += " stroke-linecap=\"\(cap[i])\"" }
                    if let i = node["strokeLineJoin"]?.int, join.indices.contains(i) { style += " stroke-linejoin=\"\(join[i])\"" }
                }
                result += "<path d=\"\(path)\" \(style)\(clip)/>"
            default: break
            }
        }
        return result
    }

    private func pathData(_ node: XMLNode) -> String? {
        guard let path = table.string(node["pathData"]) else { return nil }
        let allowed = CharacterSet(charactersIn: "MmLlHhVvCcSsQqTtAaZzEe0123456789+-., \n\t")
        return path.unicodeScalars.allSatisfy(allowed.contains) ? path : nil
    }

    private func gradient(_ value: ResourceValue, id: Int) async -> String? {
        for path in files(for: value) {
            guard let data = await read(path, limit: 1 << 20), let node = BinaryXML.parse(data),
                  node.name == "gradient" else { continue }
            var stops = node.children.filter { $0.name == "item" }.compactMap { item in
                color(item["color"]).map { (offset: item["offset"]?.number ?? 0, color: $0) }
            }
            if stops.isEmpty {
                stops = [("startColor", 0.0), ("centerColor", 0.5), ("endColor", 1.0)].compactMap { key, offset in
                    color(node[key]).map { (offset: offset, color: $0) }
                }
            }
            let n = { (key: String) in node[key]?.number ?? 0 }
            let markup = stops.map { "<stop offset=\"\($0.offset)\" \(paint("stop", $0.color))/>" }.joined()
            return node["type"]?.int == 1
                ? "<radialGradient id=\"g\(id)\" gradientUnits=\"userSpaceOnUse\" cx=\"\(n("centerX"))\" cy=\"\(n("centerY"))\" r=\"\(n("gradientRadius"))\">\(markup)</radialGradient>"
                : "<linearGradient id=\"g\(id)\" gradientUnits=\"userSpaceOnUse\" x1=\"\(n("startX"))\" y1=\"\(n("startY"))\" x2=\"\(n("endX"))\" y2=\"\(n("endY"))\">\(markup)</linearGradient>"
        }
        return nil
    }

    private func svg(_ markup: String, _ size: Int) -> CGImage? {
        guard let image = NSImage(data: Data(markup.utf8)), let context = makeContext(size, size) else { return nil }
        let previous = NSGraphicsContext.current
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
        defer { NSGraphicsContext.current = previous }
        image.draw(in: NSRect(x: 0, y: 0, width: size, height: size))
        return context.makeImage()
    }
}
