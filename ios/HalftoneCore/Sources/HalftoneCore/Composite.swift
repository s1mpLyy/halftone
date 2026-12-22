import Foundation

/// A stroke or preview shown on a layer before it is committed.
public final class LiveEdit {
    public enum Op { case paint, erase, atop }
    public let layerId: Int
    public let target: Doc.Target
    /// Document-sized stroke buffer. For masks only its alpha counts: paint reveals, erase hides.
    public var stroke: Bitmap?
    public var alpha = 1.0, op = Op.paint
    /// Limits the stroke to the selection.
    public var clip: Mask?
    /// Shown instead of the layer's own pixels, placed at (replaceX, replaceY).
    public var replace: Bitmap?, replaceX = 0, replaceY = 0
    public init(layer: Int, target: Doc.Target = .pixels) { layerId = layer; self.target = target }
}

public struct RenderOptions {
    public var live: LiveEdit?
    /// Layer left out of the result.
    public var hideId: Int?
    public init(live: LiveEdit? = nil, hideId: Int? = nil) { self.live = live; self.hideId = hideId }
}

private let tile = 256

/// A tile-sized scratch image. Everything below works on one tile at a time, on one thread.
private final class Surface {
    let r: IntRect
    let px: UnsafeMutablePointer<UInt8>
    init(_ r: IntRect) { self.r = r; px = calloc(r.w * r.h, 4)!.assumingMemoryBound(to: UInt8.self) }
    deinit { free(px) }
    var count: Int { r.w * r.h }
    @inline(__always) func at(_ x: Int, _ y: Int) -> UnsafeMutablePointer<UInt8> { px + ((y - r.y) * r.w + x - r.x) * 4 }
    func copy() -> Surface { let s = Surface(r); memcpy(s.px, px, count * 4); return s }
}

extension Doc {
    /// The document as one bitmap.
    public func composite(_ o: RenderOptions = .init()) -> Bitmap {
        let out = Bitmap(w, h)
        render(into: out, region: bounds, o)
        return out
    }

    /// Renders `region` into a document-sized bitmap, leaving the rest of it alone.
    public func render(into out: Bitmap, region: IntRect, _ o: RenderOptions = .init()) {
        renderLayers(layers, into: out, region: region, o)
    }

    /// One layer without its mask, styles, opacity or blend mode, document-sized.
    public func renderAlone(_ l: Layer) -> Bitmap {
        let out = Bitmap(w, h)
        if l.isGroup { renderLayers(l.children, into: out, region: bounds, .init()) } else if let b = l.props.bitmap { out.paste(b, l.x, l.y) }
        return out
    }

    func renderLayers(_ list: [Layer], into out: Bitmap, region: IntRect, _ o: RenderOptions) {
        guard let region = region.intersection(bounds) else { return }
        prepareStyles(list, o)
        let nx = (region.w + tile - 1) / tile, ny = (region.h + tile - 1) / tile
        DispatchQueue.concurrentPerform(iterations: nx * ny) { i in
            let x = region.x + (i % nx) * tile, y = region.y + (i / nx) * tile
            let s = Surface(IntRect(x: x, y: y, w: min(tile, region.maxX - x), h: min(tile, region.maxY - y)))
            composite(list, onto: s, o)
            for yy in s.r.y..<s.r.maxY { memcpy(out.at(s.r.x, yy), s.at(s.r.x, yy), s.r.w * 4) }
        }
    }

    /// Styles depend on the whole layer, so they are drawn once up front and shared by all tiles.
    private func prepareStyles(_ list: [Layer], _ o: RenderOptions) {
        for l in list where l.props.visible && l.id != o.hideId {
            if let a = l.props.adjust { styleCache.prepareKernel(l, a) }
            if l.isGroup { prepareStyles(l.children, o) }
            if l.hasStyles { styleCache.update(self, l, o) }
        }
    }

    private func composite(_ list: [Layer], onto t: Surface, _ o: RenderOptions) {
        var i = 0
        while i < list.count {
            let l = list[i]
            i += 1
            let adjusts = l.props.kind == .adjustment
            // layers clipped to this one sit directly above it
            var clipped: [Layer] = []
            if !adjusts { while i < list.count, list[i].props.clip { clipped.append(list[i]); i += 1 } }
            if !l.props.visible || l.id == o.hideId { continue }
            if adjusts { adjust(l, t, o, base: nil); continue }
            guard let s = surface(l, t.r, o) else { continue }
            clipped = clipped.filter { $0.props.visible && $0.id != o.hideId }
            if !clipped.isEmpty {
                let base = s.copy()
                for c in clipped {
                    if c.props.kind == .adjustment { adjust(c, s, o, base: base); continue }
                    guard let cs = surface(c, t.r, o) else { continue }
                    multiplyAlpha(cs, by: base)
                    blend(cs, onto: s, c.props.blend, c.props.opacity, atop: c.props.blend == .normal)
                }
                // clipped layers never extend past the base
                for k in 0..<s.count where base.px[k * 4 + 3] == 0 { let p = s.px + k * 4; p[0] = 0; p[1] = 0; p[2] = 0; p[3] = 0 }
            }
            blend(s, onto: t, l.props.blend, l.props.opacity, atop: false)
        }
    }

    /// A layer with its styles and mask, or nil when nothing of it is in `r`.
    private func surface(_ l: Layer, _ r: IntRect, _ o: RenderOptions) -> Surface? {
        let s = Surface(r)
        let styled = l.hasStyles ? styleCache.result(l) : nil
        if l.isGroup {
            composite(l.children, onto: s, o)
        } else if !content(l, s, o.live), styled == nil { return nil }
        var out = s
        if let styled {
            out = Surface(r)
            if let u = styled.under { over(u.bitmap, u.x, u.y, out) }
            blend(s, onto: out, .normal, 1, atop: false)
            if let v = styled.over { over(v.bitmap, v.x, v.y, out) }
        }
        applyMask(l, out, o.live)
        return out
    }

    /// Draws a layer's pixels and any live stroke. Returns false if the tile stays empty.
    private func content(_ l: Layer, _ s: Surface, _ live: LiveEdit?) -> Bool {
        let live = live?.layerId == l.id && live?.target == .pixels ? live : nil
        let b = live?.replace ?? l.props.bitmap, ox = live?.replace != nil ? live!.replaceX : l.props.x, oy = live?.replace != nil ? live!.replaceY : l.props.y
        var any = false
        if let b, let i = IntRect(x: ox, y: oy, w: b.w, h: b.h).intersection(s.r) {
            for y in i.y..<i.maxY { memcpy(s.at(i.x, y), b.at(i.x - ox, y - oy), i.w * 4) }
            any = true
        }
        if let live, let st = live.stroke {
            for y in s.r.y..<s.r.maxY {
                strokeRow(st.at(s.r.x, y), s.at(s.r.x, y), s.r.w, live.op, live.alpha, live.clip.map { UnsafePointer($0.at(s.r.x, y)) })
            }
            any = true
        }
        return any
    }

    private func applyMask(_ l: Layer, _ s: Surface, _ live: LiveEdit?) {
        guard let m = l.props.mask, l.props.maskEnabled else { return }
        forMaskRows(l, m, s.r, live) { y, row in
            var p = s.at(s.r.x, y)
            for x in 0..<s.r.w {
                let a = row[x]
                if a != 255 { p[0] = mul255(p[0], a); p[1] = mul255(p[1], a); p[2] = mul255(p[2], a); p[3] = mul255(p[3], a) }
                p += 4
            }
        }
    }
    /// Mask rows for a tile, with a live mask stroke already applied.
    private func forMaskRows(_ l: Layer, _ m: Mask, _ r: IntRect, _ live: LiveEdit?, _ f: (Int, UnsafePointer<UInt8>) -> Void) {
        guard let live, live.layerId == l.id, live.target == .mask else {
            for y in r.y..<r.maxY { f(y, UnsafePointer(m.at(r.x, y))) }
            return
        }
        let row = UnsafeMutablePointer<UInt8>.allocate(capacity: r.w)
        defer { row.deallocate() }
        for y in r.y..<r.maxY {
            memcpy(row, m.at(r.x, y), r.w)
            if let st = live.stroke { maskStrokeRow(st.at(r.x, y), row, r.w, live.op, live.alpha, live.clip.map { UnsafePointer($0.at(r.x, y)) }) }
            f(y, row)
        }
    }

    private func adjust(_ l: Layer, _ t: Surface, _ o: RenderOptions, base: Surface?) {
        guard l.props.opacity > 0, let k = styleCache.kernel(l) else { return }
        let n = t.r.w
        let buf = UnsafeMutablePointer<UInt8>.allocate(capacity: n * 8), orig = buf + n * 4
        defer { buf.deallocate() }
        let op = Float(l.props.opacity)
        func row(_ y: Int, _ mask: UnsafePointer<UInt8>?) {
            let p = t.at(t.r.x, y)
            unpremultiply(p, buf, n); memcpy(orig, buf, n * 4)
            k.run(buf, n)
            let b = base?.at(t.r.x, y)
            for x in 0..<n {
                let i = x * 4, a = p[i + 3]
                if a == 0 { continue }
                var f = op
                if let mask { f *= Float(mask[x]) / 255 }
                if let b { f *= Float(b[i + 3]) / 255 }
                if f <= 0 { continue }
                for c in 0..<3 {
                    let v = f >= 1 ? buf[i + c] : u8(Float(orig[i + c]) + (Float(buf[i + c]) - Float(orig[i + c])) * f)
                    p[i + c] = a == 255 ? v : mul255(v, a)
                }
            }
        }
        if let m = l.props.mask, l.props.maskEnabled { forMaskRows(l, m, t.r, o.live, row) } else { for y in t.r.y..<t.r.maxY { row(y, nil) } }
    }
}

// MARK: - pixel math

/// Source over, for a row of premultiplied pixels.
@inline(__always) func overPixel(_ s0: UInt8, _ s1: UInt8, _ s2: UInt8, _ a: UInt8, _ d: UnsafeMutablePointer<UInt8>) {
    if a == 255 { d[0] = s0; d[1] = s1; d[2] = s2; d[3] = 255; return }
    let k = 255 - a
    d[0] = s0 &+ mul255(d[0], k); d[1] = s1 &+ mul255(d[1], k); d[2] = s2 &+ mul255(d[2], k); d[3] = a &+ mul255(d[3], k)
}

/// Applies a stroke row to layer pixels. `clip` is the selection.
func strokeRow(_ st: UnsafePointer<UInt8>, _ d: UnsafeMutablePointer<UInt8>, _ n: Int, _ op: LiveEdit.Op, _ alpha: Double, _ clip: UnsafePointer<UInt8>?) {
    let al = u8(alpha * 255)
    var s = st, d = d
    for x in 0..<n {
        if s[3] != 0 {
            var k = al
            if let clip { k = mul255(k, clip[x]) }
            if k != 0 {
                var a = s[3], c0 = s[0], c1 = s[1], c2 = s[2]
                if k != 255 { a = mul255(a, k); c0 = mul255(c0, k); c1 = mul255(c1, k); c2 = mul255(c2, k) }
                switch op {
                case .paint: overPixel(c0, c1, c2, a, d)
                case .erase: let k = 255 - a; d[0] = mul255(d[0], k); d[1] = mul255(d[1], k); d[2] = mul255(d[2], k); d[3] = mul255(d[3], k)
                case .atop:
                    let k = 255 - a, da = d[3]
                    d[0] = min(da, mul255(c0, da) &+ mul255(d[0], k)); d[1] = min(da, mul255(c1, da) &+ mul255(d[1], k)); d[2] = min(da, mul255(c2, da) &+ mul255(d[2], k))
                }
            }
        }
        s += 4; d += 4
    }
}
func maskStrokeRow(_ st: UnsafePointer<UInt8>, _ d: UnsafeMutablePointer<UInt8>, _ n: Int, _ op: LiveEdit.Op, _ alpha: Double, _ clip: UnsafePointer<UInt8>?) {
    let al = u8(alpha * 255)
    for x in 0..<n where st[x * 4 + 3] != 0 {
        var a = mul255(st[x * 4 + 3], al)
        if let clip { a = mul255(a, clip[x]) }
        d[x] = op == .erase ? mul255(d[x], 255 - a) : a &+ mul255(d[x], 255 - a)
    }
}

/// Draws a bitmap placed at (x, y) over a tile.
private func over(_ b: Bitmap, _ x: Int, _ y: Int, _ t: Surface) {
    guard let i = IntRect(x: x, y: y, w: b.w, h: b.h).intersection(t.r) else { return }
    for yy in i.y..<i.maxY {
        var s = b.at(i.x - x, yy - y), d = t.at(i.x, yy)
        for _ in 0..<i.w { if s[3] != 0 { overPixel(s[0], s[1], s[2], s[3], d) }; s += 4; d += 4 }
    }
}

private func multiplyAlpha(_ s: Surface, by b: Surface) {
    for i in 0..<s.count {
        let a = b.px[i * 4 + 3], p = s.px + i * 4
        if a != 255 { p[0] = mul255(p[0], a); p[1] = mul255(p[1], a); p[2] = mul255(p[2], a); p[3] = mul255(p[3], a) }
    }
}

private func blend(_ src: Surface, onto dst: Surface, _ mode: BlendMode, _ opacity: Double, atop: Bool) {
    let n = src.count, op = u8(opacity * 255)
    if op == 0 { return }
    if mode == .normal {
        var s = src.px, d = dst.px
        for _ in 0..<n {
            if s[3] != 0 {
                let c = op == 255 ? (s[0], s[1], s[2], s[3]) : (mul255(s[0], op), mul255(s[1], op), mul255(s[2], op), mul255(s[3], op))
                if atop {
                    let k = 255 - c.3, da = d[3]
                    d[0] = min(da, mul255(c.0, da) &+ mul255(d[0], k)); d[1] = min(da, mul255(c.1, da) &+ mul255(d[1], k)); d[2] = min(da, mul255(c.2, da) &+ mul255(d[2], k))
                } else { overPixel(c.0, c.1, c.2, c.3, d) }
            }
            s += 4; d += 4
        }
        return
    }
    let k = Float(opacity)
    /// f(s, d, sa, da) on premultiplied values gives sa*da*B(s/sa, d/da); the uncovered parts are added here.
    @inline(__always) func each(_ f: (Float, Float, Float, Float) -> Float) {
        var s = src.px, d = dst.px
        for _ in 0..<n {
            if s[3] != 0 {
                let sa = Float(s[3]) / 255 * k, da = Float(d[3]) / 255
                for c in 0..<3 {
                    let sc = Float(s[c]) / 255 * k, dc = Float(d[c]) / 255
                    d[c] = u8((sc * (1 - da) + dc * (1 - sa) + f(sc, dc, sa, da)) * 255)
                }
                d[3] = u8((sa + da - sa * da) * 255)
            }
            s += 4; d += 4
        }
    }
    @inline(__always) func hard(_ s: Float, _ d: Float, _ sa: Float, _ da: Float) -> Float { 2 * s <= sa ? 2 * s * d : sa * da - 2 * (da - d) * (sa - s) }
    switch mode {
    case .normal: break
    case .multiply: each { s, d, _, _ in s * d }
    case .screen: each { s, d, sa, da in s * da + d * sa - s * d }
    case .darken: each { s, d, sa, da in min(s * da, d * sa) }
    case .lighten: each { s, d, sa, da in max(s * da, d * sa) }
    case .difference: each { s, d, sa, da in abs(s * da - d * sa) }
    case .exclusion: each { s, d, sa, da in s * da + d * sa - 2 * s * d }
    case .hardLight: each { s, d, sa, da in hard(s, d, sa, da) }
    case .overlay: each { s, d, sa, da in hard(d, s, da, sa) }
    case .colorDodge: each { s, d, sa, da in d <= 0 ? 0 : s >= sa ? sa * da : min(sa * da, d * sa * sa / (sa - s)) }
    case .colorBurn: each { s, d, sa, da in d >= da ? sa * da : s <= 0 ? 0 : sa * da - min(sa * da, (da - d) * sa * sa / s) }
    case .softLight:
        each { s, d, sa, da in
            if da <= 0 { return 0 }
            let cs = s / sa, cb = d / da
            let v: Float
            if cs <= 0.5 { v = cb - (1 - 2 * cs) * cb * (1 - cb) } else {
                let g = cb <= 0.25 ? ((16 * cb - 12) * cb + 4) * cb : cb.squareRoot()
                v = cb + (2 * cs - 1) * (g - cb)
            }
            return v * sa * da
        }
    case .add:
        var s = src.px, d = dst.px
        for _ in 0..<n {
            if s[3] != 0 { for c in 0..<4 { d[c] = UInt8(min(255, Int(d[c]) + Int(mul255(s[c], op)))) } }
            s += 4; d += 4
        }
    case .hue, .saturation, .color, .luminosity:
        var s = src.px, d = dst.px
        for _ in 0..<n {
            if s[3] != 0 {
                let a0 = Float(s[3]) / 255, sa = a0 * k, da = Float(d[3]) / 255
                if da == 0 { for c in 0..<3 { d[c] = u8(Float(s[c]) * k) } } else {
                    let cs = V3(Float(s[0]) / 255 / a0, Float(s[1]) / 255 / a0, Float(s[2]) / 255 / a0)
                    let cb = V3(Float(d[0]) / 255 / da, Float(d[1]) / 255 / da, Float(d[2]) / 255 / da)
                    let r: V3
                    switch mode {
                    case .hue: r = setLum(setSat(cs, sat(cb)), lum(cb))
                    case .saturation: r = setLum(setSat(cb, sat(cs)), lum(cb))
                    case .color: r = setLum(cs, lum(cb))
                    default: r = setLum(cb, lum(cs))
                    }
                    for c in 0..<3 { d[c] = u8((cs[c] * sa * (1 - da) + cb[c] * da * (1 - sa) + r[c] * sa * da) * 255) }
                }
                d[3] = u8((sa + da - sa * da) * 255)
            }
            s += 4; d += 4
        }
    }
}

private typealias V3 = SIMD3<Float>
@inline(__always) private func lum(_ c: V3) -> Float { 0.3 * c.x + 0.59 * c.y + 0.11 * c.z }
@inline(__always) private func sat(_ c: V3) -> Float { c.max() - c.min() }
@inline(__always) private func setSat(_ c: V3, _ s: Float) -> V3 {
    let mn = c.min(), d = c.max() - mn
    return d > 0 ? (c - mn) * (s / d) : .zero
}
@inline(__always) private func setLum(_ c0: V3, _ l0: Float) -> V3 {
    var c = c0 + (l0 - lum(c0))
    let l = lum(c), mn = c.min(), mx = c.max()
    if mn < 0 { c = l + (c - l) * (l / (l - mn)) }
    if mx > 1 { c = l + (c - l) * ((1 - l) / (mx - l)) }
    return c
}
