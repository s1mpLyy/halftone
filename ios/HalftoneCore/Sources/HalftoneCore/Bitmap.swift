import Foundation

/// Integer rectangle in document or bitmap pixels (top-left origin).
public struct IntRect: Equatable, Hashable, Sendable {
    public var x, y, w, h: Int
    public init(x: Int, y: Int, w: Int, h: Int) { self.x = x; self.y = y; self.w = w; self.h = h }

    /// Smallest whole-pixel rect containing the given float rect.
    public init(covering x: Double, _ y: Double, _ w: Double, _ h: Double) {
        let x0 = Int(x.rounded(.down)), y0 = Int(y.rounded(.down))
        self.init(x: x0, y: y0, w: Int((x + w).rounded(.up)) - x0, h: Int((y + h).rounded(.up)) - y0)
    }

    public var maxX: Int { x + w }
    public var maxY: Int { y + h }
    public var isEmpty: Bool { w <= 0 || h <= 0 }
    public var area: Int { isEmpty ? 0 : w * h }

    public func intersection(_ o: IntRect) -> IntRect? {
        let x0 = max(x, o.x), y0 = max(y, o.y), x1 = min(maxX, o.maxX), y1 = min(maxY, o.maxY)
        return x1 > x0 && y1 > y0 ? IntRect(x: x0, y: y0, w: x1 - x0, h: y1 - y0) : nil
    }
    public func union(_ o: IntRect?) -> IntRect {
        guard let o, !o.isEmpty else { return self }
        if isEmpty { return o }
        let x0 = min(x, o.x), y0 = min(y, o.y)
        return IntRect(x: x0, y: y0, w: max(maxX, o.maxX) - x0, h: max(maxY, o.maxY) - y0)
    }
    public func offset(_ dx: Int, _ dy: Int) -> IntRect { IntRect(x: x + dx, y: y + dy, w: w, h: h) }
    public func inset(_ d: Int) -> IntRect { IntRect(x: x + d, y: y + d, w: w - 2 * d, h: h - 2 * d) }
    public func contains(_ px: Int, _ py: Int) -> Bool { px >= x && py >= y && px < maxX && py < maxY }
}

/// An RGBA image, 8 bits per channel, colour premultiplied by alpha, rows packed.
///
/// Undo snapshots keep bitmaps by reference, so outside `Doc.pixelEdit` replace a layer's bitmap
/// instead of drawing into it.
public final class Bitmap: @unchecked Sendable {
    public let w, h: Int
    public let px: UnsafeMutablePointer<UInt8>
    public var byteCount: Int { w * h * 4 }
    public var bounds: IntRect { IntRect(x: 0, y: 0, w: w, h: h) }

    /// Transparent. Uses calloc, so untouched areas of a large bitmap cost no memory.
    public init(_ w: Int, _ h: Int) {
        self.w = max(1, w); self.h = max(1, h)
        px = calloc(self.w * self.h, 4)!.assumingMemoryBound(to: UInt8.self)
    }
    deinit { free(px) }

    public convenience init(_ w: Int, _ h: Int, fill c: RGB, alpha: Double = 1) {
        self.init(w, h)
        fill(c, alpha: alpha)
    }

    public func fill(_ c: RGB, alpha: Double = 1) {
        let a = u8(alpha * 255)
        let v: [UInt8] = [mul255(c.r, a), mul255(c.g, a), mul255(c.b, a), a]
        let n = w * h
        v.withUnsafeBytes { memset_pattern(px, $0.baseAddress!, n) }
    }

    public func copy() -> Bitmap {
        let b = Bitmap(w, h)
        memcpy(b.px, px, byteCount)
        return b
    }

    @inline(__always) public func at(_ x: Int, _ y: Int) -> UnsafeMutablePointer<UInt8> { px + (y * w + x) * 4 }

    /// Copy of `r`; parts outside the bitmap are transparent.
    public func crop(_ r: IntRect) -> Bitmap {
        let out = Bitmap(r.w, r.h)
        guard let i = r.intersection(bounds) else { return out }
        for y in i.y..<i.maxY { memcpy(out.at(i.x - r.x, y - r.y), at(i.x, y), i.w * 4) }
        return out
    }

    /// Overwrites pixels with `src` placed at (x, y).
    public func paste(_ src: Bitmap, _ x: Int, _ y: Int) {
        guard let i = IntRect(x: x, y: y, w: src.w, h: src.h).intersection(bounds) else { return }
        for yy in i.y..<i.maxY { memcpy(at(i.x, yy), src.at(i.x - x, yy - y), i.w * 4) }
    }

    /// Straight (not premultiplied) colour of one pixel.
    public func color(_ x: Int, _ y: Int) -> (r: Int, g: Int, b: Int, a: Int) {
        let p = at(x, y), a = Int(p[3])
        if a == 0 { return (0, 0, 0, 0) }
        return (unmul(p[0], a), unmul(p[1], a), unmul(p[2], a), a)
    }

    /// Tight bounds of pixels with alpha above `threshold`.
    public func alphaBounds(threshold: UInt8 = 0) -> IntRect? {
        boundsOf(w: w, h: h) { px[$0 * 4 + 3] > threshold }
    }

    /// The alpha channel as a mask.
    public func alphaMask() -> Mask {
        let m = Mask(w, h)
        for i in 0..<(w * h) { m.px[i] = px[i * 4 + 3] }
        return m
    }
}

/// One 8-bit coverage value per pixel. Used for layer masks and selections; 255 reveals / is selected.
public final class Mask: @unchecked Sendable {
    public let w, h: Int
    public let px: UnsafeMutablePointer<UInt8>
    public var bounds: IntRect { IntRect(x: 0, y: 0, w: w, h: h) }

    public init(_ w: Int, _ h: Int, fill v: UInt8 = 0) {
        self.w = max(1, w); self.h = max(1, h)
        px = calloc(self.w * self.h, 1)!.assumingMemoryBound(to: UInt8.self)
        if v != 0 { memset(px, Int32(v), self.w * self.h) }
    }
    deinit { free(px) }

    public func copy() -> Mask {
        let m = Mask(w, h)
        memcpy(m.px, px, w * h)
        return m
    }
    @inline(__always) public func at(_ x: Int, _ y: Int) -> UnsafeMutablePointer<UInt8> { px + y * w + x }

    /// Copy of `r`; parts outside are `outside`.
    public func crop(_ r: IntRect, outside: UInt8 = 0) -> Mask {
        let out = Mask(r.w, r.h, fill: outside)
        guard let i = r.intersection(bounds) else { return out }
        for y in i.y..<i.maxY { memcpy(out.at(i.x - r.x, y - r.y), at(i.x, y), i.w) }
        return out
    }
    public func paste(_ src: Mask, _ x: Int, _ y: Int) {
        guard let i = IntRect(x: x, y: y, w: src.w, h: src.h).intersection(bounds) else { return }
        for yy in i.y..<i.maxY { memcpy(at(i.x, yy), src.at(i.x - x, yy - y), i.w) }
    }
    public func alphaBounds(threshold: UInt8 = 0) -> IntRect? { boundsOf(w: w, h: h) { px[$0] > threshold } }
    public var isEmpty: Bool { alphaBounds() == nil }
    /// Hides nothing.
    public var isFull: Bool { !(0..<(w * h)).contains { px[$0] != 255 } }

    /// Same mask as a solid-colour bitmap (used to save masks and preview them).
    public func bitmap(_ c: RGB = .black) -> Bitmap {
        let b = Bitmap(w, h)
        for i in 0..<(w * h) where px[i] != 0 {
            let a = px[i], p = b.px + i * 4
            p[0] = mul255(c.r, a); p[1] = mul255(c.g, a); p[2] = mul255(c.b, a); p[3] = a
        }
        return b
    }
}

private func boundsOf(w: Int, h: Int, _ hit: (Int) -> Bool) -> IntRect? {
    func row(_ y: Int) -> Bool { for i in (y * w)..<(y * w + w) where hit(i) { return true }; return false }
    guard let top = (0..<h).first(where: row), let bottom = (top..<h).last(where: row) else { return nil }
    var left = w, right = -1
    for y in top...bottom {
        var x = 0
        while x < left { if hit(y * w + x) { left = x; break }; x += 1 }
        x = w - 1
        while x > right { if hit(y * w + x) { right = x; break }; x -= 1 }
    }
    return IntRect(x: left, y: top, w: right - left + 1, h: bottom - top + 1)
}

private func memset_pattern(_ dst: UnsafeMutablePointer<UInt8>, _ v: UnsafeRawPointer, _ n: Int) {
    let p = v.loadUnaligned(as: UInt32.self)
    dst.withMemoryRebound(to: UInt32.self, capacity: n) { $0.update(repeating: p, count: n) }
}

// MARK: - small numeric helpers

@inline(__always) public func u8(_ v: Double) -> UInt8 { v <= 0 ? 0 : v >= 255 ? 255 : UInt8(v + 0.5) }
@inline(__always) public func u8(_ v: Float) -> UInt8 { v <= 0 ? 0 : v >= 255 ? 255 : UInt8(v + 0.5) }
/// a*b/255, correctly rounded.
@inline(__always) public func mul255(_ a: UInt8, _ b: UInt8) -> UInt8 {
    let t = Int(a) * Int(b) + 128
    return UInt8((t + (t >> 8)) >> 8)
}
@inline(__always) func unmul(_ c: UInt8, _ a: Int) -> Int { min(255, (Int(c) * 255 + a / 2) / a) }

extension Comparable {
    @inline(__always) public func clamped(_ lo: Self, _ hi: Self) -> Self { self < lo ? lo : self > hi ? hi : self }
}

/// Runs `body` over horizontal bands of `0..<rows` on all cores.
public func parallelRows(_ rows: Int, minBand: Int = 32, _ body: (Range<Int>) -> Void) {
    let cores = max(1, ProcessInfo.processInfo.activeProcessorCount)
    let bands = min(cores * 2, max(1, rows / minBand))
    if bands <= 1 { if rows > 0 { body(0..<rows) }; return }
    withoutActuallyEscaping(body) { body in
        DispatchQueue.concurrentPerform(iterations: bands) { i in
            body((rows * i / bands)..<(rows * (i + 1) / bands))
        }
    }
}

// MARK: - colour

public struct RGB: Equatable, Hashable, Sendable {
    public var r, g, b: UInt8
    public init(_ r: UInt8, _ g: UInt8, _ b: UInt8) { self.r = r; self.g = g; self.b = b }
    /// "#rrggbb" or "#rgb"; anything unreadable is black.
    public init(hex: String) {
        var s = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
        if s.count == 3 { s = s.map { "\($0)\($0)" }.joined() }
        let n = UInt32(s.prefix(6), radix: 16) ?? 0
        self.init(UInt8(n >> 16 & 255), UInt8(n >> 8 & 255), UInt8(n & 255))
    }
    public var hex: String { String(format: "#%02x%02x%02x", Int(r), Int(g), Int(b)) }
    public static let black = RGB(0, 0, 0), white = RGB(255, 255, 255)
    public var luminance: Double { 0.299 * Double(r) + 0.587 * Double(g) + 0.114 * Double(b) }
}
