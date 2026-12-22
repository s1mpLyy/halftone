import Foundation

#if canImport(CoreGraphics)
import CoreGraphics
import CoreText

extension Bitmap {
    /// Draws with Core Graphics in this bitmap; (0, 0) is the top left and y goes down.
    /// `origin` is the document position of the bitmap's corner.
    public func draw(origin: (x: Int, y: Int) = (0, 0), _ f: (CGContext) -> Void) {
        guard let c = CGContext(data: px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: Bitmap.colorSpace,
                                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return }
        c.translateBy(x: 0, y: CGFloat(h)); c.scaleBy(x: 1, y: -1)
        c.translateBy(x: CGFloat(-origin.x), y: CGFloat(-origin.y))
        f(c)
    }
    public static let colorSpace = CGColorSpace(name: CGColorSpace.sRGB)!

    /// A copy as a CGImage.
    public var cgImage: CGImage? {
        guard let p = CGDataProvider(data: Data(bytes: px, count: byteCount) as CFData) else { return nil }
        return CGImage(width: w, height: h, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: w * 4, space: Bitmap.colorSpace,
                       bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue), provider: p, decode: nil, shouldInterpolate: true, intent: .defaultIntent)
    }
    /// Decoded into sRGB, optionally scaled down.
    public convenience init(_ image: CGImage, width: Int? = nil, height: Int? = nil) {
        self.init(width ?? image.width, height ?? image.height)
        draw { c in
            c.interpolationQuality = .high
            c.translateBy(x: 0, y: CGFloat(h)); c.scaleBy(x: 1, y: -1)
            c.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
        }
    }
}

extension Mask {
    /// Area inside a path, with smooth edges.
    public convenience init(_ w: Int, _ h: Int, path: CGPath) {
        self.init(w, h)
        guard let c = CGContext(data: px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return }
        c.translateBy(x: 0, y: CGFloat(h)); c.scaleBy(x: 1, y: -1)
        c.setFillColor(gray: 1, alpha: 1)
        c.addPath(path); c.fillPath(using: .evenOdd)
    }
}

extension RGB {
    public var cgColor: CGColor { CGColor(colorSpace: Bitmap.colorSpace, components: [CGFloat(r) / 255, CGFloat(g) / 255, CGFloat(b) / 255, 1])! }
}

extension ShapeData {
    public var path: CGPath {
        let p = CGMutablePath(), r = CGRect(x: x, y: y, width: w, height: h).standardized
        switch kind {
        case .rect:
            let k = min(radius, r.width / 2, r.height / 2)
            if k > 0 { p.addRoundedRect(in: r, cornerWidth: k, cornerHeight: k) } else { p.addRect(r) }
        case .ellipse: p.addEllipse(in: r)
        case .polygon:
            let n = max(3, sides)
            p.addLines(between: (0..<n).map { i in
                let a = -Double.pi / 2 + Double(i) / Double(n) * 2 * .pi
                return CGPoint(x: x + w / 2 + cos(a) * w / 2, y: y + h / 2 + sin(a) * h / 2)
            })
            p.closeSubpath()
        case .line: p.move(to: CGPoint(x: x, y: y)); p.addLine(to: CGPoint(x: x + w, y: y + h))
        case .path:
            guard let f = points.first else { break }
            func seg(_ a: PathPoint, _ b: PathPoint) { p.addCurve(to: CGPoint(x: b.x, y: b.y), control1: CGPoint(x: a.ox, y: a.oy), control2: CGPoint(x: b.ix, y: b.iy)) }
            p.move(to: CGPoint(x: f.x, y: f.y))
            for i in points.indices.dropFirst() { seg(points[i - 1], points[i]) }
            if closed, points.count > 2 { seg(points.last!, f); p.closeSubpath() }
        }
        return p
    }
    fileprivate func draw(_ c: CGContext) {
        if let fill, kind != .line { c.setFillColor(RGB(hex: fill).cgColor); c.addPath(path); c.fillPath() }
        if let stroke, strokeWidth > 0 {
            c.setStrokeColor(RGB(hex: stroke).cgColor); c.setLineWidth(strokeWidth); c.setLineJoin(.round); c.setLineCap(.round)
            c.addPath(path); c.strokePath()
        }
    }
}

extension TextData {
    public var ctFont: CTFont {
        var f = CTFontCreateWithName(font as CFString, size, nil)
        var t: CTFontSymbolicTraits = []
        if bold { t.insert(.traitBold) }
        if italic { t.insert(.traitItalic) }
        if !t.isEmpty, let g = CTFontCreateCopyWithSymbolicTraits(f, size, nil, t, [.traitBold, .traitItalic]) { f = g }
        return f
    }
    private var lines: [(CTLine, Double)] {
        let f = ctFont
        return text.components(separatedBy: "\n").map { s in
            let a: [NSAttributedString.Key: Any] = [.init(kCTFontAttributeName as String): f, .init(kCTForegroundColorAttributeName as String): RGB(hex: color).cgColor,
                                                    .init(kCTKernAttributeName as String): letterSpacing]
            let l = CTLineCreateWithAttributedString(NSAttributedString(string: s, attributes: a))
            return (l, CTLineGetTypographicBounds(l, nil, nil, nil))
        }
    }
    /// The text block in document space.
    public var box: CGRect {
        let l = lines, w = max(4, l.map(\.1).max() ?? 0), lh = size * lineHeight
        return CGRect(x: align == .left ? x : align == .center ? x - w / 2 : x - w, y: y, width: w, height: lh * Double(max(1, l.count)))
    }
    /// Distance from `y` to the first line's baseline.
    var baseline: Double { let f = ctFont, up = CTFontGetAscent(f), down = CTFontGetDescent(f); return (size * lineHeight - up - down) / 2 + up }
    fileprivate func draw(_ c: CGContext) {
        let f = ctFont, up = CTFontGetAscent(f), down = CTFontGetDescent(f), lh = size * lineHeight
        c.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
        for (i, l) in lines.enumerated() {
            let left = align == .left ? x : align == .center ? x - l.1 / 2 : x - l.1
            // centre each line's glyph box in its line height
            c.textPosition = CGPoint(x: left, y: y + Double(i) * lh + (lh - up - down) / 2 + up)
            CTLineDraw(l.0, c)
        }
    }
}

extension Doc {
    /// Redraws the cached pixels of a text or shape layer from its data.
    public func renderVector(_ l: Layer) {
        let r: CGRect
        if let t = l.text { r = t.box.insetBy(dx: -t.size, dy: -t.size) } else if let s = l.shape { r = s.path.boundingBoxOfPath.insetBy(dx: -s.strokeWidth - 2, dy: -s.strokeWidth - 2) } else { return }
        let area = r.isNull || r.isInfinite ? nil : IntRect(covering: r.minX, r.minY, r.width, r.height).intersection(bounds.inset(-max(w, h) / 4))
        let a = area ?? IntRect(x: 0, y: 0, w: 1, h: 1), b = Bitmap(a.w, a.h)
        if area != nil { b.draw(origin: (a.x, a.y)) { c in l.text?.draw(c); l.shape?.draw(c) } }
        l.bitmap = b; l.x = a.x; l.y = a.y
    }
}
#else
extension TextData { var baseline: Double { size * (lineHeight - 1) / 2 + size * 0.8 } }
extension Doc {
    /// Text and shapes need Core Graphics; elsewhere they keep the pixels they were loaded with.
    public func renderVector(_ l: Layer) {}
}
#endif
