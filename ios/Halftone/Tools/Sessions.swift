import HalftoneCore
import SwiftUI

/// An edit that is adjusted with controls and a live preview until it is applied or cancelled.
@MainActor class Session: CanvasHandler {
    var title: String { "" }
    func apply() {}
    func cancel() {}
}

/// Runs slow work in the background, skipping requests that were overtaken by a newer one.
@MainActor final class LatestOnly<T: Sendable> {
    private var running = false, next: (@Sendable () -> T)?
    var stopped = false
    private let done: (T) -> Void
    init(done: @escaping (T) -> Void) { self.done = done }
    func run(_ work: @escaping @Sendable () -> T) {
        next = work
        if !running { step() }
    }
    private func step() {
        guard let work = next, !stopped else { return }
        next = nil; running = true
        Task {
            let r = await Task.detached(priority: .userInitiated, operation: work).value
            running = false
            if !stopped { done(r) }
            step()
        }
    }
}

// MARK: - adjustments and filters

/// Settings of an adjustment layer, new or existing.
@Observable final class AdjustSession: Session {
    @ObservationIgnored let layer: Layer
    @ObservationIgnored private let before: DocState
    @ObservationIgnored let isNew: Bool
    @ObservationIgnored let bins: [Int]
    var adjust: Adjustment { didSet { layer.adjust = adjust; canvas.invalidate(nil) } }
    var channel = "rgb"
    /// Affects only the layer below, not everything under it.
    var clip: Bool { didSet { layer.clip = clip; canvas.invalidate(nil) } }

    init(_ m: EditorModel, new type: AdjustType) {
        before = m.doc.capture(); isNew = true
        let l = Layer(.adjustment, name: type.label)
        l.adjust = Adjustment(type); l.mask = m.doc.selection?.copy()
        layer = l; adjust = l.adjust!; clip = false
        m.canvas.finish(); bins = histogram(m.canvas.picture)
        super.init(m)
        m.doc.add(l); m.rev += 1; m.canvas.invalidate(nil)
    }
    init(_ m: EditorModel, editing l: Layer) {
        before = m.doc.capture(); isNew = false; layer = l; adjust = l.adjust ?? Adjustment(.levels); clip = l.clip
        m.canvas.finish(); bins = histogram(m.canvas.picture)
        super.init(m)
    }
    override var title: String { adjust.type.label }
    override func apply() { layer.visible = true; doc.commit(isNew ? "Add \(title)" : "Edit \(title)", since: before) }
    override func cancel() { doc.restore(before) }
    // touch and hold shows the picture without it
    override func began(_ t: TouchPoint) { CompareTip().invalidate(reason: .actionPerformed); layer.visible = false; canvas.invalidate(nil) }
    override func ended(_ t: TouchPoint) { layer.visible = true; canvas.invalidate(nil) }
    override func cancelled() { layer.visible = true; canvas.invalidate(nil) }
}

@Observable final class FilterSession: Session {
    @ObservationIgnored let type: FilterType
    @ObservationIgnored private let source: Bitmap
    @ObservationIgnored private let layer: Layer
    @ObservationIgnored private let onMask: Bool
    @ObservationIgnored private let seed = UInt64.random(in: 1...UInt64.max)
    @ObservationIgnored private var result: (params: [String: Double], image: Bitmap)?
    @ObservationIgnored private var worker: LatestOnly<([String: Double], Bitmap)>!
    @ObservationIgnored private var comparing = false
    var params: [String: Double] { didSet { update() } }

    init?(_ m: EditorModel, _ type: FilterType) {
        if let p = m.doc.paintProblem() { m.toast(p); return nil }
        guard let l = m.doc.active, let b = m.doc.target == .mask ? l.mask?.bitmap(.white) : l.bitmap else { return nil }
        self.type = type; layer = l; source = b; onMask = m.doc.target == .mask; params = type.defaults
        super.init(m)
        worker = LatestOnly { [weak self] r in self?.result = r; self?.show() }
        update()
    }
    override var title: String { type.label }
    private func update() { let s = source, t = type, p = params, n = seed; worker.run { (p, filtered(s, t, p, seed: n)) } }
    private func show() {
        guard !comparing, !onMask, let r = result?.image, let f = layer.frame else { return }
        let e = LiveEdit(layer: layer.id)
        e.replace = doc.selection.map { doc.mixed(source, r, $0, f) } ?? r; e.replaceX = f.x; e.replaceY = f.y
        canvas.live = e; canvas.invalidate(nil)
    }
    override func apply() {
        worker.stopped = true
        canvas.live = nil
        let done = result?.params == params ? result!.image : filtered(source, type, params, seed: seed)
        if onMask { let t = type, p = params, n = seed; doc.applyToMask(title) { filtered($0, t, p, seed: n) } } else { doc.applyToPixels(title, done) }
        canvas.invalidate(nil)
    }
    override func cancel() { worker.stopped = true; canvas.live = nil; canvas.invalidate(nil) }
    override func began(_ t: TouchPoint) { CompareTip().invalidate(reason: .actionPerformed); comparing = true; canvas.live = nil; canvas.invalidate(nil) }
    override func ended(_ t: TouchPoint) { comparing = false; show() }
    override func cancelled() { comparing = false; show() }
}

@Observable final class LiquifySession: Session {
    var tool = LiquifyField.Tool.push
    var size: Double
    var strength = 0.5
    private(set) var isEmpty = true
    @ObservationIgnored private let source: Bitmap
    @ObservationIgnored private let layer: Layer
    @ObservationIgnored private let field: LiquifyField
    @ObservationIgnored private var worker: LatestOnly<Bitmap>!
    @ObservationIgnored private var last: Pt?
    @ObservationIgnored private var timer: Timer?
    @ObservationIgnored private var steps: [LiquifyField] = []

    init?(liquify m: EditorModel) {
        if let p = m.doc.paintProblem(.pixels) { m.toast(p); return nil }
        guard let l = m.doc.active, let b = l.bitmap else { return nil }
        layer = l; source = b; field = LiquifyField(imageW: b.w, imageH: b.h); size = Double(max(m.doc.w, m.doc.h)) / 6
        super.init(m)
        worker = LatestOnly { [weak self] r in
            guard let self else { return }
            let e = LiveEdit(layer: self.layer.id)
            e.replace = r; e.replaceX = self.layer.x; e.replaceY = self.layer.y
            self.canvas.live = e; self.canvas.invalidate(nil)
        }
    }
    override var title: String { "Liquify" }
    override var overlay: Overlay { var o = Overlay(); if let p = last ?? hover { o.ring = (p, size) }; return o }
    private func stamp(_ p: Pt, _ d: Pt) {
        field.stamp(tool, x: p.x - Double(layer.x), y: p.y - Double(layer.y), dx: d.x, dy: d.y, size: size, strength: strength)
        isEmpty = false
        let f = field.copy(), s = source
        worker.run { f.apply(to: s) }
    }
    override func began(_ t: TouchPoint) {
        last = t.p
        if tool == .push { return }
        // the other tools keep working while the finger rests
        stamp(t.p, Pt(0, 0))
        timer = Timer.scheduledTimer(withTimeInterval: 1 / 40, repeats: true) { [weak self] _ in MainActor.assumeIsolated { if let self, let p = self.last { self.stamp(p, Pt(0, 0)) } } }
    }
    override func moved(_ t: [TouchPoint]) {
        guard let from = last, let to = t.last?.p else { return }
        if tool == .push {
            // short steps keep fast strokes smooth
            let n = max(1, Int(from.distance(to) / (size / 6)))
            let d = Pt((to.x - from.x) / Double(n), (to.y - from.y) / Double(n))
            for i in 1...n { stamp(Pt(from.x + d.x * Double(i), from.y + d.y * Double(i)), d) }
        }
        last = to
    }
    override func ended(_ t: TouchPoint) { timer?.invalidate(); timer = nil; last = nil }
    override func cancelled() { timer?.invalidate(); timer = nil; last = nil }
    override func apply() {
        cancelled(); worker.stopped = true; canvas.live = nil
        if !field.isIdentity { doc.applyToPixels("Liquify", field.apply(to: source)) }
        canvas.invalidate(nil)
    }
    override func cancel() { cancelled(); worker.stopped = true; canvas.live = nil; canvas.invalidate(nil) }
}

// MARK: - crop

@Observable final class CropSession: Session {
    enum Aspect: String, CaseIterable, Identifiable {
        case free = "Freeform", original = "Original", square = "Square", r43 = "4:3", r32 = "3:2", r169 = "16:9", r34 = "3:4", r23 = "2:3", r45 = "4:5", r916 = "9:16"
        var id: String { rawValue }
        func ratio(_ d: Doc) -> Double? {
            switch self {
            case .free: nil; case .original: Double(d.w) / Double(d.h); case .square: 1; case .r43: 4 / 3; case .r32: 1.5; case .r169: 16 / 9; case .r34: 3 / 4; case .r23: 2 / 3; case .r45: 4 / 5; case .r916: 9 / 16
            }
        }
    }
    var rect: CGRect
    var aspect = Aspect.free { didSet { if let r = aspect.ratio(doc) { let f = largest(r); rect = f; canvas.refreshOverlay() } } }
    var angle = 0.0 { didSet { canvas.turn = angle; rect = fitted(rect); canvas.refreshOverlay() } }
    @ObservationIgnored private var grab: (Int, CGRect, Pt)?

    override init(_ m: EditorModel) {
        rect = CGRect(x: 0, y: 0, width: m.doc.w, height: m.doc.h)
        if let s = m.doc.selection?.alphaBounds() { rect = CGRect(x: s.x, y: s.y, width: s.w, height: s.h) }
        super.init(m)
    }
    override var title: String { "Crop" }
    override var overlay: Overlay {
        var o = Overlay()
        o.keep = rect
        o.lines.addRect(rect)
        if grab != nil || angle != 0 { for i in 1...2 {
            let x = rect.minX + rect.width * CGFloat(i) / 3, y = rect.minY + rect.height * CGFloat(i) / 3
            o.lines.move(to: CGPoint(x: x, y: rect.minY)); o.lines.addLine(to: CGPoint(x: x, y: rect.maxY)); o.lines.move(to: CGPoint(x: rect.minX, y: y)); o.lines.addLine(to: CGPoint(x: rect.maxX, y: y))
        } }
        o.handles = corners(rect)
        return o
    }
    private func corners(_ r: CGRect) -> [Pt] { [Pt(r.minX, r.minY), Pt(r.maxX, r.minY), Pt(r.maxX, r.maxY), Pt(r.minX, r.maxY)] }

    /// Whether a rectangle lies inside the turned picture.
    private func inside(_ r: CGRect) -> Bool {
        let w = Double(doc.w), h = Double(doc.h), back = Affine.rotate(-angle)
        return corners(r).allSatisfy { c in let p = back.apply(Pt(c.x - w / 2, c.y - h / 2)); return abs(p.x) <= w / 2 + 0.5 && abs(p.y) <= h / 2 + 0.5 }
    }
    /// Shrinks a rectangle toward the picture's centre until it fits.
    private func fitted(_ r: CGRect) -> CGRect {
        if inside(r) { return r }
        let c = CGPoint(x: Double(doc.w) / 2, y: Double(doc.h) / 2)
        func at(_ k: CGFloat) -> CGRect { CGRect(x: c.x + (r.minX - c.x) * k, y: c.y + (r.minY - c.y) * k, width: r.width * k, height: r.height * k) }
        var lo: CGFloat = 0, hi: CGFloat = 1
        for _ in 0..<24 { let mid = (lo + hi) / 2; if inside(at(mid)) { lo = mid } else { hi = mid } }
        return at(lo)
    }
    private func largest(_ ratio: Double) -> CGRect {
        let W = Double(doc.w), H = Double(doc.h), w = min(W, H * ratio), h = w / ratio
        return fitted(CGRect(x: (W - w) / 2, y: (H - h) / 2, width: w, height: h))
    }
    override func began(_ t: TouchPoint) {
        let r = rect, p = t.p, k = min(reach, max(r.width, r.height) / 3)
        // bits: 1 left, 2 right, 4 top, 8 bottom; 15 moves all of it
        var g = 0
        if p.y > r.minY - k, p.y < r.maxY + k { if abs(p.x - r.minX) < k { g |= 1 } else if abs(p.x - r.maxX) < k { g |= 2 } }
        if p.x > r.minX - k, p.x < r.maxX + k { if abs(p.y - r.minY) < k { g |= 4 } else if abs(p.y - r.maxY) < k { g |= 8 } }
        if g == 0, r.contains(CGPoint(x: p.x, y: p.y)) { g = 15 }
        grab = g == 0 ? nil : (g, r, p)
    }
    override func moved(_ t: [TouchPoint]) {
        guard let (g, r, from) = grab, let q = t.last?.p else { return }
        let dx = q.x - from.x, dy = q.y - from.y
        var n = r
        if g == 15 {
            n.origin.x += dx; n.origin.y += dy
            if angle == 0 { n.origin.x = n.minX.clamped(0, CGFloat(doc.w) - n.width); n.origin.y = n.minY.clamped(0, CGFloat(doc.h) - n.height) }
        } else {
            var x0 = r.minX, x1 = r.maxX, y0 = r.minY, y1 = r.maxY
            if g & 1 != 0 { x0 = min(x0 + dx, x1 - 8) }; if g & 2 != 0 { x1 = max(x1 + dx, x0 + 8) }
            if g & 4 != 0 { y0 = min(y0 + dy, y1 - 8) }; if g & 8 != 0 { y1 = max(y1 + dy, y0 + 8) }
            if angle == 0 { x0 = max(0, x0); y0 = max(0, y0); x1 = min(CGFloat(doc.w), x1); y1 = min(CGFloat(doc.h), y1) }
            if let ratio = aspect.ratio(doc) {
                if g & 3 != 0 {
                    var h = (x1 - x0) / ratio
                    if angle == 0 { h = min(h, g & 4 != 0 ? y1 : g & 8 != 0 ? CGFloat(doc.h) - y0 : CGFloat(doc.h)) }
                    let w = h * ratio
                    if g & 1 != 0 { x0 = x1 - w } else { x1 = x0 + w }
                    if g & 4 != 0 { y0 = y1 - h } else if g & 8 != 0 { y1 = y0 + h } else { let c = (r.midY).clamped(h / 2, max(h / 2, CGFloat(doc.h) - h / 2)); y0 = c - h / 2; y1 = c + h / 2 }
                } else {
                    var w = (y1 - y0) * ratio
                    if angle == 0 { w = min(w, CGFloat(doc.w)) }
                    let h = w / ratio, c = (r.midX).clamped(w / 2, max(w / 2, CGFloat(doc.w) - w / 2))
                    if g & 4 != 0 { y0 = y1 - h } else { y1 = y0 + h }
                    x0 = c - w / 2; x1 = c + w / 2
                }
            }
            n = CGRect(x: x0, y: y0, width: x1 - x0, height: y1 - y0)
        }
        if angle == 0 || inside(n) { rect = n }
    }
    override func ended(_ t: TouchPoint) { grab = nil }
    override func cancelled() { grab = nil }
    /// Quarter turns and flips change the picture straight away.
    func change(_ f: (Doc) throws -> Void) {
        do { try f(doc) } catch { m.toast(error.localizedDescription) }
        angle = 0
        rect = CGRect(x: 0, y: 0, width: doc.w, height: doc.h)
        if let r = aspect.ratio(doc) { rect = largest(r) }
        canvas.refreshOverlay()
    }
    override func apply() {
        let a = angle
        canvas.turn = 0
        let x0 = Int(rect.minX.rounded()), y0 = Int(rect.minY.rounded())
        let r = IntRect(x: x0, y: y0, w: max(1, Int(rect.maxX.rounded()) - x0), h: max(1, Int(rect.maxY.rounded()) - y0))
        if a == 0, r == doc.bounds { return }
        do { try doc.crop(r, rotatedBy: a) } catch { m.toast(error.localizedDescription) }
        canvas.fit(animated: false)
    }
    override func cancel() { canvas.turn = 0 }
}

// MARK: - transform

@Observable final class TransformEdit: Session {
    @ObservationIgnored private let core: TransformSession
    @ObservationIgnored private var grab: (kind: Grab, box: TransformSession.Box, points: [Pt], from: Pt)?
    @ObservationIgnored private var queued = false
    private enum Grab { case move, rotate, corner(Int), edge(Int), point(Int) }
    var keepProportions = true
    var mode = TransformSession.Mode.free { didSet { core.setMode(mode); show() } }
    /// For the angle control; the box itself lives in the engine.
    var angle = 0.0 { didSet { if core.box.angle != angle { core.box.angle = angle; show() } } }

    override init(_ m: EditorModel) { fatalError("use make") }
    private init(_ m: EditorModel, _ c: TransformSession) { core = c; super.init(m) }
    static func make(_ m: EditorModel) throws -> TransformEdit { TransformEdit(m, try TransformSession(m.doc)) }

    override var title: String { "Transform" }
    private var knob: Pt {
        let b = core.box, r = Affine.rotate(b.angle), up = abs(b.h) / 2 + 34 / canvas.zoom
        return r.apply(Pt(0, -up)) + Pt(b.cx, b.cy)
    }
    private func middle(_ a: Pt, _ b: Pt) -> Pt { Pt((a.x + b.x) / 2, (a.y + b.y) / 2) }
    override var overlay: Overlay {
        var o = Overlay()
        func cg(_ p: Pt) -> CGPoint { CGPoint(x: p.x, y: p.y) }
        switch mode {
        case .free:
            let c = core.box.corners
            o.lines.addLines(between: (c + [c[0]]).map(cg))
            let top = middle(c[0], c[1])
            o.lines.move(to: cg(top)); o.lines.addLine(to: cg(knob))
            o.handles = c + (0..<4).map { middle(c[$0], c[($0 + 1) % 4]) } + [knob]
        case .perspective: o.lines.addLines(between: (core.quad + [core.quad[0]]).map(cg)); o.handles = core.quad
        case .warp:
            for i in 0..<4 { o.lines.addLines(between: (0..<4).map { cg(core.warp[i * 4 + $0]) }); o.lines.addLines(between: (0..<4).map { cg(core.warp[$0 * 4 + i]) }) }
            o.handles = core.warp
        }
        return o
    }
    override func began(_ t: TouchPoint) {
        func nearest(_ p: [Pt]) -> Int? { p.indices.filter { p[$0].distance(t.p) < reach }.min { p[$0].distance(t.p) < p[$1].distance(t.p) } }
        let points = mode == .warp ? core.warp : core.quad
        var kind = Grab.move
        if mode == .free {
            let c = core.box.corners
            if let i = nearest(c) { kind = .corner(i) } else if nearest([knob]) != nil { kind = .rotate } else if let i = nearest((0..<4).map { middle(c[$0], c[($0 + 1) % 4]) }) { kind = .edge(i) }
        } else if let i = nearest(points) { kind = .point(i) }
        grab = (kind, core.box, points, t.p)
    }
    override func moved(_ t: [TouchPoint]) {
        guard let g = grab, let q = t.last?.p else { return }
        let d = q - g.from
        var b = g.box
        switch g.kind {
        case .move:
            if mode == .free { b.cx += d.x; b.cy += d.y; core.box = b } else { set(g.points.map { $0 + d }) }
        case .point(let i): var p = g.points; p[i] = p[i] + d; set(p)
        case .rotate:
            var a = atan2(q.x - b.cx, -(q.y - b.cy)) * 180 / .pi
            let near = (a / 45).rounded() * 45
            if abs(a - near) < 2 { a = near }
            core.box.angle = a; angle = a
        case .corner(let i):
            // the opposite corner stays where it is
            let fixed = b.corners[(i + 2) % 4], v = Affine.rotate(-b.angle).apply(q - fixed)
            let sx = i == 1 || i == 2 ? 1.0 : -1, sy = i > 1 ? 1.0 : -1
            var w = v.x * sx, h = v.y * sy
            if keepProportions { let k = (w * g.box.w + h * g.box.h) / (g.box.w * g.box.w + g.box.h * g.box.h); w = g.box.w * k; h = g.box.h * k }
            b.w = safe(w); b.h = safe(h)
            let c = Affine.rotate(b.angle).apply(Pt(b.w * sx / 2, b.h * sy / 2)) + fixed
            b.cx = c.x; b.cy = c.y; core.box = b
        case .edge(let i):
            let c = b.corners, fixed = middle(c[(i + 2) % 4], c[(i + 3) % 4]), v = Affine.rotate(-b.angle).apply(q - fixed)
            var o = Pt(0, 0)
            if i % 2 == 0 { let s = i == 0 ? -1.0 : 1; b.h = safe(v.y * s); o.y = b.h * s / 2 } else { let s = i == 1 ? 1.0 : -1; b.w = safe(v.x * s); o.x = b.w * s / 2 }
            let n = Affine.rotate(b.angle).apply(o) + fixed
            b.cx = n.x; b.cy = n.y; core.box = b
        }
        show()
    }
    private func safe(_ v: Double) -> Double { abs(v) < 1 ? (v < 0 ? -1 : 1) : v }
    private func set(_ p: [Pt]) { if mode == .warp { core.warp = p } else { core.quad = p } }
    override func ended(_ t: TouchPoint) { grab = nil }
    override func cancelled() { if let g = grab { if mode == .free { core.box = g.box; angle = g.box.angle } else { set(g.points) }; show() }; grab = nil }

    func flip(horizontal: Bool) {
        if mode == .free { if horizontal { core.box.w *= -1 } else { core.box.h *= -1 } } else {
            let n = mode == .warp ? 4 : 2, p = mode == .warp ? core.warp : [core.quad[0], core.quad[1], core.quad[3], core.quad[2]]
            var q = p
            for i in p.indices { let x = i % n, y = i / n; q[i] = p[(horizontal ? y : n - 1 - y) * n + (horizontal ? n - 1 - x : x)] }
            set(mode == .warp ? q : [q[0], q[1], q[3], q[2]])
        }
        show()
    }
    func turnQuarter() { var a = angle + 90; if a > 180 { a -= 360 }; angle = a }

    /// Renders the preview at most once per pass of the main loop.
    private func show() {
        canvas.refreshOverlay()
        if queued { return }
        queued = true
        DispatchQueue.main.async { [weak self] in
            guard let self, self.queued else { return }
            self.queued = false
            self.canvas.live = self.core.live(); self.canvas.invalidate(nil)
        }
    }
    override func apply() { queued = false; canvas.live = nil; core.commit(); canvas.invalidate(nil) }
    override func cancel() { queued = false; canvas.live = nil; canvas.invalidate(nil) }
}

// MARK: - text

@Observable final class TextSession: Session {
    @ObservationIgnored private let layer: Layer
    @ObservationIgnored private let before: DocState
    @ObservationIgnored private let isNew: Bool
    @ObservationIgnored private var from: (Pt, TextData)?
    var data: TextData { didSet { if data != oldValue { draw() } } }

    init(_ m: EditorModel, layer l: Layer?, at p: Pt) {
        before = m.doc.capture(); isNew = l == nil
        if let l { layer = l; data = l.text ?? TextData() } else {
            var t = m.textStyle
            t.text = ""; t.color = m.fg.hex; t.x = p.x; t.y = p.y - t.size * t.lineHeight / 2
            layer = Layer(.text, name: "Text"); data = t
        }
        super.init(m)
        if isNew { layer.text = data; m.doc.add(layer) } else { m.doc.activeId = layer.id }
        m.rev += 1
    }
    override var title: String { isNew ? "Add Text" : "Edit Text" }
    private func draw() {
        layer.text = data
        if data.text.isEmpty { layer.bitmap = Bitmap(1, 1) } else { doc.renderVector(layer) }
        canvas.invalidate(nil); canvas.refreshOverlay()
    }
    override var overlay: Overlay {
        var o = Overlay()
        o.lines.addRect(data.box.insetBy(dx: -4 / canvas.zoom, dy: -4 / canvas.zoom))
        return o
    }
    override func began(_ t: TouchPoint) { from = (t.p, data) }
    override func moved(_ t: [TouchPoint]) {
        guard let (a, d) = from, let q = t.last?.p else { return }
        data.x = d.x + q.x - a.x; data.y = d.y + q.y - a.y
    }
    override func ended(_ t: TouchPoint) { from = nil }
    override func cancelled() { if let from { data = from.1 }; from = nil }
    override func apply() {
        if data.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            if isNew { doc.restore(before) } else { doc.remove(layer); doc.commit("Delete Text", since: before) }
            return
        }
        m.textStyle = data
        if isNew || layer.name == "Text" { layer.name = String(data.text.split(separator: "\n").first?.prefix(24) ?? "Text") }
        doc.commit(title, since: before)
    }
    override func cancel() { doc.restore(before) }
}
