import Foundation

public struct Pt: Equatable, Sendable {
    public var x, y: Double
    public init(_ x: Double, _ y: Double) { self.x = x; self.y = y }
    public func distance(_ o: Pt) -> Double { hypot(x - o.x, y - o.y) }
    public static func + (a: Pt, b: Pt) -> Pt { Pt(a.x + b.x, a.y + b.y) }
    public static func - (a: Pt, b: Pt) -> Pt { Pt(a.x - b.x, a.y - b.y) }
}

/// x' = a x + c y + tx, y' = b x + d y + ty.
public struct Affine: Equatable, Sendable {
    public var a = 1.0, b = 0.0, c = 0.0, d = 1.0, tx = 0.0, ty = 0.0
    public init() {}
    public init(_ a: Double, _ b: Double, _ c: Double, _ d: Double, _ tx: Double, _ ty: Double) { self.a = a; self.b = b; self.c = c; self.d = d; self.tx = tx; self.ty = ty }
    public static func translate(_ x: Double, _ y: Double) -> Affine { .init(1, 0, 0, 1, x, y) }
    public static func scale(_ x: Double, _ y: Double) -> Affine { .init(x, 0, 0, y, 0, 0) }
    /// Degrees, clockwise on screen. Multiples of 90 are exact.
    public static func rotate(_ deg: Double) -> Affine {
        let q = deg / 90
        if q == q.rounded() {
            let i = ((Int(q) % 4) + 4) % 4, c = [1.0, 0, -1, 0][i], s = [0.0, 1, 0, -1][i]
            return .init(c, s, -s, c, 0, 0)
        }
        let r = deg * .pi / 180
        return .init(cos(r), sin(r), -sin(r), cos(r), 0, 0)
    }
    /// `m` first, then self.
    public func after(_ m: Affine) -> Affine {
        .init(a * m.a + c * m.b, b * m.a + d * m.b, a * m.c + c * m.d, b * m.c + d * m.d, a * m.tx + c * m.ty + tx, b * m.tx + d * m.ty + ty)
    }
    public func apply(_ p: Pt) -> Pt { Pt(a * p.x + c * p.y + tx, b * p.x + d * p.y + ty) }
    public var det: Double { a * d - b * c }
    public var inverse: Affine? {
        let k = det
        if abs(k) < 1e-12 { return nil }
        return .init(d / k, -b / k, -c / k, a / k, (c * ty - d * tx) / k, (b * tx - a * ty) / k)
    }
    /// Bounding rect of a transformed rect.
    public func bounds(_ x: Double, _ y: Double, _ w: Double, _ h: Double) -> IntRect { boundsOf([Pt(x, y), Pt(x + w, y), Pt(x, y + h), Pt(x + w, y + h)].map(apply)) }
}

func boundsOf(_ p: [Pt]) -> IntRect {
    // a hair of slack so 100.0000001 doesn't become 101
    let e = 1e-6, xs = p.map(\.x), ys = p.map(\.y)
    let x0 = Int((xs.min()! + e).rounded(.down)), y0 = Int((ys.min()! + e).rounded(.down))
    return IntRect(x: x0, y: y0, w: max(1, Int((xs.max()! - e).rounded(.up)) - x0), h: max(1, Int((ys.max()! - e).rounded(.up)) - y0))
}

/// Bilinear sample at a position in pixel-centre coordinates; outside the bitmap is transparent.
@inline(__always) private func sampleEdge(_ s: Bitmap, _ x: Double, _ y: Double, _ o: UnsafeMutablePointer<UInt8>) {
    let fx0 = x.rounded(.down), fy0 = y.rounded(.down)
    if fx0 < -1 || fy0 < -1 || fx0 >= Double(s.w) || fy0 >= Double(s.h) { return }
    let ix = Int(fx0), iy = Int(fy0), fx = Float(x - fx0), fy = Float(y - fy0)
    if fx < 1e-4, fy < 1e-4 {
        if ix >= 0, iy >= 0 { memcpy(o, s.at(ix, iy), 4) }
        return
    }
    var v = SIMD4<Float>.zero
    @inline(__always) func add(_ x: Int, _ y: Int, _ k: Float) {
        if x < 0 || y < 0 || x >= s.w || y >= s.h || k == 0 { return }
        let p = s.at(x, y)
        v += SIMD4(Float(p[0]), Float(p[1]), Float(p[2]), Float(p[3])) * k
    }
    add(ix, iy, (1 - fx) * (1 - fy)); add(ix + 1, iy, fx * (1 - fy)); add(ix, iy + 1, (1 - fx) * fy); add(ix + 1, iy + 1, fx * fy)
    o[0] = u8(v.x); o[1] = u8(v.y); o[2] = u8(v.z); o[3] = u8(v.w)
}

/// Halves a bitmap with a 2x2 average.
func halved(_ s: Bitmap) -> Bitmap {
    let o = Bitmap((s.w + 1) / 2, (s.h + 1) / 2)
    parallelRows(o.h) { rows in
        for y in rows { for x in 0..<o.w {
            let x0 = x * 2, y0 = y * 2, x1 = min(s.w - 1, x0 + 1), y1 = min(s.h - 1, y0 + 1)
            let a = s.at(x0, y0), b = s.at(x1, y0), c = s.at(x0, y1), d = s.at(x1, y1), p = o.at(x, y)
            for i in 0..<4 {
                let top = Int(a[i]) + Int(b[i]), bottom = Int(c[i]) + Int(d[i])
                p[i] = UInt8((top + bottom + 2) / 4)
            }
        } }
    }
    return o
}

/// Resizes to exactly w x h, averaging when shrinking.
public func resized(_ src: Bitmap, _ w: Int, _ h: Int, smooth: Bool = true) -> Bitmap {
    let w = max(1, w), h = max(1, h)
    var s = src
    if smooth { while s.w >= w * 2, s.h >= h * 2 { s = halved(s) } }
    if s.w == w, s.h == h { return s === src ? src.copy() : s }
    let o = Bitmap(w, h), kx = Double(s.w) / Double(w), ky = Double(s.h) / Double(h)
    parallelRows(h) { rows in
        for y in rows { for x in 0..<w {
            let sx = (Double(x) + 0.5) * kx, sy = (Double(y) + 0.5) * ky
            if smooth { sampleClamped(s, sx - 0.5, sy - 0.5, o.at(x, y)) } else { memcpy(o.at(x, y), s.at(min(s.w - 1, Int(sx)), min(s.h - 1, Int(sy))), 4) }
        } }
    }
    return o
}

/// Draws `src`, whose corner is at (x, y), through `m`, and returns the pixels inside `clip`.
public func transformed(_ src: Bitmap, at x: Int, _ y: Int, by m: Affine, clip: IntRect, smooth: Bool = true) -> PlacedImage? {
    guard let r = m.bounds(Double(x), Double(y), Double(src.w), Double(src.h)).inset(-1).intersection(clip) else { return nil }
    if m.a == 1, m.b == 0, m.c == 0, m.d == 1, m.tx == m.tx.rounded(), m.ty == m.ty.rounded() {
        // a whole-pixel move only needs a copy
        let f = IntRect(x: x + Int(m.tx), y: y + Int(m.ty), w: src.w, h: src.h)
        guard let i = f.intersection(clip) else { return nil }
        return PlacedImage(bitmap: src.crop(i.offset(-f.x, -f.y)), x: i.x, y: i.y)
    }
    var s = src, toSrc = Affine.translate(Double(-x), Double(-y))
    var scale = abs(m.det).squareRoot()
    if smooth { while scale < 0.5, s.w > 1, s.h > 1 {
        let n = halved(s)
        toSrc = Affine.scale(0.5, 0.5).after(toSrc); s = n; scale *= 2
    } }
    guard let inv = m.inverse else { return nil }
    let t = toSrc.after(inv), o = Bitmap(r.w, r.h)
    parallelRows(r.h) { rows in
        for yy in rows { for xx in 0..<r.w {
            let p = t.apply(Pt(Double(xx + r.x) + 0.5, Double(yy + r.y) + 0.5))
            if smooth { sampleEdge(s, p.x - 0.5, p.y - 0.5, o.at(xx, yy)) } else {
                let ix = Int(p.x.rounded(.down)), iy = Int(p.y.rounded(.down))
                if ix >= 0, iy >= 0, ix < s.w, iy < s.h { memcpy(o.at(xx, yy), s.at(ix, iy), 4) }
            }
        } }
    }
    return PlacedImage(bitmap: o, x: r.x, y: r.y)
}
public struct PlacedImage { public let bitmap: Bitmap, x, y: Int }

/// Maps the unit square onto four corners (clockwise from the top left).
public struct Homography: Sendable {
    var m: [Double] // row major 3x3
    public init(_ q: [Pt]) {
        let sx = q[0].x - q[1].x + q[2].x - q[3].x, sy = q[0].y - q[1].y + q[2].y - q[3].y
        let dx1 = q[1].x - q[2].x, dx2 = q[3].x - q[2].x, dy1 = q[1].y - q[2].y, dy2 = q[3].y - q[2].y
        var den = dx1 * dy2 - dx2 * dy1
        if den == 0 { den = 1e-9 }
        let g = (sx * dy2 - dx2 * sy) / den, h = (dx1 * sy - sx * dy1) / den
        m = [q[1].x - q[0].x + g * q[1].x, q[3].x - q[0].x + h * q[3].x, q[0].x,
             q[1].y - q[0].y + g * q[1].y, q[3].y - q[0].y + h * q[3].y, q[0].y, g, h, 1]
    }
    public func apply(_ u: Double, _ v: Double) -> Pt {
        let w = m[6] * u + m[7] * v + m[8]
        return Pt((m[0] * u + m[1] * v + m[2]) / w, (m[3] * u + m[4] * v + m[5]) / w)
    }
    var inverse: Homography? {
        let a = m[0], b = m[1], c = m[2], d = m[3], e = m[4], f = m[5], g = m[6], h = m[7], i = m[8]
        let det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
        if abs(det) < 1e-12 { return nil }
        var r = self
        r.m = [e * i - f * h, c * h - b * i, b * f - c * e, f * g - d * i, a * i - c * g, c * d - a * f, d * h - e * g, b * g - a * h, a * e - b * d].map { $0 / det }
        return r
    }
}

/// Stretches `src` onto a quad with perspective.
public func perspective(_ src: Bitmap, _ quad: [Pt], clip: IntRect) -> PlacedImage? {
    guard let inv = Homography(quad).inverse, let r = boundsOf(quad).inset(-1).intersection(clip) else { return nil }
    let m = inv.m, w = Double(src.w), h = Double(src.h), o = Bitmap(r.w, r.h)
    parallelRows(r.h) { rows in
        for yy in rows { for xx in 0..<r.w {
            let x = Double(xx + r.x) + 0.5, y = Double(yy + r.y) + 0.5, k = m[6] * x + m[7] * y + m[8]
            let u = (m[0] * x + m[1] * y + m[2]) / k, v = (m[3] * x + m[4] * y + m[5]) / k
            if u > -0.5, v > -0.5, u < 1.5, v < 1.5 { sampleEdge(src, u * w - 0.5, v * h - 0.5, o.at(xx, yy)) }
        } }
    }
    return PlacedImage(bitmap: o, x: r.x, y: r.y)
}

/// Point of a 4x4 Bezier patch (row major control points).
public func bezierPatch(_ cp: [Pt], _ u: Double, _ v: Double) -> Pt {
    func b(_ t: Double) -> [Double] { let s = 1 - t; return [s * s * s, 3 * t * s * s, 3 * t * t * s, t * t * t] }
    let bu = b(u), bv = b(v)
    var p = Pt(0, 0)
    for j in 0..<4 { for i in 0..<4 { let k = bu[i] * bv[j]; p.x += cp[j * 4 + i].x * k; p.y += cp[j * 4 + i].y * k } }
    return p
}

/// Bends `src` over a 4x4 Bezier patch, as a mesh of triangles.
public func warped(_ src: Bitmap, _ cp: [Pt], clip: IntRect, mesh n: Int = 24) -> PlacedImage? {
    let g = (0...n).map { j in (0...n).map { i in bezierPatch(cp, Double(i) / Double(n), Double(j) / Double(n)) } }
    guard let r = boundsOf(g.flatMap { $0 }).inset(-1).intersection(clip) else { return nil }
    let o = Bitmap(r.w, r.h), cw = Double(src.w) / Double(n), ch = Double(src.h) / Double(n)
    func triangle(_ d: [Pt], _ s: [Pt]) {
        let e1 = d[1] - d[0], e2 = d[2] - d[0], det = e1.x * e2.y - e2.x * e1.y
        if abs(det) < 1e-9 { return }
        guard let b = boundsOf(d).intersection(r) else { return }
        let f1 = s[1] - s[0], f2 = s[2] - s[0], eps = -1e-7
        for y in b.y..<b.maxY { for x in b.x..<b.maxX {
            let px = Double(x) + 0.5 - d[0].x, py = Double(y) + 0.5 - d[0].y
            let u = (px * e2.y - e2.x * py) / det, v = (e1.x * py - px * e1.y) / det
            if u < eps || v < eps || u + v > 1 - eps { continue }
            sampleClamped(src, s[0].x + f1.x * u + f2.x * v - 0.5, s[0].y + f1.y * u + f2.y * v - 0.5, o.at(x - r.x, y - r.y))
        } }
    }
    for j in 0..<n { for i in 0..<n {
        let s = [(i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1)].map { Pt(Double($0.0) * cw, Double($0.1) * ch) }
        let d = [g[j][i], g[j][i + 1], g[j + 1][i + 1], g[j + 1][i]]
        triangle([d[0], d[1], d[2]], [s[0], s[1], s[2]]); triangle([d[0], d[2], d[3]], [s[0], s[2], s[3]])
    } }
    return PlacedImage(bitmap: o, x: r.x, y: r.y)
}
