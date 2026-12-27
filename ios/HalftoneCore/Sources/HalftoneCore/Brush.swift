import Foundation

public struct BrushSettings: Equatable, Sendable {
    public var size: Double, hardness: Double, opacity = 1.0, flow = 1.0, spacing = 0.12, pressure = true
    public init(size: Double, hardness: Double = 0.8) { self.size = size; self.hardness = hardness }
}

public struct StrokePoint: Sendable {
    public var x, y, pressure: Double
    public init(_ x: Double, _ y: Double, pressure: Double = 1) { self.x = x; self.y = y; self.pressure = pressure }
}

/// Turns touch points into evenly spaced dabs.
struct Spacer {
    private var last: StrokePoint?
    private var carry = 0.0
    mutating func step(_ p: StrokePoint, spacing: Double, _ emit: (StrokePoint) -> Void) {
        guard let l = last else { last = p; emit(p); return }
        let dx = p.x - l.x, dy = p.y - l.y, dist = hypot(dx, dy)
        if dist == 0 { return }
        var t = spacing - carry
        while t <= dist {
            let k = t / dist
            emit(StrokePoint(l.x + dx * k, l.y + dy * k, pressure: l.pressure + (p.pressure - l.pressure) * k))
            t += spacing
        }
        carry = dist - (t - spacing); last = p
    }
}

/// Coverage of a round brush tip at distance `d` (0...1 of the radius).
@inline(__always) private func falloff(_ d: Double, _ hardness: Double) -> Double {
    if d >= 1 { return 0 }
    let h = min(0.99, hardness)
    return d <= h ? 1 : pow(1 - (d - h) / (1 - h), 1.6)
}

/// A stroke that builds up in its own buffer and lands on the layer when it ends:
/// brush, pencil, eraser, clone stamp and both healing brushes.
public final class BufferStroke {
    public enum Paint {
        case color(RGB)
        /// Copies from an image at an offset (clone stamp, healing brush).
        case clone(Bitmap, dx: Int, dy: Int)
    }
    public let live: LiveEdit
    public private(set) var dirty: IntRect?
    private let settings: BrushSettings, paint: Paint, aliased: Bool
    private let buf: Bitmap
    private var spacer = Spacer()
    private var tip: (size: Int, mask: Mask)?

    public init(doc: Doc, layer: Layer, target: Doc.Target, settings: BrushSettings, paint: Paint, op: LiveEdit.Op, aliased: Bool = false) {
        self.settings = settings; self.paint = paint; self.aliased = aliased
        buf = Bitmap(doc.w, doc.h)
        live = LiveEdit(layer: layer.id, target: target)
        live.stroke = buf; live.op = op; live.alpha = settings.opacity; live.clip = doc.selection
    }

    /// Adds a point and returns the document area that changed.
    public func add(_ p: StrokePoint) -> IntRect? {
        var changed: IntRect?
        spacer.step(p, spacing: max(aliased ? 0.5 : 1, settings.size * settings.spacing)) { q in
            let size = max(1, settings.pressure ? settings.size * q.pressure : settings.size)
            if let r = dab(q.x, q.y, size) { changed = r.union(changed) }
        }
        if let changed { dirty = changed.union(dirty) }
        return changed
    }

    private func dab(_ x: Double, _ y: Double, _ size: Double) -> IntRect? {
        // tips are cached per quarter pixel of size
        let q = Int((size * 4).rounded())
        if tip?.size != q { tip = (q, makeTip(Double(q) / 4)) }
        let m = tip!.mask
        let x0 = Int((x - Double(m.w) / 2).rounded()), y0 = Int((y - Double(m.h) / 2).rounded())
        guard let r = IntRect(x: x0, y: y0, w: m.w, h: m.h).intersection(buf.bounds) else { return nil }
        for yy in r.y..<r.maxY {
            var d = buf.at(r.x, yy)
            let c = m.at(0, yy - y0)
            for xx in r.x..<r.maxX {
                let a = c[xx - x0]
                if a != 0 {
                    switch paint {
                    case .color(let v): overPixel(mul255(v.r, a), mul255(v.g, a), mul255(v.b, a), a, d)
                    case .clone(let src, let dx, let dy):
                        if src.bounds.contains(xx + dx, yy + dy) {
                            let s = src.at(xx + dx, yy + dy)
                            overPixel(mul255(s[0], a), mul255(s[1], a), mul255(s[2], a), mul255(s[3], a), d)
                        }
                    }
                }
                d += 4
            }
        }
        return r
    }

    private func makeTip(_ size: Double) -> Mask {
        let n = max(1, Int(size.rounded(.up))), m = Mask(n, n), c = Double(n) / 2, r = size / 2, flow = settings.flow * 255
        for y in 0..<n { for x in 0..<n {
            let d = hypot(Double(x) + 0.5 - c, Double(y) + 0.5 - c)
            if aliased { m.at(x, y)[0] = n <= 2 || d <= r ? u8(flow) : 0 } else {
                // fade over the last pixel so small hard brushes still have smooth edges
                let edge = (r - d + 0.5).clamped(0, 1)
                m.at(x, y)[0] = u8(max(r <= 1 ? edge : 0, falloff(d / r, min(settings.hardness, 1 - 1 / max(2, r)))) * flow)
            }
        } }
        return m
    }

    /// Merges the stroke into the layer as one undo step.
    public func commit(_ doc: Doc, _ label: String, background: RGB = .white) {
        guard let dirty, let l = doc.find(live.layerId) else { return }
        if live.target == .mask {
            doc.maskEdit(l, dirty, label) { m in
                for y in dirty.y..<dirty.maxY { maskStrokeRow(buf.at(dirty.x, y), m.at(dirty.x, y), dirty.w, live.op, live.alpha, live.clip.map { UnsafePointer($0.at(dirty.x, y)) }) }
            }
            return
        }
        // with transparency locked, painting keeps to existing pixels and erasing paints the background colour
        var op = live.op, src = buf
        if l.lockAlpha {
            if op == .erase { src = buf.alphaMask().bitmap(background) }
            op = .atop
        }
        doc.pixelEdit(l, dirty, label) { b, ox, oy in
            for y in dirty.y..<dirty.maxY { strokeRow(src.at(dirty.x, y), b.at(dirty.x - ox, y - oy), dirty.w, op, live.alpha, live.clip.map { UnsafePointer($0.at(dirty.x, y)) }) }
        }
    }

    /// Commits a healing stroke: the copied texture is shifted to match the colours around the stroke.
    /// With `spot`, a nearby matching patch is found first and the stroke only marks the area.
    public func commitHeal(_ doc: Doc, _ label: String, spot: Bool) {
        guard let dirty, let l = doc.find(live.layerId) else { return }
        let flat = doc.renderAlone(l), area = buf.alphaMask()
        if let c = live.clip { for i in 0..<(area.w * area.h) where area.px[i] != 0 { area.px[i] = mul255(area.px[i], c.px[i]) } }
        var src = flat, off = (0, 0)
        if spot { off = matchingPatch(flat, area, dirty) } else if case .clone(let s, let dx, let dy) = paint { src = s; off = (dx, dy) }
        guard let r = dirty.inset(-3).intersection(doc.bounds) else { return }
        doc.pixelEdit(l, r, label) { b, ox, oy in
            let dst = b.crop(r.offset(-ox, -oy))
            healed(dst, src.crop(r.offset(off.0, off.1)), area.crop(r))
            b.paste(dst, r.x - ox, r.y - oy)
        }
    }

    /// Offset to the nearby patch whose surroundings look most like those of the marked area.
    private func matchingPatch(_ b: Bitmap, _ m: Mask, _ r: IntRect) -> (Int, Int) {
        let step = max(1, max(r.w, r.h) / 40)
        var ring: [(Int, Int)] = [], inner: [(Int, Int)] = []
        for y in stride(from: r.y, to: r.maxY, by: step) { for x in stride(from: r.x, to: r.maxX, by: step) {
            if m.at(x, y)[0] == 0 { ring.append((x, y)) } else { inner.append((x, y)) }
        } }
        let D = Double(max(r.w, r.h)) * 1.1
        var best = (0, 0), bestScore = Int.max
        for k in 0..<16 { for f in [1.0, 1.6] {
            let a = Double(k) / 16 * 2 * .pi, ox = Int((cos(a) * D * f).rounded()), oy = Int((sin(a) * D * f).rounded())
            let t = r.offset(ox, oy)
            if t.x < 0 || t.y < 0 || t.maxX > b.w || t.maxY > b.h { continue }
            var score = 0
            for (x, y) in inner { score += (255 - Int(b.at(x + ox, y + oy)[3])) / 2 }
            for (x, y) in ring { let p = b.at(x, y), q = b.at(x + ox, y + oy); for c in 0..<3 { score += abs(Int(p[c]) - Int(q[c])) } }
            if score < bestScore { bestScore = score; best = (ox, oy) }
        } }
        // nothing fits inside the image: mirror to the side with more room
        if bestScore == .max { best = (r.x + r.w / 2 < b.w / 2 ? r.w : -r.w, 0) }
        return best
    }
}

/// Seamless copy: spreads the colour difference along the border smoothly across the masked area.
func healed(_ dst: Bitmap, _ src: Bitmap, _ mask: Mask) {
    let w = dst.w, h = dst.h, n = w * h
    let inside = (0..<n).map { mask.px[$0] > 8 }
    let sweeps = min(400, max(60, max(w, h) * 3 / 2))
    var results = [[Float]](repeating: [], count: 3)
    results.withUnsafeMutableBufferPointer { out in
        let out = UncheckedBox(out)
        DispatchQueue.concurrentPerform(iterations: 3) { c in
            var diff = [Float](repeating: 0, count: n), sum: Float = 0, count: Float = 0
            for i in 0..<n where !inside[i] { diff[i] = Float(dst.px[i * 4 + c]) - Float(src.px[i * 4 + c]) }
            for y in 0..<h { for x in 0..<w {
                let i = y * w + x
                if inside[i] { continue }
                if (x > 0 && inside[i - 1]) || (x < w - 1 && inside[i + 1]) || (y > 0 && inside[i - w]) || (y < h - 1 && inside[i + w]) { sum += diff[i]; count += 1 }
            } }
            let mean = count > 0 ? sum / count : 0
            for i in 0..<n where inside[i] { diff[i] = mean }
            diff.withUnsafeMutableBufferPointer { d in
                for _ in 0..<sweeps { for y in 0..<h { for x in 0..<w {
                    let i = y * w + x
                    if !inside[i] { continue }
                    let v = d[i]
                    let s = (x > 0 ? d[i - 1] : v) + (x < w - 1 ? d[i + 1] : v) + (y > 0 ? d[i - w] : v) + (y < h - 1 ? d[i + w] : v)
                    d[i] = v + 1.9 * (s / 4 - v)
                } } }
            }
            out.value[c] = diff
        }
    }
    for i in 0..<n where inside[i] {
        let d = dst.px + i * 4, s = src.px + i * 4, k = Float(mask.px[i]) / 255
        let a = Float(d[3]) + (Float(s[3]) - Float(d[3])) * k
        for c in 0..<3 { d[c] = u8(min(a, Float(d[c]) + (Float(s[c]) + results[c][i] - Float(d[c])) * k)) }
        d[3] = u8(a)
    }
}
private struct UncheckedBox<T>: @unchecked Sendable { let value: T; init(_ v: T) { value = v } }

public enum ToneRange: String, CaseIterable, Sendable { case shadows, midtones, highlights }

/// A stroke that changes the layer's pixels as it goes: dodge, burn, blur, sharpen, smudge.
public final class DirectStroke {
    public enum Effect: Sendable { case dodge(ToneRange), burn(ToneRange), blur, sharpen, smudge }
    private let doc: Doc, layer: Layer, effect: Effect, settings: BrushSettings, strength: Double
    private let b: Bitmap, before: Bitmap, selection: Mask?
    private var spacer = Spacer(), dirty: IntRect?
    private var carried: Bitmap?

    /// `strength` is 0...1 (exposure for dodge and burn).
    public init?(doc: Doc, layer: Layer, effect: Effect, settings: BrushSettings, strength: Double) {
        guard let b = layer.props.bitmap else { return nil }
        self.doc = doc; self.layer = layer; self.effect = effect; self.settings = settings; self.strength = strength
        self.b = b; before = b.copy(); selection = doc.selection
    }

    /// Adds a point and returns the document area that changed.
    public func add(_ p: StrokePoint) -> IntRect? {
        var changed: IntRect?
        spacer.step(p, spacing: max(1, settings.size * 0.1)) { q in
            let size = max(1, settings.pressure ? settings.size * q.pressure : settings.size)
            if let r = dab(q.x - Double(layer.x), q.y - Double(layer.y), size / 2) { changed = r.union(changed) }
        }
        guard let changed else { return nil }
        dirty = changed.union(dirty)
        layer.bump()
        return changed.offset(layer.x, layer.y)
    }

    private func dab(_ cx: Double, _ cy: Double, _ r: Double) -> IntRect? {
        guard let box = IntRect(covering: cx - r, cy - r, 2 * r, 2 * r).intersection(b.bounds) else { return nil }
        let hard = min(0.99, settings.hardness), lx = layer.x, ly = layer.y
        func weight(_ x: Int, _ y: Int) -> Double {
            let d = hypot(Double(x) + 0.5 - cx, Double(y) + 0.5 - cy) / r
            if d >= 1 { return 0 }
            var k = d <= hard ? 1 : 1 - (d - hard) / (1 - hard)
            if let s = selection { k *= s.bounds.contains(x + lx, y + ly) ? Double(s.at(x + lx, y + ly)[0]) / 255 : 0 }
            return k
        }
        switch effect {
        case .dodge(let range), .burn(let range):
            let ex = strength * 0.12
            var dodge = false
            if case .dodge = effect { dodge = true }
            for y in box.y..<box.maxY { for x in box.x..<box.maxX {
                let k = weight(x, y) * ex, p = b.at(x, y), a = Double(p[3])
                if k == 0 || a == 0 { continue }
                for c in 0..<3 {
                    let v = Double(p[c]), t = v / a
                    let tone = range == .shadows ? max(0, 1 - t * 1.6) : range == .highlights ? max(0, (t - 0.375) * 1.6) : 1 - abs(t - 0.5) * 1.4
                    p[c] = u8(dodge ? v + (a - v) * k * tone : v - v * k * tone)
                }
            } }
        case .blur, .sharpen:
            var blur = false
            if case .blur = effect { blur = true }
            let src = b.crop(box.inset(-1)), s = strength * (blur ? 0.6 : 0.5)
            for y in box.y..<box.maxY { for x in box.x..<box.maxX {
                let k = weight(x, y) * s
                if k == 0 { continue }
                let p = b.at(x, y), near = IntRect(x: x - 1, y: y - 1, w: 3, h: 3).intersection(b.bounds)!
                for c in 0..<4 {
                    if c == 3, !blur { continue }
                    var t = 0
                    for yy in near.y..<near.maxY { for xx in near.x..<near.maxX { t += Int(src.at(xx - box.x + 1, yy - box.y + 1)[c]) } }
                    let v = Double(p[c]), avg = Double(t) / Double(near.area)
                    p[c] = blur ? u8(v + (avg - v) * k) : u8(min(Double(p[3]), v + (v - avg) * k * 2))
                }
                if blur { for c in 0..<3 { p[c] = min(p[c], p[3]) } }
            } }
        case .smudge:
            // the brush carries colour along, relative to its centre
            let n = Int(r.rounded(.up)) * 2 + 1, x0 = Int(cx.rounded(.down)) - n / 2, y0 = Int(cy.rounded(.down)) - n / 2
            guard let pick = carried, pick.w == n else { carried = b.crop(IntRect(x: x0, y: y0, w: n, h: n)); return nil }
            guard let area = IntRect(x: x0, y: y0, w: n, h: n).intersection(b.bounds) else { return nil }
            for y in area.y..<area.maxY { for x in area.x..<area.maxX {
                let k = weight(x, y) * strength
                if k == 0 { continue }
                let p = b.at(x, y), q = pick.at(x - x0, y - y0)
                for c in 0..<4 {
                    let v = Double(p[c]) + (Double(q[c]) - Double(p[c])) * k
                    p[c] = u8(v); q[c] = u8(Double(q[c]) + (v - Double(q[c])) * (1 - strength * 0.9))
                }
            } }
            return area
        }
        return box
    }

    /// Records the stroke as one undo step.
    public func commit(_ label: String) {
        guard let dirty else { return }
        // rewind to the original pixels so the shared edit path can record before and after
        let after = b.crop(dirty)
        b.paste(before.crop(dirty), dirty.x, dirty.y)
        let area = dirty.offset(layer.x, layer.y)
        if let inDoc = area.intersection(doc.bounds) {
            doc.pixelEdit(layer, inDoc, label) { b, ox, oy in
                b.paste(after.crop(inDoc.offset(-ox - dirty.x, -oy - dirty.y)), inDoc.x - ox, inDoc.y - oy)
            }
        }
    }
    /// Puts the original pixels back.
    public func cancel() {
        guard let dirty else { return }
        b.paste(before.crop(dirty), dirty.x, dirty.y); layer.bump()
    }
}
