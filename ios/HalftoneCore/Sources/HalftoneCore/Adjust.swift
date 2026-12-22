import Foundation

/// A slider in the UI for one named parameter.
public struct ParamDef: Sendable, Identifiable {
    public let key, label: String
    public let min, max, step, def: Double
    public var id: String { key }
    /// 0/1 parameters are shown as switches.
    public var isToggle: Bool { min == 0 && max == 1 && step == 1 }
    init(_ key: String, _ label: String, _ min: Double, _ max: Double, _ def: Double, step: Double = 1) {
        self.key = key; self.label = label; self.min = min; self.max = max; self.def = def; self.step = step
    }
}

/// Raw values are the names used in `.halftone` files.
public enum AdjustType: String, CaseIterable, Sendable {
    case brightnessContrast, levels, curves, exposure, hueSaturation, colorBalance, vibrance, blackWhite, invert, threshold, posterize

    public var label: String {
        switch self {
        case .brightnessContrast: "Brightness/Contrast"
        case .levels: "Levels"
        case .curves: "Curves"
        case .exposure: "Exposure"
        case .hueSaturation: "Hue/Saturation"
        case .colorBalance: "Color Balance"
        case .vibrance: "Vibrance"
        case .blackWhite: "Black & White"
        case .invert: "Invert"
        case .threshold: "Threshold"
        case .posterize: "Posterize"
        }
    }
    public var params: [ParamDef] {
        switch self {
        case .brightnessContrast: [.init("brightness", "Brightness", -150, 150, 0), .init("contrast", "Contrast", -100, 100, 0)]
        case .levels: [.init("inBlack", "Input black", 0, 253, 0), .init("gamma", "Midtones", 0.1, 9.99, 1, step: 0.01), .init("inWhite", "Input white", 2, 255, 255),
                       .init("outBlack", "Output black", 0, 255, 0), .init("outWhite", "Output white", 0, 255, 255)]
        case .exposure: [.init("exposure", "Exposure", -5, 5, 0, step: 0.01), .init("offset", "Offset", -0.5, 0.5, 0, step: 0.001), .init("gamma", "Gamma", 0.1, 9.99, 1, step: 0.01)]
        case .hueSaturation: [.init("hue", "Hue", -180, 180, 0), .init("saturation", "Saturation", -100, 100, 0), .init("lightness", "Lightness", -100, 100, 0), .init("colorize", "Colorize", 0, 1, 0)]
        case .colorBalance: [.init("sCR", "Shadows: cyan – red", -100, 100, 0), .init("sMG", "Shadows: magenta – green", -100, 100, 0), .init("sYB", "Shadows: yellow – blue", -100, 100, 0),
                             .init("mCR", "Midtones: cyan – red", -100, 100, 0), .init("mMG", "Midtones: magenta – green", -100, 100, 0), .init("mYB", "Midtones: yellow – blue", -100, 100, 0),
                             .init("hCR", "Highlights: cyan – red", -100, 100, 0), .init("hMG", "Highlights: magenta – green", -100, 100, 0), .init("hYB", "Highlights: yellow – blue", -100, 100, 0)]
        case .vibrance: [.init("vibrance", "Vibrance", -100, 100, 0), .init("saturation", "Saturation", -100, 100, 0)]
        case .blackWhite: [.init("reds", "Reds", -200, 300, 40), .init("yellows", "Yellows", -200, 300, 60), .init("greens", "Greens", -200, 300, 40),
                           .init("cyans", "Cyans", -200, 300, 60), .init("blues", "Blues", -200, 300, 20), .init("magentas", "Magentas", -200, 300, 80)]
        case .threshold: [.init("level", "Level", 1, 255, 128)]
        case .posterize: [.init("levels", "Levels", 2, 255, 4)]
        case .curves, .invert: []
        }
    }
}

public struct CurvePoint: Equatable, Sendable {
    public var x, y: Double
    public init(_ x: Double, _ y: Double) { self.x = x; self.y = y }
}

/// An adjustment and its settings, for adjustment layers and for changing pixels directly.
public struct Adjustment: Equatable, Sendable {
    public static let channels = ["rgb", "r", "g", "b"]
    public var type: AdjustType
    public var values: [String: Double]
    /// Curves only: control points per channel ("rgb", "r", "g", "b").
    public var curves: [String: [CurvePoint]]

    public init(_ type: AdjustType, _ values: [String: Double] = [:]) {
        self.type = type
        self.values = Dictionary(uniqueKeysWithValues: type.params.map { ($0.key, $0.def) }).merging(values) { $1 }
        curves = type == .curves ? Dictionary(uniqueKeysWithValues: Self.channels.map { ($0, Self.identity) }) : [:]
    }
    public static let identity = [CurvePoint(0, 0), CurvePoint(255, 255)]
    public subscript(k: String) -> Double {
        get { values[k] ?? type.params.first { $0.key == k }?.def ?? 0 }
        set { values[k] = newValue }
    }
}

typealias Lut = [UInt8]
private func lut(_ f: (Double) -> Double) -> Lut {
    // round half up then clamp, like the web version
    (0..<256).map { let v = (f(Double($0)) + 0.5).rounded(.down); return v.isNaN || v <= 0 ? 0 : v >= 255 ? 255 : UInt8(v) }
}

/// Monotone cubic interpolation through the control points, as a 256-entry table.
public func curveLut(_ pts: [CurvePoint]) -> [UInt8] {
    let p = pts.sorted { $0.x < $1.x }, n = p.count
    if n < 2 { return lut { $0 } }
    var dx = [Double](), m = [Double](), t = [Double](repeating: 0, count: n)
    for i in 0..<(n - 1) {
        let d = p[i + 1].x - p[i].x
        dx.append(d == 0 ? 1e-6 : d); m.append((p[i + 1].y - p[i].y) / dx[i])
    }
    t[0] = m[0]; t[n - 1] = m[n - 2]
    if n > 2 { for i in 1..<(n - 1) { t[i] = m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2 } }
    for i in 0..<(n - 1) {
        if m[i] == 0 { t[i] = 0; t[i + 1] = 0; continue }
        let a = t[i] / m[i], b = t[i + 1] / m[i], s = a * a + b * b
        if s > 9 { let k = 3 / s.squareRoot(); t[i] = k * a * m[i]; t[i + 1] = k * b * m[i] }
    }
    return lut { x in
        if x <= p[0].x { return p[0].y }
        if x >= p[n - 1].x { return p[n - 1].y }
        var i = 0
        while x > p[i + 1].x { i += 1 }
        let h = dx[i], u = (x - p[i].x) / h, u2 = u * u, u3 = u2 * u
        return (2 * u3 - 3 * u2 + 1) * p[i].y + (u3 - 2 * u2 + u) * h * t[i] + (-2 * u3 + 3 * u2) * p[i + 1].y + (u3 - u2) * h * t[i + 1]
    }
}

@inline(__always) private func hue2rgb(_ p: Double, _ q: Double, _ t0: Double) -> Double {
    var t = t0
    if t < 0 { t += 1 }
    if t > 1 { t -= 1 }
    if t < 1 / 6.0 { return p + (q - p) * 6 * t }
    if t < 0.5 { return q }
    if t < 2 / 3.0 { return p + (q - p) * (2 / 3.0 - t) * 6 }
    return p
}
@inline(__always) func rgb2hsl(_ r8: UInt8, _ g8: UInt8, _ b8: UInt8) -> (Double, Double, Double) {
    let r = Double(r8) / 255, g = Double(g8) / 255, b = Double(b8) / 255
    let mx = max(r, g, b), mn = min(r, g, b), l = (mx + mn) / 2
    if mx == mn { return (0, 0, l) }
    let d = mx - mn, s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn)
    let h = mx == r ? (g - b) / d + (g < b ? 6 : 0) : mx == g ? (b - r) / d + 2 : (r - g) / d + 4
    return (h / 6, s, l)
}
@inline(__always) func hsl2rgb(_ h: Double, _ s: Double, _ l: Double) -> (Double, Double, Double) {
    if s == 0 { return (l * 255, l * 255, l * 255) }
    let q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q
    return (hue2rgb(p, q, h + 1 / 3.0) * 255, hue2rgb(p, q, h) * 255, hue2rgb(p, q, h - 1 / 3.0) * 255)
}

/// An adjustment with its tables prepared. Changes `count` straight RGBA pixels in place; alpha is kept.
/// Every pixel is independent, so it can run on any slice of an image and from several threads.
struct AdjustKernel: @unchecked Sendable {
    let run: (UnsafeMutablePointer<UInt8>, Int) -> Void

    init(_ a: Adjustment) {
        func table(_ r: Lut, _ g: Lut? = nil, _ b: Lut? = nil) -> (UnsafeMutablePointer<UInt8>, Int) -> Void {
            let g = g ?? r, b = b ?? r
            return { d, n in
                r.withUnsafeBufferPointer { r in g.withUnsafeBufferPointer { g in b.withUnsafeBufferPointer { b in
                    var p = d
                    for _ in 0..<n { p[0] = r[Int(p[0])]; p[1] = g[Int(p[1])]; p[2] = b[Int(p[2])]; p += 4 }
                } } }
            }
        }
        switch a.type {
        case .brightnessContrast:
            let b = a["brightness"], c = a["contrast"] / 100, k = c > 0 ? 1 / (1 - c * 0.99) : 1 + c
            run = table(lut { ($0 + b - 127.5) * k + 127.5 })
        case .levels:
            let ib = a["inBlack"], iw = a["inWhite"], g = max(0.01, a["gamma"]), ob = a["outBlack"], ow = a["outWhite"]
            run = table(lut { v in ob + pow(((v - ib) / max(1, iw - ib)).clamped(0, 1), 1 / g) * (ow - ob) })
        case .curves:
            let t = Adjustment.channels.map { curveLut(a.curves[$0] ?? Adjustment.identity) }
            func via(_ c: Lut) -> Lut { c.map { t[0][Int($0)] } }
            run = table(via(t[1]), via(t[2]), via(t[3]))
        case .exposure:
            let k = pow(2, a["exposure"]), off = a["offset"], g = max(0.01, a["gamma"])
            run = table(lut { v in pow(pow(max(0, pow(v / 255, 2.2) * k + off), 1 / g), 1 / 2.2) * 255 })
        case .hueSaturation:
            let dh = a["hue"] / 360, ds = a["saturation"] / 100, dl = a["lightness"] / 100, colorize = a["colorize"] >= 0.5
            let hc = (a["hue"] + 180) / 360, sc = (0.25 + ds * 0.75).clamped(0, 1)
            run = { d, n in
                var p = d
                for _ in 0..<n {
                    var (h, s, l) = rgb2hsl(p[0], p[1], p[2])
                    if colorize { h = hc; s = sc } else {
                        h = (h + dh + 1).truncatingRemainder(dividingBy: 1)
                        s = ds > 0 ? (s > 0 ? s + (1 - s) * ds : s) : s * (1 + ds)
                    }
                    l = dl > 0 ? l + (1 - l) * dl : l * (1 + dl)
                    let c = hsl2rgb(h, s, l)
                    p[0] = u8(c.0); p[1] = u8(c.1); p[2] = u8(c.2); p += 4
                }
            }
        case .colorBalance:
            let t = ["CR", "MG", "YB"].map { ch in
                let s = a["s" + ch], m = a["m" + ch], h = a["h" + ch]
                return lut { v in
                    let x = v / 255
                    return v + (s * max(0, 1 - x / 0.33) + m * max(0, 1 - abs(x - 0.5) * 2) + h * max(0, (x - 0.67) / 0.33)) * 0.5
                }
            }
            run = { d, n in
                var p = d
                for _ in 0..<n {
                    let l0 = 0.299 * Double(p[0]) + 0.587 * Double(p[1]) + 0.114 * Double(p[2])
                    let r = Double(t[0][Int(p[0])]), g = Double(t[1][Int(p[1])]), b = Double(t[2][Int(p[2])])
                    let k = l0 - (0.299 * r + 0.587 * g + 0.114 * b) // keep luminosity
                    p[0] = u8(r + k); p[1] = u8(g + k); p[2] = u8(b + k); p += 4
                }
            }
        case .vibrance:
            let vib = a["vibrance"] / 100, sat = a["saturation"] / 100
            run = { d, n in
                var p = d
                for _ in 0..<n {
                    let r = Double(p[0]), g = Double(p[1]), b = Double(p[2]), avg = (r + g + b) / 3
                    let amt = 1 + sat + vib * (1 - (max(r, g, b) - min(r, g, b)) / 255) * 1.5
                    p[0] = u8(avg + (r - avg) * amt); p[1] = u8(avg + (g - avg) * amt); p[2] = u8(avg + (b - avg) * amt); p += 4
                }
            }
        case .blackWhite:
            let w = ["reds", "yellows", "greens", "cyans", "blues", "magentas"].map { a[$0] / 100 }
            run = { d, n in
                var p = d
                for _ in 0..<n {
                    let mn = Double(min(p[0], p[1], p[2])), chroma = Double(max(p[0], p[1], p[2])) - mn
                    let s = rgb2hsl(p[0], p[1], p[2]).0 * 6, i = Int(s) % 6, f = s - s.rounded(.down)
                    let v = u8(mn + chroma * (w[i] * (1 - f) + w[(i + 1) % 6] * f))
                    p[0] = v; p[1] = v; p[2] = v; p += 4
                }
            }
        case .invert: run = table(lut { 255 - $0 })
        case .threshold:
            let lv = a["level"]
            run = { d, n in
                var p = d
                for _ in 0..<n {
                    let v: UInt8 = 0.299 * Double(p[0]) + 0.587 * Double(p[1]) + 0.114 * Double(p[2]) >= lv ? 255 : 0
                    p[0] = v; p[1] = v; p[2] = v; p += 4
                }
            }
        case .posterize:
            let n = max(2, a["levels"].rounded())
            run = table(lut { v in ((v / 255 * (n - 1)).rounded() * 255 / (n - 1)).rounded() })
        }
    }
}

@inline(__always) func unpremultiply(_ s: UnsafePointer<UInt8>, _ d: UnsafeMutablePointer<UInt8>, _ n: Int) {
    var s = s, d = d
    for _ in 0..<n {
        let a = Int(s[3])
        if a == 255 { d[0] = s[0]; d[1] = s[1]; d[2] = s[2] } else if a == 0 { d[0] = 0; d[1] = 0; d[2] = 0 } else {
            d[0] = UInt8(unmul(s[0], a)); d[1] = UInt8(unmul(s[1], a)); d[2] = UInt8(unmul(s[2], a))
        }
        d[3] = UInt8(a); s += 4; d += 4
    }
}
@inline(__always) func premultiply(_ d: UnsafeMutablePointer<UInt8>, _ n: Int) {
    var d = d
    for _ in 0..<n {
        let a = d[3]
        if a != 255 { d[0] = mul255(d[0], a); d[1] = mul255(d[1], a); d[2] = mul255(d[2], a) }
        d += 4
    }
}

/// Returns an adjusted copy of an image.
public func adjusted(_ src: Bitmap, _ a: Adjustment) -> Bitmap {
    let k = AdjustKernel(a), out = Bitmap(src.w, src.h)
    parallelRows(src.h) { rows in
        for y in rows {
            let d = out.at(0, y)
            unpremultiply(src.at(0, y), d, src.w); k.run(d, src.w); premultiply(d, src.w)
        }
    }
    return out
}

/// 256-bin luminance histogram of visible pixels (sampled on large images).
public func histogram(_ b: Bitmap) -> [Int] {
    var h = [Int](repeating: 0, count: 256)
    let step = max(1, b.w * b.h / 400_000)
    for i in stride(from: 0, to: b.w * b.h, by: step) {
        let p = b.px + i * 4
        if p[3] == 0 { continue }
        let c = (unmul(p[0], Int(p[3])), unmul(p[1], Int(p[3])), unmul(p[2], Int(p[3])))
        h[min(255, Int(0.299 * Double(c.0) + 0.587 * Double(c.1) + 0.114 * Double(c.2) + 0.5))] += 1
    }
    return h
}
