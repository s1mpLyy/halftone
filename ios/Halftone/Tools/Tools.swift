import HalftoneCore
import SwiftUI

/// Something that takes touches on the canvas: a tool, or an edit with its own controls.
@MainActor class CanvasHandler {
    unowned let m: EditorModel
    /// Where a pointer or hovering pencil is.
    var hover: Pt?
    init(_ m: EditorModel) { self.m = m }
    var doc: Doc { m.doc }
    var canvas: CanvasView { m.canvas }
    var overlay: Overlay { Overlay() }
    func began(_ t: TouchPoint) {}
    func moved(_ t: [TouchPoint]) {}
    func ended(_ t: TouchPoint) {}
    func cancelled() {}
    /// The tool is being put away.
    func leave() {}
    /// How close a touch must be to grab something, in document pixels.
    var reach: Double { 26 / canvas.zoom }
}

@MainActor func makeTool(_ id: ToolID, _ m: EditorModel) -> CanvasHandler {
    switch id {
    case .move: MoveTool(m)
    case .marquee, .ellipse, .objectSelect: BoxSelectTool(m, id)
    case .lasso: LassoTool(m)
    case .polygonLasso: PolygonLassoTool(m)
    case .wand: WandTool(m)
    case .brush, .pencil, .eraser, .spotHeal, .heal, .clone: StrokeTool(m, id)
    case .blur, .sharpen, .smudge, .dodge, .burn: DirectTool(m, id)
    case .gradient: GradientTool(m)
    case .bucket: BucketTool(m)
    case .text: TextTool(m)
    case .rectShape, .ellipseShape, .polygonShape, .lineShape: ShapeTool(m, id)
    case .pen: PenTool(m)
    case .eyedropper: EyedropperTool(m)
    case .hand: CanvasHandler(m)
    }
}

// MARK: - painting

class BrushHandler: CanvasHandler {
    let id: ToolID
    var last: Pt?
    init(_ m: EditorModel, _ id: ToolID) { self.id = id; super.init(m) }
    var settings: BrushSettings { m.brush(id) }
    override var overlay: Overlay {
        var o = Overlay()
        if let p = last ?? hover { o.ring = (p, settings.size) }
        return o
    }
}

final class StrokeTool: BrushHandler {
    private var stroke: BufferStroke?
    private var source: Pt?, offset: Pt?
    private var copies: Bool { id == .clone || id == .heal }

    override var overlay: Overlay {
        var o = super.overlay
        if copies, let source { o.source = last.flatMap { p in offset.map { p + $0 } } ?? source }
        return o
    }
    override func began(_ t: TouchPoint) {
        if copies, m.settingSource { source = t.p; offset = nil; m.settingSource = false; return }
        if copies, source == nil { m.toast("Tap Set Source, then tap where to copy from"); return }
        if let p = doc.paintProblem(id == .heal || id == .spotHeal ? .pixels : nil) { m.toast(p); return }
        guard let l = doc.active else { return }
        let light = m.fg.luminance >= 128, onMask = doc.target == .mask && id != .heal && id != .spotHeal
        var op = LiveEdit.Op.paint, paint = BufferStroke.Paint.color(m.fg)
        switch id {
        // on a mask, light colours reveal and dark ones hide
        case .brush, .pencil: if onMask { op = light ? .paint : .erase }
        case .eraser: op = onMask ? .paint : .erase
        case .spotHeal: paint = .color(RGB(255, 90, 60))
        default:
            if offset == nil || !m.aligned { offset = Pt((source!.x - t.p.x).rounded(), (source!.y - t.p.y).rounded()) }
            canvas.finish()
            paint = .clone(m.sampleAll ? canvas.picture.copy() : doc.renderAlone(l), dx: Int(offset!.x), dy: Int(offset!.y))
        }
        var s = settings
        if id == .spotHeal { s.opacity = 0.5 } // only marks the area until the finger lifts
        stroke = BufferStroke(doc: doc, layer: l, target: onMask ? .mask : .pixels, settings: s, paint: paint, op: op, aliased: id == .pencil)
        canvas.live = stroke!.live
        add(t)
    }
    private func add(_ t: TouchPoint) {
        last = t.p
        if let r = stroke?.add(t.stroke) { canvas.invalidate(r) }
    }
    override func moved(_ t: [TouchPoint]) { if stroke != nil { t.forEach(add) } }
    override func ended(_ t: TouchPoint) {
        last = nil
        guard let s = stroke else { return }
        stroke = nil; canvas.live = nil
        if id == .heal || id == .spotHeal { s.commitHeal(doc, id.label, spot: id == .spotHeal) } else { s.commit(doc, id.label, background: m.bg) }
        canvas.invalidate(s.dirty)
    }
    override func cancelled() {
        let r = stroke?.dirty
        last = nil; stroke = nil; canvas.live = nil
        if let r { canvas.invalidate(r) }
    }
}

final class DirectTool: BrushHandler {
    private var stroke: DirectStroke?, touched: IntRect?
    override func began(_ t: TouchPoint) {
        if let p = doc.paintProblem(.pixels) { m.toast(p); return }
        let e: DirectStroke.Effect = switch id { case .blur: .blur; case .sharpen: .sharpen; case .smudge: .smudge; case .burn: .burn(m.toneRange); default: .dodge(m.toneRange) }
        stroke = DirectStroke(doc: doc, layer: doc.active!, effect: e, settings: settings, strength: m.strength(id))
        add(t)
    }
    private func add(_ t: TouchPoint) {
        last = t.p
        if let r = stroke?.add(t.stroke) { touched = r.union(touched); canvas.invalidate(r) }
    }
    override func moved(_ t: [TouchPoint]) { if stroke != nil { t.forEach(add) } }
    override func ended(_ t: TouchPoint) { last = nil; stroke?.commit(id.label); stroke = nil; touched = nil }
    override func cancelled() { last = nil; stroke?.cancel(); stroke = nil; if let touched { canvas.invalidate(touched) }; touched = nil }
}

final class GradientTool: CanvasHandler {
    private var a: Pt?, b: Pt?
    override var overlay: Overlay {
        var o = Overlay()
        if let a, let b { o.lines.move(to: CGPoint(x: a.x, y: a.y)); o.lines.addLine(to: CGPoint(x: b.x, y: b.y)); o.handles = [a, b] }
        return o
    }
    override func began(_ t: TouchPoint) { if let p = doc.paintProblem() { m.toast(p) } else { a = t.p; b = t.p } }
    override func moved(_ t: [TouchPoint]) { if a != nil { b = t.last!.p } }
    override func ended(_ t: TouchPoint) {
        defer { a = nil; b = nil }
        guard let a, a.distance(t.p) > 2 else { return }
        let g = GradientFill.draw(w: doc.w, h: doc.h, from: a, to: t.p, style: m.gradientStyle, colors: m.gradientColors, reverse: m.gradientReverse, fg: m.fg, bg: m.bg)
        doc.paint(g, "Gradient", opacity: m.fillOpacity, hideOnMask: m.fg.luminance < 128)
    }
    override func cancelled() { a = nil; b = nil }
}

final class BucketTool: CanvasHandler {
    override func ended(_ t: TouchPoint) {
        if let p = doc.paintProblem() { m.toast(p); return }
        doc.bucket(x: Int(t.p.x.rounded(.down)), y: Int(t.p.y.rounded(.down)), m.fg, tolerance: m.tolerance, contiguous: m.contiguous, allLayers: m.sampleAll, opacity: m.fillOpacity)
    }
}

final class EyedropperTool: CanvasHandler {
    private var at: Pt?
    override var overlay: Overlay { var o = Overlay(); if let at { o.ring = (at, 40 / canvas.zoom) }; return o }
    private func pick(_ t: TouchPoint) {
        at = t.p
        if let c = doc.pick(Int(t.p.x.rounded(.down)), Int(t.p.y.rounded(.down)), size: 3, in: canvas.picture) { if m.pickBackground { m.bg = c } else { m.fg = c } }
    }
    override func began(_ t: TouchPoint) { canvas.finish(); pick(t) }
    override func moved(_ t: [TouchPoint]) { pick(t.last!) }
    override func ended(_ t: TouchPoint) { at = nil }
    override func cancelled() { at = nil }
}

// MARK: - moving

final class MoveTool: CanvasHandler {
    private var start: Pt?, before: DocState?, done = (0, 0), piece: TransformSession?
    override func began(_ t: TouchPoint) {
        if m.autoSelect, doc.selection == nil, let l = m.layer(at: t.p) { doc.activeId = l.id; m.rev += 1 }
        guard let l = doc.active else { return m.toast("Select a layer first") }
        if l.locked { return m.toast("This layer is locked") }
        if l.kind == .adjustment { return m.toast("Adjustment layers have nothing to move") }
        // with a selection, only the selected pixels move
        if doc.selection != nil, l.kind == .raster { do { piece = try TransformSession(doc) } catch { return m.toast(error.localizedDescription) } }
        start = t.p; before = doc.capture(); done = (0, 0)
    }
    override func moved(_ t: [TouchPoint]) {
        guard let start, let l = doc.active else { return }
        let d = t.last!.p - start, n = (Int(d.x.rounded()), Int(d.y.rounded()))
        if n == done { return }
        if let piece {
            piece.box.cx += Double(n.0 - done.0); piece.box.cy += Double(n.1 - done.1)
            canvas.live = piece.live(); canvas.invalidate(nil)
        } else { doc.shift(l, n.0 - done.0, n.1 - done.1); canvas.invalidate(nil) }
        done = n
    }
    override func ended(_ t: TouchPoint) {
        guard start != nil, let before else { return }
        canvas.live = nil
        if done != (0, 0) { if let piece { piece.commit() } else { doc.commit("Move", since: before) } }
        start = nil; piece = nil; self.before = nil
    }
    override func cancelled() {
        canvas.live = nil
        if start != nil, done != (0, 0) { if piece == nil, let before { doc.restore(before) } else { canvas.invalidate(nil) } }
        start = nil; piece = nil; before = nil
    }
}

// MARK: - selecting

final class BoxSelectTool: CanvasHandler {
    let id: ToolID
    private var a: Pt?, b: Pt?
    init(_ m: EditorModel, _ id: ToolID) { self.id = id; super.init(m) }
    private var rect: CGRect? {
        guard let a, let b else { return nil }
        let r = CGRect(x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y).standardized
        let x0 = r.minX.rounded(), y0 = r.minY.rounded()
        return CGRect(x: x0, y: y0, width: r.maxX.rounded() - x0, height: r.maxY.rounded() - y0)
    }
    override var overlay: Overlay { var o = Overlay(); if let r = rect { if id == .ellipse { o.lines.addEllipse(in: r) } else { o.lines.addRect(r) } }; return o }
    override func began(_ t: TouchPoint) { a = t.p; b = t.p }
    override func moved(_ t: [TouchPoint]) { b = t.last!.p }
    override func cancelled() { a = nil; b = nil }
    override func ended(_ t: TouchPoint) {
        b = t.p
        let r = rect
        a = nil; b = nil
        guard let r, r.width >= 1, r.height >= 1, max(r.width, r.height) * canvas.zoom > 6 else { if m.selectionMode == .new { doc.select(nil, "Deselect") }; return }
        if id == .objectSelect { m.selectSubject(in: IntRect(covering: r.minX, r.minY, r.width, r.height)); return }
        m.select(Mask(doc.w, doc.h, path: id == .ellipse ? CGPath(ellipseIn: r, transform: nil) : CGPath(rect: r, transform: nil)), id.label)
    }
}

final class LassoTool: CanvasHandler {
    private var points: [CGPoint] = []
    override var overlay: Overlay { var o = Overlay(); if points.count > 1 { o.lines.addLines(between: points) }; return o }
    override func began(_ t: TouchPoint) { points = [CGPoint(x: t.p.x, y: t.p.y)] }
    override func moved(_ t: [TouchPoint]) { points += t.map { CGPoint(x: $0.p.x, y: $0.p.y) } }
    override func cancelled() { points = [] }
    override func ended(_ t: TouchPoint) {
        let p = points
        points = []
        guard p.count > 2 else { if m.selectionMode == .new { doc.select(nil, "Deselect") }; return }
        let path = CGMutablePath(); path.addLines(between: p); path.closeSubpath()
        m.select(Mask(doc.w, doc.h, path: path), "Lasso")
    }
}

final class PolygonLassoTool: CanvasHandler {
    private var points: [Pt] = []
    override var overlay: Overlay {
        var o = Overlay()
        if points.count > 1 { o.lines.addLines(between: points.map { CGPoint(x: $0.x, y: $0.y) }) }
        o.handles = points
        return o
    }
    private var before = [Pt]()
    override func began(_ t: TouchPoint) {
        before = points
        if points.count > 2, points[0].distance(t.p) < reach { return close() }
        points.append(t.p); m.pathOpen = points.count > 2
    }
    override func moved(_ t: [TouchPoint]) { if !points.isEmpty { points[points.count - 1] = t.last!.p } }
    override func cancelled() { points = before }
    override func leave() { points = []; m.pathOpen = false }
    func close() {
        let p = points
        leave()
        guard p.count > 2 else { return }
        let path = CGMutablePath(); path.addLines(between: p.map { CGPoint(x: $0.x, y: $0.y) }); path.closeSubpath()
        m.select(Mask(doc.w, doc.h, path: path), "Polygon Lasso")
    }
}

final class WandTool: CanvasHandler {
    override func ended(_ t: TouchPoint) {
        let x = Int(t.p.x.rounded(.down)), y = Int(t.p.y.rounded(.down))
        guard doc.bounds.contains(x, y) else { if m.selectionMode == .new { doc.select(nil, "Deselect") }; return }
        canvas.finish()
        guard let src = m.sampleAll ? canvas.picture : doc.active.map({ doc.renderAlone($0) }) else { return }
        m.select(Select.wand(src, x: x, y: y, tolerance: m.tolerance, contiguous: m.contiguous), "Magic Wand")
    }
}

// MARK: - text and shapes

final class TextTool: CanvasHandler {
    override func ended(_ t: TouchPoint) {
        // the topmost text under the finger, or a new one
        let hit = doc.all.reversed().first { l in l.kind == .text && doc.isVisible(l) && !l.locked && (l.text?.box.insetBy(dx: -reach / 2, dy: -reach / 2).contains(CGPoint(x: t.p.x, y: t.p.y)) ?? false) }
        m.begin(TextSession(m, layer: hit, at: t.p))
    }
}

final class ShapeTool: CanvasHandler {
    let id: ToolID
    private var start: Pt?, layer: Layer?, before: DocState?
    init(_ m: EditorModel, _ id: ToolID) { self.id = id; super.init(m) }
    override func began(_ t: TouchPoint) { start = t.p; before = doc.capture() }
    override func moved(_ t: [TouchPoint]) {
        guard let start, let q = t.last?.p else { return }
        if layer == nil {
            let l = Layer(.shape, name: doc.nextName(id.label, .shape))
            layer = l; doc.add(l)
        }
        var s = ShapeData([.ellipseShape: .ellipse, .polygonShape: .polygon, .lineShape: .line][id] ?? .rect)
        var w = q.x - start.x, h = q.y - start.y
        if m.shapeSquare {
            if s.kind == .line { // to the nearest 45 degrees
                let a = (atan2(h, w) / (.pi / 4)).rounded() * .pi / 4, d = hypot(w, h)
                w = cos(a) * d; h = sin(a) * d
            } else { let k = max(abs(w), abs(h)); w = w < 0 ? -k : k; h = h < 0 ? -k : k }
        }
        if s.kind == .line { s.x = start.x; s.y = start.y; s.w = w; s.h = h } else { s.x = min(start.x, start.x + w); s.y = min(start.y, start.y + h); s.w = abs(w); s.h = abs(h) }
        s.sides = m.shapeSides; s.radius = m.shapeRadius
        m.paintShape(&s)
        layer!.shape = s
        doc.renderVector(layer!)
        canvas.invalidate(nil)
    }
    override func ended(_ t: TouchPoint) {
        if layer != nil, let before { doc.commit(id.label, since: before) }
        layer = nil; start = nil; before = nil
    }
    override func cancelled() { if layer != nil, let before { doc.restore(before) }; layer = nil; start = nil; before = nil }
}

final class PenTool: CanvasHandler {
    private var points: [PathPoint] = [], before: [PathPoint] = []
    private var shape: ShapeData { var s = ShapeData(.path); s.points = points; return s }
    override var overlay: Overlay {
        var o = Overlay()
        if points.count > 1 { o.lines.addPath(shape.path) }
        if let p = points.last, p.ox != p.x || p.oy != p.y { o.lines.move(to: CGPoint(x: p.ix, y: p.iy)); o.lines.addLine(to: CGPoint(x: p.ox, y: p.oy)) }
        o.handles = points.map { Pt($0.x, $0.y) }
        return o
    }
    override func began(_ t: TouchPoint) {
        before = points
        if points.count > 2, Pt(points[0].x, points[0].y).distance(t.p) < reach { return finish(closed: true) }
        points.append(PathPoint(x: t.p.x, y: t.p.y)); m.pathOpen = points.count > 1
    }
    override func moved(_ t: [TouchPoint]) {
        guard var p = points.last, let q = t.last?.p, Pt(p.x, p.y).distance(q) > reach / 3 else { return }
        p.ox = q.x; p.oy = q.y; p.ix = 2 * p.x - q.x; p.iy = 2 * p.y - q.y
        points[points.count - 1] = p
    }
    override func cancelled() { points = before }
    override func leave() { finish(closed: false) }
    func finish(closed: Bool) {
        var s = shape
        points = []; m.pathOpen = false
        guard s.points.count > 1 else { return }
        s.closed = closed
        m.paintShape(&s)
        if !closed, s.stroke == nil { s.stroke = m.fg.hex; s.fill = nil }
        doc.transact("Pen") {
            let l = Layer(.shape, name: doc.nextName("Path", .shape))
            l.shape = s; doc.renderVector(l); doc.add(l)
        }
    }
}
