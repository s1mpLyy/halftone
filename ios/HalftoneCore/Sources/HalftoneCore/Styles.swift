import Foundation

// MARK: - patterns and gradients

private func makePattern(_ id: String, _ name: String, _ n: Int, _ f: (Int, Int) -> (Double, Double, Double)) -> PatternData {
    var d = Data(capacity: n * n * 4)
    for y in 0..<n { for x in 0..<n { let c = f(x, y); d.append(contentsOf: [u8(c.0), u8(c.1), u8(c.2), 255]) } }
    return PatternData(id: id, name: name, w: n, h: n, data: d)
}
private func gray(_ v: Double) -> (Double, Double, Double) { (v, v, v) }

/// The same tiles, with the same ids, as the web editor.
public let builtinPatterns: [PatternData] = [
    makePattern("halftone-checker", "Checker", 16) { x, y in gray(((x >> 3) + (y >> 3)) & 1 == 1 ? 40 : 235) },
    makePattern("halftone-stripes", "Diagonal stripes", 16) { x, y in gray((x + y) & 15 < 6 ? 40 : 235) },
    makePattern("halftone-dots", "Dots", 12) { x, y in gray(235 - 195 * (3.5 - hypot(Double(x) - 5.5, Double(y) - 5.5)).clamped(0, 1)) },
    makePattern("halftone-grid", "Grid", 16) { x, y in gray(x == 0 || y == 0 ? 40 : 235) },
    makePattern("halftone-linen", "Linen", 32) { x, y in
        let seed: Int = x * 374_761_393 + y * 668_265_263
        var h = Int32(truncatingIfNeeded: seed)
        let shifted = Int32(bitPattern: UInt32(bitPattern: h) >> 13)
        h = (h ^ shifted) &* 1_274_126_177
        h ^= h >> 16
        let thread: Int = (x & 1) * 12 + (y & 1) * 8
        let v = Double(200 + Int(h & 255) % 40 - thread)
        return (v, v - 6, v - 16)
    },
]

/// 256 premultiplied RGBA entries for a list of stops; the ends extend flat.
public func gradientLut(_ stops: [GradientStop], reverse: Bool = false) -> [UInt8] {
    let s = stops.sorted { $0.pos < $1.pos }
    var out = [UInt8](repeating: 0, count: 1024)
    if s.isEmpty { return out }
    let cols = s.map { RGB(hex: $0.color) }
    for i in 0..<256 {
        let t = reverse ? 1 - Double(i) / 255 : Double(i) / 255
        var k = 0
        while k < s.count - 1, s[k + 1].pos < t { k += 1 }
        let n = min(k + 1, s.count - 1), span = s[n].pos - s[k].pos
        let f = t <= s[0].pos ? 0 : span > 0 ? ((t - s[k].pos) / span).clamped(0, 1) : 1
        func mix(_ a: Double, _ b: Double) -> Double { a + (b - a) * f }
        let a = u8(mix(s[k].opacity, s[n].opacity) * 255)
        out[i * 4] = mul255(u8(mix(Double(cols[k].r), Double(cols[n].r))), a)
        out[i * 4 + 1] = mul255(u8(mix(Double(cols[k].g), Double(cols[n].g))), a)
        out[i * 4 + 2] = mul255(u8(mix(Double(cols[k].b), Double(cols[n].b))), a)
        out[i * 4 + 3] = a
    }
    return out
}

/// Fills a bitmap through a gradient table; `t` maps a pixel centre to a position along the gradient.
func fillGradient(_ b: Bitmap, _ lut: [UInt8], _ t: (Double, Double) -> Double) {
    parallelRows(b.h) { rows in
        lut.withUnsafeBufferPointer { l in
            for y in rows { for x in 0..<b.w {
                let k = Int((t(Double(x) + 0.5, Double(y) + 0.5).clamped(0, 1) * 255).rounded()) * 4, o = b.at(x, y)
                o[0] = l[k]; o[1] = l[k + 1]; o[2] = l[k + 2]; o[3] = l[k + 3]
            } }
        }
    }
}

// MARK: - distance

/// Euclidean distance from every pixel to the nearest one with coverage of at least half.
private func distanceField(_ m: Mask) -> [Float] {
    let w = m.w, h = m.h, big: Float = 1e12
    var f = [Float](repeating: 0, count: w * h)
    /// Lower envelope of parabolas (Felzenszwalb and Huttenlocher), on one line of squared distances.
    func line(_ a: UnsafeMutablePointer<Float>, _ out: UnsafeMutablePointer<Float>, _ v: UnsafeMutablePointer<Int>, _ z: UnsafeMutablePointer<Float>, _ n: Int) {
        var k = 0
        v[0] = 0; z[0] = -.infinity; z[1] = .infinity
        if n > 1 {
            for q in 1..<n {
                while true {
                    let p = v[k], s = ((a[q] + Float(q * q)) - (a[p] + Float(p * p))) / Float(2 * (q - p))
                    if s <= z[k], k > 0 { k -= 1; continue }
                    k += 1; v[k] = q; z[k] = s; z[k + 1] = .infinity
                    break
                }
            }
        }
        k = 0
        for q in 0..<n { while z[k + 1] < Float(q) { k += 1 }; let d = Float(q - v[k]); out[q] = d * d + a[v[k]] }
    }
    f.withUnsafeMutableBufferPointer { fp in
        let f = fp.baseAddress!
        parallelRows(w, minBand: 16) { cols in
            let a = UnsafeMutablePointer<Float>.allocate(capacity: h * 3 + 1), v = UnsafeMutablePointer<Int>.allocate(capacity: h)
            defer { a.deallocate(); v.deallocate() }
            for x in cols {
                for y in 0..<h { a[y] = m.px[y * w + x] >= 128 ? 0 : big }
                line(a, a + h, v, a + 2 * h, h)
                for y in 0..<h { f[y * w + x] = a[h + y] }
            }
        }
        parallelRows(h, minBand: 16) { rows in
            let a = UnsafeMutablePointer<Float>.allocate(capacity: w * 2 + 1), v = UnsafeMutablePointer<Int>.allocate(capacity: w)
            defer { a.deallocate(); v.deallocate() }
            for y in rows {
                line(f + y * w, a, v, a + w, w)
                for x in 0..<w { f[y * w + x] = a[x].squareRoot() }
            }
        }
    }
    return f
}

/// Grows coverage outward by `r` pixels with a soft one-pixel edge.
func dilated(_ m: Mask, by r: Double) -> Mask {
    if r <= 0 || m.isEmpty { return m.copy() }
    let d = distanceField(m), out = Mask(m.w, m.h)
    for i in 0..<(m.w * m.h) { out.px[i] = max(m.px[i], u8((Float(r) + 0.5 - d[i]) * 255)) }
    return out
}

extension Mask {
    func inverted() -> Mask {
        let o = Mask(w, h)
        for i in 0..<(w * h) { o.px[i] = 255 - px[i] }
        return o
    }
    /// Moves the content; what comes in from outside is `outside`.
    func shifted(_ dx: Double, _ dy: Double, outside: UInt8 = 0) -> Mask { crop(IntRect(x: -Int(dx.rounded()), y: -Int(dy.rounded()), w: w, h: h), outside: outside) }
    func blurred(_ sigma: Double) -> Mask { gaussianBlur(self, sigma: sigma); return self }
}

// MARK: - layer styles

struct PlacedBitmap { let bitmap: Bitmap, x, y: Int }

/// Drawn layer styles and prepared adjustments, per layer. Filled before tiles render, only read while they do.
final class StyleCache: @unchecked Sendable {
    struct Entry { let key: Int, styles: LayerStyles; let under, over: PlacedBitmap? }
    private var entries: [Int: Entry] = [:]
    private var kernels: [Int: (adjust: Adjustment, kernel: AdjustKernel)] = [:]

    func result(_ l: Layer) -> Entry? { entries[l.id] }
    func kernel(_ l: Layer) -> AdjustKernel? { kernels[l.id]?.kernel }
    func prepareKernel(_ l: Layer, _ a: Adjustment) { if kernels[l.id]?.adjust != a { kernels[l.id] = (a, AdjustKernel(a)) } }

    func update(_ doc: Doc, _ l: Layer, _ o: RenderOptions) {
        guard let st = l.props.styles else { return }
        var h = Hasher()
        func walk(_ x: Layer) { h.combine(x.version); x.children.forEach(walk) }
        walk(l); h.combine(doc.w); h.combine(doc.h); h.combine(o.hideId)
        let key = h.finalize()
        if let e = entries[l.id] {
            if e.key == key { return }
            // while a stroke is being drawn the styles keep their last look
            func holds(_ x: Layer, _ id: Int) -> Bool { x.id == id || x.children.contains { holds($0, id) } }
            if let live = o.live, holds(l, live.layerId) { return }
        }
        let r = draw(doc, l, st, o)
        entries[l.id] = Entry(key: key, styles: st, under: r.0, over: r.1)
    }

    private func draw(_ doc: Doc, _ l: Layer, _ st: LayerStyles, _ o: RenderOptions) -> (PlacedBitmap?, PlacedBitmap?) {
        let full: Bitmap, fx: Int, fy: Int
        if l.isGroup {
            full = Bitmap(doc.w, doc.h); fx = 0; fy = 0
            doc.renderLayers(l.children, into: full, region: doc.bounds, .init(hideId: o.hideId))
        } else {
            guard let b = l.props.bitmap else { return (nil, nil) }
            full = b; fx = l.x; fy = l.y
        }
        guard let content = full.alphaBounds()?.offset(fx, fy) else { return (nil, nil) }
        var pad = 2.0
        if st.dropShadow.enabled { pad = max(pad, st.dropShadow.distance + st.dropShadow.size * 1.6) }
        if st.outerGlow.enabled { pad = max(pad, st.outerGlow.size * 2) }
        if st.stroke.enabled { pad = max(pad, st.stroke.size) }
        guard let box = content.inset(-Int(pad) - 2).intersection(doc.bounds) else { return (nil, nil) }
        let alpha = full.crop(box.offset(-fx, -fy)).alphaMask()
        let w = box.w, h = box.h
        var under: Bitmap?, over: Bitmap?

        func rad(_ d: Double) -> Double { d * .pi / 180 }
        func below(_ m: Mask, _ color: String, _ op: Double) { if under == nil { under = Bitmap(w, h) }; tint(under!, m, RGB(hex: color), op, inside: nil) }
        func above(_ m: Mask, _ color: String, _ op: Double) { if over == nil { over = Bitmap(w, h) }; tint(over!, m, RGB(hex: color), op, inside: alpha) }
        func above(_ b: Bitmap, _ op: Double) {
            if over == nil { over = Bitmap(w, h) }
            for y in 0..<h { strokeRow(b.at(0, y), over!.at(0, y), w, .paint, op, alpha.at(0, y)) }
        }

        if st.dropShadow.enabled {
            let s = st.dropShadow, a = rad(s.angle)
            below(alpha.shifted(-cos(a) * s.distance, sin(a) * s.distance).blurred(s.size / 2), s.color, s.opacity)
        }
        if st.outerGlow.enabled {
            let s = st.outerGlow, m = dilated(alpha, by: s.size / 3).blurred(s.size / 2)
            below(m, s.color, s.opacity); below(m, s.color, s.opacity)
        }
        if st.stroke.enabled, st.stroke.position != .inside {
            let s = st.stroke
            below(dilated(alpha, by: s.position == .center ? s.size / 2 : s.size), s.color, s.opacity)
        }
        // over the content, bottom to top: fills, then shading, then the inner stroke and bevel
        if st.patternOverlay.enabled { above(patternFill(st.patternOverlay.pattern, scale: st.patternOverlay.scale, box), st.patternOverlay.opacity) }
        if st.gradientOverlay.enabled {
            let s = st.gradientOverlay, b = Bitmap(w, h), a = rad(s.angle), ux = cos(a), uy = -sin(a), sc = max(0.01, s.scale / 100)
            let cw = Double(content.w), ch = Double(content.h)
            let cx = Double(content.x - box.x) + cw / 2, cy = Double(content.y - box.y) + ch / 2
            let L = max(0.5, (abs(cw * ux) + abs(ch * uy)) / 2 * sc), R = max(0.5, hypot(cw, ch) / 2 * sc), style = s.style
            fillGradient(b, gradientLut(s.stops, reverse: s.reverse)) { x, y in
                let dx = x - cx, dy = y - cy, along = dx * ux + dy * uy
                switch style {
                case .linear: return (along + L) / (2 * L)
                case .radial: return hypot(dx, dy) / R
                case .reflected: return abs(along) / L
                case .diamond: return (abs(along) + abs(-dx * uy + dy * ux)) / L
                case .angle: let t = (atan2(-dy, dx) - a) / (2 * .pi); return t - t.rounded(.down)
                }
            }
            above(b, s.opacity)
        }
        if st.colorOverlay.enabled { above(Mask(w, h, fill: 255), st.colorOverlay.color, st.colorOverlay.opacity) }
        if st.satin.enabled {
            // the shape against itself, shifted both ways: shaded where exactly one copy covers a pixel
            let s = st.satin, a = rad(s.angle), dx = cos(a) * s.distance, dy = -sin(a) * s.distance
            let p = alpha.shifted(dx, dy), q = alpha.shifted(-dx, -dy), m = Mask(w, h)
            for i in 0..<(w * h) { m.px[i] = mul255(p.px[i], 255 - q.px[i]) &+ mul255(q.px[i], 255 - p.px[i]) }
            let b = m.blurred(s.size / 2)
            above(s.invert ? b.inverted() : b, s.color, s.opacity)
        }
        if st.innerGlow.enabled { let s = st.innerGlow; above(alpha.inverted().blurred(s.size / 2), s.color, s.opacity) }
        if st.innerShadow.enabled {
            let s = st.innerShadow, a = rad(s.angle)
            above(alpha.inverted().shifted(-cos(a) * s.distance, sin(a) * s.distance, outside: 255).blurred(s.size / 2), s.color, s.opacity)
        }
        if st.stroke.enabled, st.stroke.position != .outside {
            let s = st.stroke
            above(dilated(alpha.inverted(), by: s.position == .center ? s.size / 2 : s.size), s.color, s.opacity)
        }
        if st.bevel.enabled {
            let s = st.bevel, height = alpha.copy().blurred(s.size / 2), a = rad(s.angle), lx = cos(a), ly = -sin(a), k = s.depth / 25
            let light = Mask(w, h), dark = Mask(w, h)
            if w > 2, h > 2 {
                for y in 1..<(h - 1) { for x in 1..<(w - 1) where alpha.at(x, y)[0] != 0 {
                    let p = height.at(x, y)
                    let gx = Double(Int(p[1]) - Int(p[-1])) / 255, gy = Double(Int(p[w]) - Int(p[-w])) / 255
                    let v = (-(gx * lx + gy * ly) * k).clamped(-1, 1)
                    (v > 0 ? light : dark).at(x, y)[0] = u8(abs(v) * 255)
                } }
            }
            above(light, s.highlight, s.opacity); above(dark, s.shadow, s.opacity)
        }
        return (under.map { PlacedBitmap(bitmap: $0, x: box.x, y: box.y) }, over.map { PlacedBitmap(bitmap: $0, x: box.x, y: box.y) })
    }
}

/// Paints a colour through a mask (and optionally only inside another).
private func tint(_ b: Bitmap, _ m: Mask, _ c: RGB, _ op: Double, inside: Mask?) {
    let k = u8(op * 255)
    for i in 0..<(b.w * b.h) where m.px[i] != 0 {
        var a = mul255(m.px[i], k)
        if let inside { a = mul255(a, inside.px[i]) }
        if a != 0 { overPixel(mul255(c.r, a), mul255(c.g, a), mul255(c.b, a), a, b.px + i * 4) }
    }
}

/// Tiles a pattern from the document's corner over `box`.
func patternFill(_ p: PatternData, scale: Double, _ box: IntRect) -> Bitmap {
    let out = Bitmap(box.w, box.h)
    guard p.w > 0, p.h > 0, p.data.count >= p.w * p.h * 4 else { return out }
    var t = Bitmap(p.w, p.h)
    p.data.withUnsafeBytes { _ = memcpy(t.px, $0.baseAddress!, t.byteCount) }
    premultiply(t.px, p.w * p.h)
    let sc = max(0.01, scale / 100), tw = max(1, Int((Double(p.w) * sc).rounded())), th = max(1, Int((Double(p.h) * sc).rounded()))
    if tw != p.w || th != p.h { t = resized(t, tw, th) }
    for y in 0..<box.h { for x in 0..<box.w { memcpy(out.at(x, y), t.at((x + box.x) % tw, (y + box.y) % th), 4) } }
    return out
}
