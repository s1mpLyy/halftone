import HalftoneCore
import UIKit

/// One position of a finger, pencil or pointer.
struct TouchPoint {
    /// In document pixels.
    var p: Pt
    /// In view points.
    var view: CGPoint
    var pressure = 1.0
    var stroke: StrokePoint { StrokePoint(p.x, p.y, pressure: pressure) }
}

/// What a tool draws over the picture, in document coordinates.
struct Overlay {
    var lines = CGMutablePath()
    var handles: [Pt] = []
    /// Everything outside this is dimmed.
    var keep: CGRect?
    /// A circle showing the brush.
    var ring: (at: Pt, size: Double)?
    /// The place clone and healing copy from.
    var source: Pt?
}

/// Shows the document, pans and zooms it, and passes touches to the current tool.
///
/// The picture is a grid of layers, so panning and zooming need no redrawing and an edit only uploads the tiles it touches.
/// Large updates are spread over several frames, visible tiles first.
final class CanvasView: UIView {
    unowned let model: EditorModel
    private var doc: Doc { model.doc }

    /// A stroke or preview that isn't part of the document yet.
    var live: LiveEdit?
    /// The rendered document. Call `finish()` first to be sure it is up to date.
    private(set) var picture = Bitmap(1, 1)
    /// Points per document pixel, and where the document's corner is.
    private(set) var zoom: CGFloat = 1
    private var origin = CGPoint.zero
    /// Turns the picture around its centre while it is being straightened.
    var turn = 0.0 { didSet { layoutPicture() } }
    /// Space at the bottom covered by controls.
    var bottomInset: CGFloat = 0 { didSet { if oldValue != bottomInset, isFitted { fit(animated: window != nil) } } }
    /// Space on the trailing side covered by controls.
    var trailingInset: CGFloat = 0 { didSet { if oldValue != trailingInset, isFitted { fit(animated: window != nil) } } }
    /// Space at the bottom covered by a sheet.
    var sheetInset: CGFloat = 0 { didSet { if oldValue != sheetInset, isFitted { fit(animated: window != nil) } } }
    private var isFitted = true

    private static let tileSize = 512
    private let checker = CALayer(), sheet = CALayer()
    private var tiles: [CALayer] = [], stale: [IntRect?] = [], columns = 0, cursor = 0
    private var link: CADisplayLink?
    private let antsBack = CAShapeLayer(), antsFront = CAShapeLayer(), guides = CAShapeLayer(), grid = CAShapeLayer()
    private let shade = CAShapeLayer(), lineBack = CAShapeLayer(), lineFront = CAShapeLayer(), handles = CAShapeLayer(), ring = CAShapeLayer(), ringBack = CAShapeLayer()
    private var outline: CGPath?, outlineOf: Mask?

    init(model: EditorModel) {
        self.model = model
        super.init(frame: CGRect(x: 0, y: 0, width: 400, height: 700))
        backgroundColor = UIColor(white: 0.07, alpha: 1)
        isMultipleTouchEnabled = true
        clipsToBounds = true
        checker.backgroundColor = UIColor(patternImage: Self.checkerboard).cgColor
        layer.addSublayer(checker)
        sheet.anchorPoint = .zero
        layer.addSublayer(sheet)
        for l in [grid, guides, shade, antsBack, antsFront, lineBack, lineFront, handles, ringBack, ring] { l.fillColor = nil; l.lineWidth = 1; layer.addSublayer(l) }
        grid.strokeColor = UIColor.white.withAlphaComponent(0.25).cgColor; grid.lineWidth = 0.5
        guides.strokeColor = UIColor.systemCyan.cgColor
        shade.fillColor = UIColor.black.withAlphaComponent(0.6).cgColor; shade.fillRule = .evenOdd
        antsBack.strokeColor = UIColor.white.cgColor
        antsFront.strokeColor = UIColor.black.cgColor; antsFront.lineDashPattern = [4, 4]
        lineBack.strokeColor = UIColor.black.withAlphaComponent(0.5).cgColor; lineBack.lineWidth = 3
        lineFront.strokeColor = UIColor.white.cgColor; lineFront.lineWidth = 1.5
        handles.fillColor = UIColor.white.cgColor; handles.strokeColor = UIColor(named: "AccentColor")?.cgColor; handles.lineWidth = 2
        ringBack.strokeColor = UIColor.black.withAlphaComponent(0.6).cgColor; ringBack.lineWidth = 2.5
        ring.strokeColor = UIColor.white.cgColor

        let scroll = UIPanGestureRecognizer(target: self, action: #selector(scrolled)); scroll.allowedScrollTypesMask = .all; scroll.allowedTouchTypes = []
        let pinch = UIPinchGestureRecognizer(target: self, action: #selector(pinched)); pinch.allowedTouchTypes = []
        let hover = UIHoverGestureRecognizer(target: self, action: #selector(hovered))
        for g in [scroll, pinch, hover] { addGestureRecognizer(g) }
        NotificationCenter.default.addObserver(self, selector: #selector(refreshAnts), name: UIAccessibility.reduceMotionStatusDidChangeNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(refreshAnts), name: UIApplication.willEnterForegroundNotification, object: nil)
        isAccessibilityElement = true
        accessibilityLabel = "Canvas"
        accessibilityIdentifier = "canvas"
        accessibilityTraits = [.image, .allowsDirectInteraction]
        reload()
    }
    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    private static let checkerboard = UIGraphicsImageRenderer(size: CGSize(width: 16, height: 16)).image { c in
        UIColor(white: 0.82, alpha: 1).setFill(); c.fill(CGRect(x: 0, y: 0, width: 16, height: 16))
        UIColor(white: 0.96, alpha: 1).setFill(); c.fill(CGRect(x: 0, y: 0, width: 8, height: 8)); c.fill(CGRect(x: 8, y: 8, width: 8, height: 8))
    }

    // MARK: rendering

    /// Rebuilds the tiles for the document's size and redraws everything.
    func reload() {
        let s = Self.tileSize
        if picture.w != doc.w || picture.h != doc.h || tiles.isEmpty {
            picture = Bitmap(doc.w, doc.h)
            tiles.forEach { $0.removeFromSuperlayer() }
            columns = (doc.w + s - 1) / s
            tiles = (0..<(columns * ((doc.h + s - 1) / s))).map { i in
                let l = CALayer(), r = tileRect(i)
                l.anchorPoint = .zero; l.frame = CGRect(x: r.x, y: r.y, width: r.w, height: r.h)
                l.minificationFilter = .trilinear; l.contentsGravity = .resize
                l.actions = ["contents": NSNull()]
                sheet.addSublayer(l)
                return l
            }
            stale = Array(repeating: nil, count: tiles.count)
            fit()
        }
        invalidate(nil)
    }
    private func tileRect(_ i: Int) -> IntRect {
        let s = Self.tileSize, x = i % columns * s, y = i / columns * s
        return IntRect(x: x, y: y, w: min(s, doc.w - x), h: min(s, doc.h - y))
    }

    /// Marks an area (or everything) as changed; it is redrawn in the next frames.
    func invalidate(_ r: IntRect?) {
        guard picture.w == doc.w, picture.h == doc.h else { reload(); return }
        guard let r = r == nil ? doc.bounds : r!.intersection(doc.bounds) else { return }
        let s = Self.tileSize
        for ty in (r.y / s)...((r.maxY - 1) / s) { for tx in (r.x / s)...((r.maxX - 1) / s) {
            let i = ty * columns + tx
            if let a = r.intersection(tileRect(i)) { stale[i] = a.union(stale[i]) }
        } }
        if link == nil {
            link = CADisplayLink(target: Ticker { [weak self] in self?.tick() }, selector: #selector(Ticker.fire))
            link!.add(to: .main, forMode: .common)
        }
    }
    private func tick() {
        guard tiles.count == stale.count else { return }
        let end = CACurrentMediaTime() + 0.012, seen = visibleArea
        // go round the tiles so that all of them get their turn while something keeps changing
        for onlyVisible in [true, false] {
            for k in 0..<tiles.count {
                let i = (cursor + k) % tiles.count
                if stale[i] == nil || (onlyVisible && seen?.intersection(tileRect(i)) == nil) { continue }
                draw(i)
                if CACurrentMediaTime() > end { cursor = (i + 1) % tiles.count; return }
            }
        }
        link?.invalidate(); link = nil
        model.pictureSettled()
    }
    private func draw(_ i: Int) {
        guard let r = stale[i] else { return }
        stale[i] = nil
        doc.render(into: picture, region: r, RenderOptions(live: live))
        tiles[i].contents = picture.crop(tileRect(i)).sharedImage
    }
    /// Draws whatever is still waiting.
    func finish() { for i in tiles.indices where stale[i] != nil { draw(i) } }

    private var visibleArea: IntRect? {
        let a = toDoc(.zero), b = toDoc(CGPoint(x: bounds.maxX, y: bounds.maxY))
        return IntRect(covering: a.x, a.y, b.x - a.x, b.y - a.y).intersection(doc.bounds)
    }

    // MARK: position

    func toDoc(_ p: CGPoint) -> Pt { Pt((p.x - origin.x) / zoom, (p.y - origin.y) / zoom) }
    func toView(_ p: Pt) -> CGPoint { CGPoint(x: p.x * zoom + origin.x, y: p.y * zoom + origin.y) }
    private var matrix: CGAffineTransform { CGAffineTransform(a: zoom, b: 0, c: 0, d: zoom, tx: origin.x, ty: origin.y) }

    private var free: CGRect {
        let i = safeAreaInsets
        return bounds.inset(by: UIEdgeInsets(top: i.top + 8, left: i.left + model.sideInset + 12, bottom: max(i.bottom, bottomInset, sheetInset) + 12, right: i.right + trailingInset + 12))
    }
    /// Shows the whole document between the controls.
    func fit(animated: Bool = false) {
        let f = free
        guard f.width > 20, f.height > 20 else { return }
        let z = min(f.width / CGFloat(doc.w), f.height / CGFloat(doc.h), 8)
        place(z, CGPoint(x: f.midX - CGFloat(doc.w) * z / 2, y: f.midY - CGFloat(doc.h) * z / 2), animated: animated)
        isFitted = true
    }
    /// Fits again after the space for the picture changed, unless the person has zoomed.
    func refit() { if isFitted { fit(animated: window != nil) } }
    /// One document pixel per screen pixel.
    func actualSize() { zoomTo(1 / max(1, traitCollection.displayScale), at: CGPoint(x: free.midX, y: free.midY), animated: true) }
    func zoomBy(_ k: CGFloat) { zoomTo(zoom * k, at: CGPoint(x: free.midX, y: free.midY), animated: true) }
    private func zoomTo(_ z: CGFloat, at c: CGPoint, animated: Bool = false) {
        let z = z.clamped(min(0.02, zoom), 64), k = z / zoom
        place(z, CGPoint(x: c.x - (c.x - origin.x) * k, y: c.y - (c.y - origin.y) * k), animated: animated)
    }
    private func place(_ z: CGFloat, _ o: CGPoint, animated: Bool = false) {
        // keep part of the picture on screen
        let f = free, w = CGFloat(doc.w) * z, h = CGFloat(doc.h) * z, m: CGFloat = 60
        zoom = z; isFitted = false
        origin = f.width > 20 ? CGPoint(x: o.x.clamped(f.minX + m - w, max(f.minX + m - w, f.maxX - m)), y: o.y.clamped(f.minY + m - h, max(f.minY + m - h, f.maxY - m))) : o
        layoutPicture(animated: animated && !UIAccessibility.isReduceMotionEnabled)
        model.zoomPercent = Int((zoom * max(1, traitCollection.displayScale) * 100).rounded())
    }
    override func layoutSubviews() {
        super.layoutSubviews()
        if isFitted { fit() } else { layoutPicture() }
    }
    override func safeAreaInsetsDidChange() { super.safeAreaInsetsDidChange(); if isFitted { fit() } }

    private func layoutPicture(animated: Bool = false) {
        CATransaction.begin()
        if animated { CATransaction.setAnimationDuration(0.25) } else { CATransaction.setDisableActions(true) }
        var m = matrix
        if turn != 0 {
            let cx = CGFloat(doc.w) / 2, cy = CGFloat(doc.h) / 2
            m = CGAffineTransform(translationX: -cx, y: -cy).concatenating(CGAffineTransform(rotationAngle: turn * .pi / 180)).concatenating(CGAffineTransform(translationX: cx, y: cy)).concatenating(matrix)
        }
        sheet.position = .zero
        sheet.setAffineTransform(m)
        let mag: CALayerContentsFilter = zoom * max(1, traitCollection.displayScale) >= 2 ? .nearest : .linear
        for t in tiles where t.magnificationFilter != mag { t.magnificationFilter = mag }
        checker.isHidden = turn != 0
        checker.frame = CGRect(x: origin.x, y: origin.y, width: CGFloat(doc.w) * zoom, height: CGFloat(doc.h) * zoom)
        CATransaction.commit()
        refreshOverlay()
    }

    // MARK: overlay

    /// Redraws the selection, guides and the tool's own marks.
    func refreshOverlay() {
        CATransaction.begin(); CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        if outlineOf !== doc.selection {
            outlineOf = doc.selection
            outline = doc.selection.map { m in
                let p = CGMutablePath()
                for (a, b) in Select.outline(m) { p.move(to: CGPoint(x: a.x, y: a.y)); p.addLine(to: CGPoint(x: b.x, y: b.y)) }
                return p
            }
            refreshAnts()
        }
        func shown(_ p: CGPath?) -> CGPath? { var m = matrix; return p?.copy(using: &m) }
        let ants = shown(outline)
        antsBack.path = ants; antsFront.path = ants
        let area = CGRect(x: origin.x, y: origin.y, width: CGFloat(doc.w) * zoom, height: CGFloat(doc.h) * zoom)

        let g = CGMutablePath()
        if model.showGuides {
            for y in doc.guidesH { let v = toView(Pt(0, y)).y; g.move(to: CGPoint(x: 0, y: v)); g.addLine(to: CGPoint(x: bounds.maxX, y: v)) }
            for x in doc.guidesV { let v = toView(Pt(x, 0)).x; g.move(to: CGPoint(x: v, y: 0)); g.addLine(to: CGPoint(x: v, y: bounds.maxY)) }
        }
        guides.path = g
        let gr = CGMutablePath(), step = CGFloat(model.gridSize) * zoom
        if model.showGrid, step >= 4 {
            for x in stride(from: area.minX, through: area.maxX, by: step) where x >= 0 && x <= bounds.maxX { gr.move(to: CGPoint(x: x, y: max(0, area.minY))); gr.addLine(to: CGPoint(x: x, y: min(bounds.maxY, area.maxY))) }
            for y in stride(from: area.minY, through: area.maxY, by: step) where y >= 0 && y <= bounds.maxY { gr.move(to: CGPoint(x: max(0, area.minX), y: y)); gr.addLine(to: CGPoint(x: min(bounds.maxX, area.maxX), y: y)) }
        }
        grid.path = gr

        let o = model.handler.overlay
        let line = shown(o.lines)
        lineBack.path = line; lineFront.path = line
        let h = CGMutablePath()
        for p in o.handles { let v = toView(p); h.addEllipse(in: CGRect(x: v.x - 7, y: v.y - 7, width: 14, height: 14)) }
        handles.path = h
        if let k = o.keep { let s = CGMutablePath(); s.addRect(bounds); s.addRect(k.applying(matrix)); shade.path = s } else { shade.path = nil }
        let c = CGMutablePath()
        if let r = o.ring { let v = toView(r.at), s = max(2, r.size * zoom); c.addEllipse(in: CGRect(x: v.x - s / 2, y: v.y - s / 2, width: s, height: s)) }
        if let s = o.source { let v = toView(s); c.move(to: CGPoint(x: v.x - 9, y: v.y)); c.addLine(to: CGPoint(x: v.x + 9, y: v.y)); c.move(to: CGPoint(x: v.x, y: v.y - 9)); c.addLine(to: CGPoint(x: v.x, y: v.y + 9)) }
        ringBack.path = c; ring.path = c
    }
    @objc private func refreshAnts() {
        antsFront.removeAllAnimations()
        guard outline != nil, !UIAccessibility.isReduceMotionEnabled else { return }
        let a = CABasicAnimation(keyPath: "lineDashPhase"); a.fromValue = 0; a.toValue = 8; a.duration = 0.5; a.repeatCount = .infinity
        antsFront.add(a, forKey: "march")
    }

    // MARK: touches

    /// A lone finger waits a moment before the tool starts, so a pinch never leaves a mark.
    private enum Mode { case idle, waiting, tool, moving, ignoring }
    private var mode = Mode.idle
    private var toolTouch: UITouch?, waiting: [TouchPoint] = [], waitTimer: Timer?
    private var fingers: [UITouch] = [], lastCentre = CGPoint.zero, lastSpread: CGFloat = 0
    private var began = 0.0, fingerCount = 0, travelled: CGFloat = 0
    private var usedPencil = false

    private func point(_ t: UITouch) -> TouchPoint {
        let v = t.preciseLocation(in: self)
        return TouchPoint(p: toDoc(v), view: v, pressure: t.type == .pencil && t.maximumPossibleForce > 0 ? Double(t.force / t.maximumPossibleForce * 1.6).clamped(0.05, 1) : 1)
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        for t in touches {
            if mode == .tool, toolTouch?.type == .pencil { continue } // a resting palm
            if mode == .idle {
                began = t.timestamp; fingerCount = 0; travelled = 0
                if t.type == .pencil || t.type == .indirectPointer {
                    if t.type == .pencil { usedPencil = true }
                    toolTouch = t; startTool([point(t)]); continue
                }
                fingers = [t]; fingerCount = 1
                if model.fingerPans || (usedPencil && UIPencilInteraction.prefersPencilOnlyDrawing) { startMoving(); continue }
                toolTouch = t; waiting = [point(t)]; mode = .waiting
                waitTimer = Timer.scheduledTimer(withTimeInterval: 0.09, repeats: false) { [weak self] _ in MainActor.assumeIsolated { self?.stopWaiting() } }
                continue
            }
            if t.type == .pencil { continue }
            fingers.append(t); fingerCount = max(fingerCount, fingers.count)
            if mode == .tool, t.timestamp - began < 0.35 { model.handler.cancelled(); toolTouch = nil; startMoving() } else if mode == .waiting || mode == .moving { startMoving() }
        }
    }
    private func stopWaiting() {
        waitTimer?.invalidate(); waitTimer = nil
        if mode == .waiting { startTool(waiting) }
    }
    private func startTool(_ points: [TouchPoint]) {
        mode = .tool
        model.handler.began(points[0])
        if points.count > 1 { model.handler.moved(Array(points.dropFirst())) }
        refreshOverlay()
    }
    private func startMoving() {
        waitTimer?.invalidate(); waitTimer = nil
        mode = .moving; toolTouch = nil; waiting = []
        (lastCentre, lastSpread) = spread()
    }
    private func spread() -> (CGPoint, CGFloat) {
        let p = fingers.prefix(2).map { $0.location(in: self) }
        guard p.count > 1 else { return (p.first ?? .zero, 0) }
        return (CGPoint(x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2), hypot(p[0].x - p[1].x, p[0].y - p[1].y))
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        if mode == .moving {
            guard touches.contains(where: { fingers.contains($0) }) else { return }
            let (c, s) = spread(), k = lastSpread > 20 && s > 20 ? s / lastSpread : 1
            travelled += hypot(c.x - lastCentre.x, c.y - lastCentre.y) + abs(s - lastSpread)
            let z = (zoom * k).clamped(min(0.02, zoom), 64), q = z / zoom
            place(z, CGPoint(x: c.x - (lastCentre.x - origin.x) * q, y: c.y - (lastCentre.y - origin.y) * q))
            lastCentre = c; lastSpread = s
            return
        }
        guard let t = toolTouch, touches.contains(t) else { return }
        let points = (event?.coalescedTouches(for: t) ?? [t]).map(point)
        if mode == .waiting {
            waiting += points
            if let a = waiting.first, let b = waiting.last, hypot(a.view.x - b.view.x, a.view.y - b.view.y) > 10 { stopWaiting() }
        } else if mode == .tool { model.handler.moved(points); refreshOverlay() }
    }
    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) { lift(touches, cancelled: false) }
    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) { lift(touches, cancelled: true) }
    private func lift(_ touches: Set<UITouch>, cancelled: Bool) {
        fingers.removeAll { touches.contains($0) }
        if let t = toolTouch, touches.contains(t) {
            if cancelled {
                waitTimer?.invalidate(); waitTimer = nil
                if mode == .tool { model.handler.cancelled() }
            } else { stopWaiting(); model.handler.ended(point(t)) }
            toolTouch = nil; mode = fingers.isEmpty ? .idle : .ignoring
            refreshOverlay()
        } else if mode == .moving {
            if fingers.isEmpty {
                mode = .idle
                if !cancelled, travelled < 14, (touches.first?.timestamp ?? 0) - began < 0.35, model.session == nil { GesturesTip().invalidate(reason: .actionPerformed); if fingerCount == 2 { model.undo() } else if fingerCount == 3 { model.redo() } }
            } else { (lastCentre, lastSpread) = spread() }
        }
        if fingers.isEmpty, toolTouch == nil { mode = .idle }
    }

    /// The canvas gets every touch that starts on it. Otherwise swiping back or down to close the editor cancels strokes that go right or down.
    override func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool { g.view === self && super.gestureRecognizerShouldBegin(g) }

    @objc private func scrolled(_ g: UIPanGestureRecognizer) {
        let t = g.translation(in: self); g.setTranslation(.zero, in: self)
        place(zoom, CGPoint(x: origin.x + t.x, y: origin.y + t.y))
    }
    @objc private func pinched(_ g: UIPinchGestureRecognizer) { zoomTo(zoom * g.scale, at: g.location(in: self)); g.scale = 1 }
    @objc private func hovered(_ g: UIHoverGestureRecognizer) {
        model.handler.hover = g.state == .ended || g.state == .cancelled ? nil : toDoc(g.location(in: self))
        refreshOverlay()
    }
}

/// Keeps a display link from retaining its view.
private final class Ticker: NSObject {
    let f: () -> Void
    init(_ f: @escaping () -> Void) { self.f = f }
    @objc func fire() { f() }
}
