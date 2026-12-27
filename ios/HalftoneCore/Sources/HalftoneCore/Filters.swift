import Foundation

public enum FilterType: String, CaseIterable, Sendable, Identifiable {
    case gaussianBlur, boxBlur, motionBlur, unsharp, noise, pixelate, twirl, pinch, spherize, wave, ripple
    public var id: String { rawValue }

    public var label: String {
        switch self {
        case .gaussianBlur: "Gaussian Blur"
        case .boxBlur: "Box Blur"
        case .motionBlur: "Motion Blur"
        case .unsharp: "Unsharp Mask"
        case .noise: "Add Noise"
        case .pixelate: "Mosaic"
        case .twirl: "Twirl"
        case .pinch: "Pinch"
        case .spherize: "Spherize"
        case .wave: "Wave"
        case .ripple: "Ripple"
        }
    }
    public var group: String {
        switch self {
        case .gaussianBlur, .boxBlur, .motionBlur: "Blur"
        case .unsharp: "Sharpen"
        case .noise: "Noise"
        case .pixelate: "Pixelate"
        default: "Distort"
        }
    }
    public var params: [ParamDef] {
        switch self {
        case .gaussianBlur: [.init("radius", "Radius", 0.1, 250, 4, step: 0.1)]
        case .boxBlur: [.init("radius", "Radius", 1, 250, 5)]
        case .motionBlur: [.init("angle", "Angle", -180, 180, 0), .init("distance", "Distance", 1, 500, 20)]
        case .unsharp: [.init("amount", "Amount %", 1, 500, 100), .init("radius", "Radius", 0.1, 100, 1.5, step: 0.1), .init("threshold", "Threshold", 0, 255, 0)]
        case .noise: [.init("amount", "Amount %", 0, 400, 12, step: 0.5), .init("gaussian", "Gaussian", 0, 1, 1), .init("mono", "Monochromatic", 0, 1, 0)]
        case .pixelate: [.init("size", "Cell size", 2, 200, 10)]
        case .twirl: [.init("angle", "Angle", -999, 999, 50)]
        case .pinch: [.init("amount", "Amount %", -100, 100, 50)]
        case .spherize: [.init("amount", "Amount %", -100, 100, 60)]
        case .wave: [.init("amplitude", "Amplitude", 1, 200, 10), .init("wavelength", "Wavelength", 2, 999, 80), .init("vertical", "Vertical too", 0, 1, 1)]
        case .ripple: [.init("amplitude", "Amplitude", 1, 100, 6), .init("wavelength", "Wavelength", 2, 200, 18)]
        }
    }
    public var defaults: [String: Double] { Dictionary(uniqueKeysWithValues: params.map { ($0.key, $0.def) }) }
}

// MARK: - blur

/// Box radii whose three passes approximate a gaussian of this sigma.
func gaussRadii(_ sigma: Double) -> [Int] {
    let n = 3.0
    var wl = Int((12 * sigma * sigma / n + 1).squareRoot())
    if wl % 2 == 0 { wl -= 1 }
    let l = Double(wl), m = Int(((12 * sigma * sigma - n * l * l - 4 * n * l - 3 * n) / (-4 * l - 4)).rounded())
    return (0..<3).map { (($0 < m ? wl : wl + 2) - 1) / 2 }
}

/// Running-sum box blur of one line of `n` samples with `ch` interleaved channels; edges repeat.
@inline(__always) private func boxLine(_ s: UnsafeMutablePointer<Float>, _ d: UnsafeMutablePointer<Float>, _ n: Int, _ ch: Int, _ r: Int) {
    let k = 1 / Float(2 * r + 1)
    for c in 0..<ch {
        var v: Double = 0
        for i in -r...r { v += Double(s[min(n - 1, max(0, i)) * ch + c]) }
        for x in 0..<n {
            d[x * ch + c] = Float(v) * k
            v += Double(s[min(n - 1, x + r + 1) * ch + c]) - Double(s[max(0, x - r) * ch + c])
        }
    }
}

/// Blurs interleaved 8-bit samples in place. Rows go through a 16-bit buffer so slow gradients don't band.
private func blur8(_ px: UnsafeMutablePointer<UInt8>, _ w: Int, _ h: Int, _ ch: Int, _ radii: [Int]) {
    let radii = radii.filter { $0 > 0 }
    if radii.isEmpty { return }
    let mid = UnsafeMutablePointer<UInt16>.allocate(capacity: w * h * ch)
    defer { mid.deallocate() }
    parallelRows(h, minBand: 8) { rows in
        var a = UnsafeMutablePointer<Float>.allocate(capacity: w * ch), b = UnsafeMutablePointer<Float>.allocate(capacity: w * ch)
        defer { a.deallocate(); b.deallocate() }
        for y in rows {
            let s = px + y * w * ch, o = mid + y * w * ch
            for i in 0..<(w * ch) { a[i] = Float(s[i]) }
            for r in radii { boxLine(a, b, w, ch, r); swap(&a, &b) }
            for i in 0..<(w * ch) { o[i] = UInt16(max(0, min(65535, a[i] * 256 + 0.5))) }
        }
    }
    // columns, a strip at a time so memory is read in order
    let strip = max(1, 32 / ch)
    parallelRows((w + strip - 1) / strip, minBand: 2) { strips in
        let cap = h * strip * ch
        var a = UnsafeMutablePointer<Float>.allocate(capacity: cap), b = UnsafeMutablePointer<Float>.allocate(capacity: cap)
        defer { a.deallocate(); b.deallocate() }
        for s in strips {
            let x0 = s * strip, n = min(strip, w - x0) * ch
            for y in 0..<h { let m = mid + (y * w + x0) * ch; for i in 0..<n { a[y * n + i] = Float(m[i]) / 256 } }
            for r in radii { boxLine(a, b, h, n, r); swap(&a, &b) }
            for y in 0..<h { let o = px + (y * w + x0) * ch; for i in 0..<n { o[i] = u8(a[y * n + i]) } }
        }
    }
}

/// Gaussian blur; `sigma` in pixels. Premultiplied pixels blur without dark fringes.
public func gaussianBlur(_ b: Bitmap, sigma: Double) { if sigma >= 0.3 { blur8(b.px, b.w, b.h, 4, gaussRadii(sigma)) } }
public func gaussianBlur(_ m: Mask, sigma: Double) { if sigma >= 0.3 { blur8(m.px, m.w, m.h, 1, gaussRadii(sigma)) } }

// MARK: - sampling

/// Bilinear sample of premultiplied pixels with the edge repeated.
@inline(__always) func sampleClamped(_ s: Bitmap, _ x0: Double, _ y0: Double, _ o: UnsafeMutablePointer<UInt8>) {
    let x = min(Double(s.w - 1), max(0, x0)), y = min(Double(s.h - 1), max(0, y0))
    let ix = min(max(0, s.w - 2), Int(x)), iy = min(max(0, s.h - 2), Int(y))
    let fx = Float(x - Double(ix)), fy = Float(y - Double(iy))
    let dx = s.w > 1 ? 4 : 0, dy = s.h > 1 ? s.w * 4 : 0, p = s.at(ix, iy)
    for c in 0..<4 {
        let a = Float(p[c]) + (Float(p[c + dx]) - Float(p[c])) * fx
        let b = Float(p[c + dy]) + (Float(p[c + dy + dx]) - Float(p[c + dy])) * fx
        o[c] = u8(a + (b - a) * fy)
    }
}

private func displaced(_ s: Bitmap, _ f: (Double, Double) -> (Double, Double)) -> Bitmap {
    let out = Bitmap(s.w, s.h)
    parallelRows(s.h) { rows in
        for y in rows { for x in 0..<s.w { let p = f(Double(x), Double(y)); sampleClamped(s, p.0, p.1, out.at(x, y)) } }
    }
    return out
}

private struct Rand { // xorshift: fast, and one per band so threads don't share state
    var s: UInt64
    mutating func next() -> Double { s ^= s << 13; s ^= s >> 7; s ^= s << 17; return Double(s >> 11) / 9007199254740992 }
}

/// Runs a filter and returns the result; the input is not changed.
public func filtered(_ src: Bitmap, _ type: FilterType, _ P: [String: Double], seed: UInt64 = .random(in: 1...UInt64.max)) -> Bitmap {
    let P = type.defaults.merging(P) { $1 }, w = src.w, h = src.h
    let cx = Double(w) / 2, cy = Double(h) / 2, R = Double(min(w, h)) / 2
    switch type {
    case .gaussianBlur: let o = src.copy(); gaussianBlur(o, sigma: P["radius"]!); return o
    case .boxBlur: let o = src.copy(); blur8(o.px, w, h, 4, [Int(P["radius"]!.rounded())]); return o
    case .motionBlur:
        let a = P["angle"]! * .pi / 180, n = max(1, Int(P["distance"]!.rounded())), out = Bitmap(w, h)
        let ux = cos(a), uy = -sin(a)
        let steps: [(Int, Int)] = (0...n).map { k in
            let t = Double(k) - Double(n) / 2
            return (Int((ux * t).rounded()), Int((uy * t).rounded()))
        }
        parallelRows(h, minBand: 4) { rows in
            for y in rows { for x in 0..<w {
                var r = 0, g = 0, b = 0, al = 0
                for s in steps {
                    let p = src.at(min(w - 1, max(0, x + s.0)), min(h - 1, max(0, y + s.1)))
                    r += Int(p[0]); g += Int(p[1]); b += Int(p[2]); al += Int(p[3])
                }
                let o = out.at(x, y), c = n + 1
                o[0] = UInt8((r + c / 2) / c); o[1] = UInt8((g + c / 2) / c); o[2] = UInt8((b + c / 2) / c); o[3] = UInt8((al + c / 2) / c)
            } }
        }
        return out
    case .unsharp:
        let amt = Float(P["amount"]! / 100), th = Float(P["threshold"]!), out = src.copy()
        gaussianBlur(out, sigma: P["radius"]!)
        parallelRows(h) { rows in
            for i in (rows.lowerBound * w)..<(rows.upperBound * w) {
                let s = src.px + i * 4, o = out.px + i * 4, a = Float(s[3])
                for c in 0..<3 { let v = Float(s[c]), d = v - Float(o[c]); o[c] = abs(d) >= th ? u8(min(a, v + d * amt)) : s[c] }
                o[3] = s[3]
            }
        }
        return out
    case .noise:
        let amt = P["amount"]! / 100 * 128, gauss = P["gaussian"]! >= 0.5, mono = P["mono"]! >= 0.5, out = src.copy()
        parallelRows(h) { rows in
            var r = Rand(s: (seed &+ UInt64(rows.lowerBound) &* 0x9E3779B97F4A7C15) | 1)
            for _ in 0..<8 { _ = r.next() }
            func rnd() -> Double { (gauss ? (r.next() + r.next() + r.next() - 1.5) * 1.15 : r.next() * 2 - 1) * amt }
            for i in (rows.lowerBound * w)..<(rows.upperBound * w) {
                let o = out.px + i * 4
                if o[3] == 0 { continue }
                let a = Double(o[3]), k = a / 255, m = mono ? rnd() : 0
                for c in 0..<3 { o[c] = u8(min(a, Double(o[c]) + (mono ? m : rnd()) * k)) }
            }
        }
        return out
    case .pixelate:
        let s = max(2, Int(P["size"]!.rounded())), out = Bitmap(w, h)
        parallelRows((h + s - 1) / s, minBand: 1) { cells in
            for cyi in cells { for bx in stride(from: 0, to: w, by: s) {
                let by = cyi * s, ex = min(w, bx + s), ey = min(h, by + s), n = (ex - bx) * (ey - by)
                var t = (0, 0, 0, 0)
                for y in by..<ey { for x in bx..<ex { let p = src.at(x, y); t.0 += Int(p[0]); t.1 += Int(p[1]); t.2 += Int(p[2]); t.3 += Int(p[3]) } }
                func mean(_ s: Int) -> UInt8 { UInt8((s + n / 2) / n) }
                let v = (mean(t.0), mean(t.1), mean(t.2), mean(t.3))
                for y in by..<ey { for x in bx..<ex { let p = out.at(x, y); p[0] = v.0; p[1] = v.1; p[2] = v.2; p[3] = v.3 } }
            } }
        }
        return out
    case .twirl:
        let ang = P["angle"]! * .pi / 180
        return displaced(src) { x, y in
            let dx = x - cx, dy = y - cy, r = hypot(dx, dy)
            if r >= R { return (x, y) }
            let q = 1 - r / R, t = ang * q * q, c = cos(t), s = sin(t)
            return (cx + dx * c - dy * s, cy + dx * s + dy * c)
        }
    case .pinch, .spherize:
        let amt = P["amount"]! / 100, pinch = type == .pinch
        return displaced(src) { x, y in
            let dx = x - cx, dy = y - cy, r = hypot(dx, dy) / R
            if r >= 1 || r == 0 { return (x, y) }
            let m = pinch ? 1 + amt * 0.6 * sin(.pi * r) : 1 + amt * ((2 / .pi) * asin(r) / r - 1)
            return (cx + dx * m, cy + dy * m)
        }
    case .wave:
        let A = P["amplitude"]!, L = P["wavelength"]!, v = P["vertical"]! >= 0.5
        return displaced(src) { x, y in (x + A * sin(2 * .pi * y / L), v ? y + A * sin(2 * .pi * x / L) : y) }
    case .ripple:
        let A = P["amplitude"]!, L = P["wavelength"]!
        return displaced(src) { x, y in
            let dx = x - cx, dy = y - cy, r = max(1e-9, hypot(dx, dy)), o = A * sin(2 * .pi * r / L)
            return (x + dx / r * o, y + dy / r * o)
        }
    }
}

/// A brush-driven displacement field, kept at reduced size so it stays quick on large photos.
public final class LiquifyField {
    public enum Tool: String, CaseIterable, Sendable { case push, twirl, pucker, bloat, restore }
    public let w, h: Int
    /// Field pixels per image pixel.
    public let scale: Double
    private var fx, fy: [Float]

    public init(imageW: Int, imageH: Int, maxSide: Int = 720) {
        scale = min(1, Double(maxSide) / Double(max(imageW, imageH)))
        w = max(2, Int((Double(imageW) * scale).rounded())); h = max(2, Int((Double(imageH) * scale).rounded()))
        fx = .init(repeating: 0, count: w * h); fy = fx
    }
    /// A copy that can be applied in the background while this one keeps changing.
    public func copy() -> LiquifyField { let f = LiquifyField(imageW: w, imageH: h); f.fx = fx; f.fy = fy; return f }
    public var isIdentity: Bool { !fx.contains { $0 != 0 } && !fy.contains { $0 != 0 } }

    private func sample(_ f: [Float], _ x0: Double, _ y0: Double) -> Double {
        let x = x0.clamped(0, Double(w) - 1.001), y = y0.clamped(0, Double(h) - 1.001)
        let ix = Int(x), iy = Int(y), ax = x - Double(ix), ay = y - Double(iy), i = iy * w + ix
        return (Double(f[i]) * (1 - ax) + Double(f[i + 1]) * ax) * (1 - ay) + (Double(f[i + w]) * (1 - ax) + Double(f[i + w + 1]) * ax) * ay
    }

    /// One dab at image position (x, y); (dx, dy) is the finger's movement, used by push.
    public func stamp(_ tool: Tool, x: Double, y: Double, dx: Double, dy: Double, size: Double, strength: Double) {
        let cx = x * scale, cy = y * scale, dx = dx * scale, dy = dy * scale, r = max(1, size * scale / 2)
        let x0 = max(0, Int(cx - r)), x1 = min(w - 1, Int((cx + r).rounded(.up))), y0 = max(0, Int(cy - r)), y1 = min(h - 1, Int((cy + r).rounded(.up)))
        if x1 < x0 || y1 < y0 { return }
        let ox = fx, oy = fy
        for yy in y0...y1 { for xx in x0...x1 {
            let px = Double(xx) - cx, py = Double(yy) - cy, dd = hypot(px, py) / r
            if dd >= 1 { continue }
            let q = 1 - dd * dd, k = q * q * strength, i = yy * w + xx
            switch tool {
            case .push:
                let sx = Double(xx) - dx * k, sy = Double(yy) - dy * k
                fx[i] = Float(sample(ox, sx, sy) - dx * k); fy[i] = Float(sample(oy, sx, sy) - dy * k)
            case .bloat, .pucker:
                let s = tool == .bloat ? -0.08 : 0.08
                fx[i] += Float(s * px * k); fy[i] += Float(s * py * k)
            case .twirl:
                let a = 0.06 * k, qx = px + Double(fx[i]), qy = py + Double(fy[i])
                fx[i] = Float(qx * cos(a) - qy * sin(a) - px); fy[i] = Float(qx * sin(a) + qy * cos(a) - py)
            case .restore: fx[i] *= Float(1 - k * 0.3); fy[i] *= Float(1 - k * 0.3)
            }
        } }
    }
    public func apply(to src: Bitmap) -> Bitmap {
        let s = scale
        return displaced(src) { x, y in (x + sample(fx, x * s, y * s) / s, y + sample(fy, x * s, y * s) / s) }
    }
}
