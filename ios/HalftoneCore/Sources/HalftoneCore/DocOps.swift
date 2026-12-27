import Foundation

extension Doc {
    /// Longest side and pixel count the app will create. Memory on a phone is the limit.
    public static let maxSide = 16384, maxPixels = 50_000_000

    public static func sizeProblem(_ w: Int, _ h: Int) -> String? {
        if w < 1 || h < 1 { return "Width and height must be at least 1 px" }
        if w > maxSide || h > maxSide || w.multipliedReportingOverflow(by: h).overflow || w * h > maxPixels { return "\(w) × \(h) px is too large. The limit is \(maxPixels / 1_000_000) megapixels and \(maxSide) px per side." }
        return nil
    }

    // MARK: whole document

    enum VectorMode { case translate, scale, rasterize }

    /// Applies a transform to every layer, mask, the selection and the guides.
    private func transformAll(_ label: String, _ nw: Int, _ nh: Int, _ m: Affine, _ mode: VectorMode, smooth: Bool = true) throws {
        if let p = Doc.sizeProblem(nw, nh) { throw EditError(p) }
        let clip = IntRect(x: 0, y: 0, w: nw, h: nh)
        func moved(_ k: Mask) -> Mask {
            let out = Mask(nw, nh)
            if let r = transformed(k.bitmap(), at: 0, 0, by: m, clip: clip, smooth: smooth) { out.paste(r.bitmap.alphaMask(), r.x, r.y) }
            return out
        }
        transact(label) {
            setSize(nw, nh)
            for l in all {
                if l.isVector, mode == .rasterize { l.rasterize() }
                if l.isVector {
                    let k = (abs(m.a * m.d)).squareRoot()
                    if var t = l.text { let p = m.apply(Pt(t.x, t.y)); t.x = p.x; t.y = p.y; t.size *= k; t.letterSpacing *= k; l.text = t }
                    if let s = l.shape { l.shape = s.transformed(m, strokeScale: k) }
                    renderVector(l)
                } else if l.kind == .raster, let b = l.bitmap {
                    if let r = transformed(b, at: l.x, l.y, by: m, clip: clip, smooth: smooth) { l.bitmap = r.bitmap; l.x = r.x; l.y = r.y } else { l.bitmap = Bitmap(1, 1); l.x = 0; l.y = 0 }
                }
                if let k = l.mask { l.mask = moved(k) }
            }
            selection = selection.map(moved)
            if m.b == 0, m.c == 0 {
                guidesH = guidesH.map { $0 * m.d + m.ty }.filter { $0 >= 0 && $0 <= Double(nh) }
                guidesV = guidesV.map { $0 * m.a + m.tx }.filter { $0 >= 0 && $0 <= Double(nw) }
            } else { guidesH = []; guidesV = [] }
        }
    }

    public func resizeImage(_ nw: Int, _ nh: Int, smooth: Bool = true) throws {
        try transformAll("Image Size", nw, nh, .scale(Double(nw) / Double(w), Double(nh) / Double(h)), .scale, smooth: smooth)
    }
    /// `ax`, `ay` are 0, 0.5 or 1: which edge stays in place.
    public func resizeCanvas(_ nw: Int, _ nh: Int, ax: Double = 0.5, ay: Double = 0.5) throws {
        try transformAll("Canvas Size", nw, nh, .translate((Double(nw - w) * ax).rounded(), (Double(nh - h) * ay).rounded()), .translate)
    }
    public func crop(_ r: IntRect, label: String = "Crop") throws { try transformAll(label, max(1, r.w), max(1, r.h), .translate(Double(-r.x), Double(-r.y)), .translate) }
    public func rotate(_ deg: Double, expand: Bool = true) throws {
        let m = Affine.rotate(deg), W = Double(w), H = Double(h)
        let nw = expand ? (abs(m.a) * W + abs(m.b) * H).rounded() : W, nh = expand ? (abs(m.b) * W + abs(m.a) * H).rounded() : H
        try transformAll("Rotate \(deg.formatted())°", Int(nw), Int(nh), Affine.translate(nw / 2, nh / 2).after(m).after(.translate(-W / 2, -H / 2)), .rasterize)
    }
    public func flip(horizontal: Bool) throws {
        try transformAll(horizontal ? "Flip Horizontal" : "Flip Vertical", w, h, horizontal ? .init(-1, 0, 0, 1, Double(w), 0) : .init(1, 0, 0, -1, 0, Double(h)), .rasterize)
    }
    /// Rotates and crops to the largest upright area with the same proportions.
    public func straighten(_ deg: Double) throws {
        let a = abs(deg) * .pi / 180, W = Double(w), H = Double(h)
        let k = min(W / (W * cos(a) + H * sin(a)), H / (W * sin(a) + H * cos(a)))
        let nw = max(1, (W * k).rounded(.down)), nh = max(1, (H * k).rounded(.down))
        try transformAll("Straighten", Int(nw), Int(nh), Affine.translate(nw / 2, nh / 2).after(.rotate(deg)).after(.translate(-W / 2, -H / 2)), .rasterize)
    }
    /// Turns the image around its centre by a small angle, then crops. `r` is the area to keep, in the coordinates of the unturned image.
    public func crop(_ r: IntRect, rotatedBy deg: Double) throws {
        if deg == 0 { return try crop(r) }
        let cx = Double(w) / 2, cy = Double(h) / 2
        try transformAll("Crop", max(1, r.w), max(1, r.h), Affine.translate(cx - Double(r.x), cy - Double(r.y)).after(.rotate(deg)).after(.translate(-cx, -cy)), .rasterize)
    }
    public func cropToSelection() throws {
        guard let b = selection?.alphaBounds() else { throw EditError("Make a selection first") }
        try crop(b, label: "Crop to Selection")
    }
    public func trim() throws {
        guard let b = composite().alphaBounds() else { throw EditError("The image is empty") }
        try crop(b, label: "Trim")
    }

    // MARK: layers

    @discardableResult public func newLayer() -> Layer {
        let l = Layer(.raster, name: nextName("Layer", .raster), bitmap: Bitmap(1, 1))
        transact("New Layer") { add(l) }
        return l
    }
    public func place(_ b: Bitmap, name: String, label: String = "Place Image") {
        // shrink to fit, then centre
        let k = min(1, min(Double(w) / Double(b.w), Double(h) / Double(b.h)))
        let s = k < 1 ? resized(b, Int((Double(b.w) * k).rounded()), Int((Double(b.h) * k).rounded())) : b
        transact(label) { add(Layer(.raster, name: name, bitmap: s, x: (w - s.w) / 2, y: (h - s.h) / 2)) }
    }
    public func newGroup() { transact("New Group") { add(Layer(.group, name: nextName("Group", .group))) } }
    public func groupActive() {
        guard let l = active else { return }
        transact("Group Layer") {
            let p = parent(of: l), g = Layer(.group, name: nextName("Group", .group))
            setSiblings(siblings(of: l).map { $0 === l ? g : $0 }, in: p)
            g.children = [l]; activeId = g.id
        }
    }
    public func ungroup() {
        guard let g = active, g.isGroup else { return }
        transact("Ungroup") {
            let p = parent(of: g), kids = g.children
            setSiblings(siblings(of: g).flatMap { $0 === g ? kids : [$0] }, in: p)
            activeId = (kids.last ?? layers.last)?.id ?? 0
        }
    }
    public func newAdjustmentLayer(_ type: AdjustType) {
        let l = Layer(.adjustment, name: type.label)
        l.adjust = Adjustment(type)
        l.mask = selection?.copy() ?? Mask(w, h, fill: 255)
        transact("New \(type.label) Layer") { add(l); selection = nil }
    }
    public func duplicateActive() {
        guard let l = active else { return }
        let d = l.duplicate()
        transact("Duplicate Layer") {
            let p = parent(of: l)
            var s = siblings(of: l)
            s.insert(d, at: s.firstIndex { $0 === l }! + 1)
            setSiblings(s, in: p); activeId = d.id
        }
    }
    public func deleteActive() { if let l = active { transact("Delete Layer") { remove(l) } } }

    /// Copies (or cuts) the selected pixels to a new layer.
    public func layerViaCopy(cut: Bool) throws {
        guard let l = active, l.kind == .raster, let b = l.bitmap else { throw EditError("Select a pixel layer first") }
        if cut, l.locked { throw EditError("This layer is locked") }
        let piece = renderAlone(l)
        if let s = selection { piece.multiply(by: s) }
        guard let box = piece.alphaBounds() else { throw EditError("There are no pixels here to copy") }
        transact(cut ? "Layer via Cut" : "Layer via Copy") {
            if cut, let s = selection { let rest = b.copy(); rest.multiply(by: s, x: l.x, y: l.y, inverted: true); l.bitmap = rest }
            add(Layer(.raster, name: l.name + (cut ? " cut" : " copy"), bitmap: piece.crop(box), x: box.x, y: box.y))
        }
    }

    public enum Arrange { case front, forward, backward, back }
    public func arrange(_ a: Arrange) {
        guard let l = active else { return }
        let s = siblings(of: l), i = s.firstIndex { $0 === l }!
        let j = switch a { case .front: s.count - 1; case .back: 0; case .forward: min(s.count - 1, i + 1); case .backward: max(0, i - 1) }
        if i != j { transact("Arrange Layer") { var n = s; n.remove(at: i); n.insert(l, at: j); setSiblings(n, in: parent(of: l)) } }
    }
    /// Moves a layer to a position (bottom to top) in a group, or at the top level. Ignored if it would put a group inside itself.
    public func move(_ l: Layer, to group: Layer?, at index: Int) {
        var p = group
        while let g = p { if g === l { return }; p = parent(of: g) }
        transact("Move Layer") {
            let from = parent(of: l)
            var s = siblings(of: l)
            let i = s.firstIndex { $0 === l }!
            s.remove(at: i); setSiblings(s, in: from)
            var t = group?.children ?? layers
            let same = from === group
            t.insert(l, at: (same && i < index ? index - 1 : index).clamped(0, t.count))
            setSiblings(t, in: group)
        }
    }

    public func set<T>(_ label: String, _ l: Layer, _ k: WritableKeyPath<LayerProps, T>, _ v: T) { transact(label) { l[dynamicMember: k] = v } }

    /// Shifts a layer (and everything in it) without recording undo; used while dragging.
    public func shift(_ l: Layer, _ dx: Int, _ dy: Int) {
        if dx == 0, dy == 0 { return }
        if l.isGroup { l.children.forEach { shift($0, dx, dy) }; l.bump(); return }
        if l.kind == .adjustment { return }
        if var t = l.text { t.x += Double(dx); t.y += Double(dy); l.text = t }
        if let s = l.shape { l.shape = s.transformed(.translate(Double(dx), Double(dy)), strokeScale: 1) }
        l.x += dx; l.y += dy
    }

    // MARK: masks

    public func addMask(hideAll: Bool = false) {
        guard let l = active else { return }
        if l.mask != nil { editMask = true; onLayers?(); return }
        transact("Add Layer Mask") { l.mask = hideAll ? Mask(w, h) : selection?.copy() ?? Mask(w, h, fill: 255); l.maskEnabled = true; if !hideAll { selection = nil } }
        editMask = true
        onLayers?()
    }
    public func deleteMask() { if let l = active, l.mask != nil { editMask = false; transact("Delete Layer Mask") { l.mask = nil } } }
    public func applyMask() throws {
        guard let l = active, let m = l.mask else { return }
        guard l.kind == .raster, let b = l.bitmap else { throw EditError("Only pixel layers can have their mask applied") }
        editMask = false
        transact("Apply Layer Mask") { let n = b.copy(); n.multiply(by: m, x: l.x, y: l.y); l.bitmap = n; l.mask = nil }
    }
    /// Hides everything outside `m` with the layer's mask, keeping any mask it already has.
    public func maskActive(with m: Mask, _ label: String) {
        guard let l = active else { return }
        let n = m.copy()
        if let old = l.mask { for i in 0..<(n.w * n.h) { n.px[i] = mul255(n.px[i], old.px[i]) } }
        editMask = false
        transact(label) { l.mask = n; l.maskEnabled = true }
    }

    // MARK: merging

    public func rasterizeActive() { if let l = active, l.isVector { transact("Rasterize Layer") { l.rasterize() } } }

    public func mergeDown() throws {
        guard let l = active else { return }
        let s = siblings(of: l), i = s.firstIndex { $0 === l }!
        guard i > 0 else { throw EditError("There is no layer below to merge into") }
        let below = s[i - 1]
        if below.isGroup || below.kind == .adjustment { throw EditError("Can’t merge into a group or adjustment layer") }
        if !below.visible { throw EditError("The layer below is hidden. Show it before merging.") }
        // layers clipped to the merged one go with it, so they keep clipping to the same pixels
        var clipped: [Layer] = []
        if !l.clip { for c in s[(i + 1)...] { if !c.clip { break }; clipped.append(c) } }
        let out = Bitmap(w, h), blend = below.blend, wasClipped = l.clip, belowClip = below.clip
        transact("Merge Down") {
            // the blend mode stays on the merged layer, so the lower one is drawn plainly
            below.blend = .normal; below.clip = false
            if wasClipped { renderLayers([below, l], into: out, region: bounds, .init()) } else {
                l.clip = false
                // clipping groups are found by position, so an unclipped layer never joins `below`
                renderLayers([below, l] + clipped, into: out, region: bounds, .init())
            }
            let box = out.alphaBounds() ?? IntRect(x: 0, y: 0, w: 1, h: 1)
            below.rasterize()
            below.bitmap = out.crop(box); below.x = box.x; below.y = box.y
            below.mask = nil; below.styles = nil; below.opacity = 1; below.blend = blend; below.clip = belowClip
            let gone = Set([l.id] + clipped.map(\.id))
            setSiblings(s.filter { !gone.contains($0.id) }, in: parent(of: l))
            activeId = below.id
        }
    }
    public func mergeVisible() {
        let l = Layer(.raster, name: "Merged", bitmap: composite())
        transact("Merge Visible") { layers = layers.filter { !$0.visible } + [l]; activeId = l.id }
    }
    public func flatten() {
        let b = Bitmap(w, h, fill: .white), top = composite()
        for y in 0..<h { strokeRow(top.at(0, y), b.at(0, y), w, .paint, 1, nil) }
        let l = Layer(.raster, name: "Background", bitmap: b)
        transact("Flatten Image") { layers = [l]; activeId = l.id }
    }

    // MARK: pixels

    /// Runs an operation on all the active layer's pixels, limited to the selection.
    public func applyToPixels(_ label: String, _ result: Bitmap) {
        guard let l = active, let b = l.bitmap, result.w == b.w, result.h == b.h, let f = l.frame else { return }
        let sel = selection
        if sel == nil { transact(label) { l.bitmap = result }; return }
        transact(label) { l.bitmap = mixed(b, result, sel!, f) }
    }
    /// `result` where selected, `b` elsewhere.
    public func mixed(_ b: Bitmap, _ result: Bitmap, _ sel: Mask, _ f: IntRect) -> Bitmap {
        let out = b.copy()
        guard let r = f.intersection(bounds) else { return out }
        parallelRows(r.h) { (rows: Range<Int>) in
            for yy in rows {
                let y: Int = yy + r.y
                let s = sel.at(r.x, y), d = out.at(r.x - f.x, y - f.y), n = result.at(r.x - f.x, y - f.y)
                for x in 0..<r.w where s[x] != 0 {
                    let k = Int(s[x])
                    for c in (x * 4)..<(x * 4 + 4) {
                        let v: Int = Int(d[c]) * (255 - k) + Int(n[c]) * k
                        d[c] = UInt8((v + 127) / 255)
                    }
                }
            }
        }
        return out
    }
    /// Same, for the active layer's mask.
    public func applyToMask(_ label: String, _ f: (Bitmap) -> Bitmap) {
        guard let l = active, let m = l.mask else { return }
        // run it on a gray image so adjustments see the mask's values as tones
        let g = Bitmap(m.w, m.h)
        for i in 0..<(m.w * m.h) { let p = g.px + i * 4; p[0] = m.px[i]; p[1] = m.px[i]; p[2] = m.px[i]; p[3] = 255 }
        let r = f(g), n = m.copy()
        for i in 0..<(m.w * m.h) {
            let k = selection.map { Int($0.px[i]) } ?? 255
            n.px[i] = UInt8((Int(m.px[i]) * (255 - k) + Int(r.px[i * 4]) * k + 127) / 255)
        }
        transact(label) { l.mask = n }
    }

    /// Paints a document-sized bitmap onto the active layer or mask, inside the selection.
    /// On masks a light colour reveals and a dark one hides.
    public func paint(_ b: Bitmap, _ label: String, opacity: Double = 1, preserveAlpha: Bool = false, hideOnMask: Bool = false) {
        guard let l = active else { return }
        let sel = selection
        if target == .mask {
            maskEdit(l, bounds, label) { m in for y in 0..<h { maskStrokeRow(b.at(0, y), m.at(0, y), w, hideOnMask ? .erase : .paint, opacity, sel.map { UnsafePointer($0.at(0, y)) }) } }
        } else {
            guard let area = preserveAlpha || l.lockAlpha ? l.frame : (sel?.alphaBounds() ?? b.alphaBounds()), let r = area.intersection(bounds) else { return }
            pixelEdit(l, r, label) { d, ox, oy in
                for y in r.y..<r.maxY { strokeRow(b.at(r.x, y), d.at(r.x - ox, y - oy), r.w, preserveAlpha || l.lockAlpha ? .atop : .paint, opacity, sel.map { UnsafePointer($0.at(r.x, y)) }) }
            }
        }
    }
    public func fill(_ c: RGB, opacity: Double = 1, preserveAlpha: Bool = false) {
        paint(Bitmap(w, h, fill: c), "Fill", opacity: opacity, preserveAlpha: preserveAlpha, hideOnMask: c.luminance < 128)
    }
    public func bucket(x: Int, y: Int, _ c: RGB, tolerance: Double, contiguous: Bool, allLayers: Bool, opacity: Double) {
        guard let l = active, bounds.contains(x, y) else { return }
        let src = allLayers ? composite() : target == .mask ? l.mask!.bitmap() : renderAlone(l)
        paint(Select.wand(src, x: x, y: y, tolerance: tolerance, contiguous: contiguous, smooth: false).bitmap(c), "Paint Bucket", opacity: opacity, hideOnMask: c.luminance < 128)
    }
    public func strokeSelection(_ c: RGB, width: Double, position: LayerStyles.Stroke.Position) throws {
        guard let s = selection else { throw EditError("Make a selection first") }
        let k = position == .center ? width / 2 : width
        let outer = position == .inside ? s : Select.grow(s, k), inner = position == .outside ? s : Select.shrink(s, k)
        let ring = Mask(w, h)
        for i in 0..<(w * h) { ring.px[i] = mul255(outer.px[i], 255 - inner.px[i]) }
        guard let l = active, let r = ring.alphaBounds() else { return }
        let b = ring.bitmap(c)
        // drawn across the selection's edge on purpose, so it isn't clipped to it
        pixelEdit(l, r, "Stroke") { d, ox, oy in for y in r.y..<r.maxY { strokeRow(b.at(r.x, y), d.at(r.x - ox, y - oy), r.w, .paint, 1, nil) } }
    }
    /// Erases the selected pixels (everything if nothing is selected).
    public func clearPixels() {
        guard let l = active else { return }
        let sel = selection, r = sel?.alphaBounds() ?? bounds
        if target == .mask { maskEdit(l, r, "Clear") { m in for y in r.y..<r.maxY { for x in r.x..<r.maxX { m.at(x, y)[0] = mul255(m.at(x, y)[0], 255 - (sel?.at(x, y)[0] ?? 255)) } } }; return }
        guard let f = l.frame, let a = r.intersection(f) else { return }
        pixelEdit(l, a, "Clear") { b, ox, oy in b.multiply(by: sel ?? Mask(w, h, fill: 255), x: ox, y: oy, inverted: true) }
    }
    /// The selected part of the active layer, or of the whole image, for copying.
    public func copyPixels(merged: Bool) -> Bitmap? {
        guard merged || active != nil else { return nil }
        let b = merged ? composite() : renderAlone(active!)
        if let s = selection { b.multiply(by: s) }
        return b.alphaBounds().map { b.crop($0) }
    }

    /// Average colour around a point, or nil where it is transparent.
    public func pick(_ x: Int, _ y: Int, size: Int, in b: Bitmap) -> RGB? {
        guard let r = IntRect(x: x - size / 2, y: y - size / 2, w: size, h: size).intersection(b.bounds) else { return nil }
        var t = (0, 0, 0, 0)
        for yy in r.y..<r.maxY { for xx in r.x..<r.maxX { let p = b.at(xx, yy); t.0 += Int(p[0]); t.1 += Int(p[1]); t.2 += Int(p[2]); t.3 += Int(p[3]) } }
        return t.3 == 0 ? nil : RGB(u8(Double(t.0) * 255 / Double(t.3)), u8(Double(t.1) * 255 / Double(t.3)), u8(Double(t.2) * 255 / Double(t.3)))
    }
}

// MARK: - transforming one layer

/// Free transform, perspective or warp of the active layer (or its selected pixels), with a live preview.
public final class TransformSession {
    public enum Mode: String, CaseIterable, Sendable { case free, perspective, warp }
    /// Centre, size and angle (degrees) of the box. Negative sizes flip.
    public struct Box: Equatable, Sendable {
        public var cx, cy, w, h, angle: Double
        public var corners: [Pt] {
            let m = Affine.rotate(angle)
            return [(-0.5, -0.5), (0.5, -0.5), (0.5, 0.5), (-0.5, 0.5)].map { m.apply(Pt($0.0 * w, $0.1 * h)) + Pt(cx, cy) }
        }
    }
    public let layer: Layer
    public let original: IntRect
    public private(set) var mode = Mode.free
    public var box: Box
    /// Corners, clockwise from the top left (perspective).
    public var quad: [Pt] = []
    /// 4x4 control points, row by row (warp).
    public var warp: [Pt] = []
    private let doc: Doc, piece: Bitmap, rest: Bitmap?, before: DocState

    public init(_ doc: Doc) throws {
        guard let l = doc.active, !l.isGroup, l.kind != .adjustment else { throw EditError("Select a pixel, text or shape layer to transform") }
        if l.locked { throw EditError("This layer is locked") }
        let flat = doc.renderAlone(l)
        if let s = doc.selection, l.kind == .raster {
            let r = flat.copy()
            flat.multiply(by: s); r.multiply(by: s, inverted: true)
            rest = r
        } else { rest = nil }
        // without a selection keep pixels that lie outside the document too
        let source = rest == nil ? l.bitmap ?? flat : flat, ox = rest == nil ? l.x : 0, oy = rest == nil ? l.y : 0
        guard let b = source.alphaBounds() else { throw EditError("There is nothing here to transform") }
        self.doc = doc; layer = l; piece = source.crop(b); original = b.offset(ox, oy); before = doc.capture()
        box = Box(cx: Double(original.x) + Double(b.w) / 2, cy: Double(original.y) + Double(b.h) / 2, w: Double(b.w), h: Double(b.h), angle: 0)
    }

    public func setMode(_ m: Mode) {
        if m == mode { return }
        let corners = mode == .free ? box.corners : quad
        switch m {
        case .free:
            let r = boundsOf(mode == .warp ? warp : quad)
            box = Box(cx: Double(r.x) + Double(r.w) / 2, cy: Double(r.y) + Double(r.h) / 2, w: Double(r.w), h: Double(r.h), angle: 0)
        case .perspective: quad = mode == .warp ? [warp[0], warp[3], warp[15], warp[12]] : corners
        case .warp:
            let h = Homography(corners)
            warp = (0..<16).map { h.apply(Double($0 % 4) / 3, Double($0 / 4) / 3) }
        }
        mode = m
    }

    /// The layer's pixels with the transform applied, limited to the document when `preview`.
    public func render() -> PlacedImage {
        // room for parts dragged past the edges, without letting a huge scale use all memory
        let clip = doc.bounds.inset(rest == nil ? -max(doc.w, doc.h) / 4 : 0)
        let out: PlacedImage?
        switch mode {
        case .free:
            let m = Affine.translate(box.cx, box.cy).after(.rotate(box.angle)).after(.scale(box.w / Double(piece.w), box.h / Double(piece.h))).after(.translate(-Double(piece.w) / 2, -Double(piece.h) / 2))
            out = transformed(piece, at: 0, 0, by: m, clip: clip)
        case .perspective: out = perspective(piece, quad, clip: clip)
        case .warp: out = warped(piece, warp, clip: clip)
        }
        guard let rest else { return out ?? PlacedImage(bitmap: Bitmap(1, 1), x: 0, y: 0) }
        let b = rest.copy()
        if let out { for y in 0..<out.bitmap.h { strokeRow(out.bitmap.at(0, y), b.at(out.x, y + out.y), out.bitmap.w, .paint, 1, nil) } }
        return PlacedImage(bitmap: b, x: 0, y: 0)
    }
    public func live() -> LiveEdit {
        let e = LiveEdit(layer: layer.id), r = render()
        e.replace = r.bitmap; e.replaceX = r.x; e.replaceY = r.y
        return e
    }
    public func commit() {
        let r = render()
        let moved: PlacedImage? = rest == nil ? nil : transformedSelection()
        layer.rasterize()
        layer.bitmap = r.bitmap; layer.x = r.x; layer.y = r.y
        if let moved { let m = Mask(doc.w, doc.h); m.paste(moved.bitmap.alphaMask(), moved.x, moved.y); doc.selection = m.isEmpty ? nil : m }
        doc.commit(mode == .free ? "Free Transform" : mode == .warp ? "Warp" : "Perspective", since: before)
    }
    private func transformedSelection() -> PlacedImage? {
        switch mode {
        case .free: transformed(piece, at: 0, 0, by: Affine.translate(box.cx, box.cy).after(.rotate(box.angle)).after(.scale(box.w / Double(piece.w), box.h / Double(piece.h))).after(.translate(-Double(piece.w) / 2, -Double(piece.h) / 2)), clip: doc.bounds)
        case .perspective: perspective(piece, quad, clip: doc.bounds)
        case .warp: warped(piece, warp, clip: doc.bounds)
        }
    }
}

extension Doc {
    /// Flips or rotates only the active layer, around its own centre.
    public func transformActive(_ label: String, _ m: Affine) throws {
        guard let l = active, !l.isGroup, l.kind != .adjustment, let b = l.bitmap else { throw EditError("Select a pixel, text or shape layer first") }
        if l.locked { throw EditError("This layer is locked") }
        guard let c = b.alphaBounds()?.offset(l.x, l.y) else { return }
        // keep the corner on whole pixels so quarter turns stay sharp
        let cx = Double(c.x) + Double(c.w) / 2, cy = Double(c.y) + Double(c.h) / 2
        var t = Affine.translate(cx, cy).after(m).after(.translate(-cx, -cy))
        let p = t.apply(Pt(Double(c.x), Double(c.y)))
        t.tx += p.x.rounded() - p.x; t.ty += p.y.rounded() - p.y
        guard let r = transformed(b, at: l.x, l.y, by: t, clip: bounds.inset(-max(w, h))) else { return }
        transact(label) { l.rasterize(); l.bitmap = r.bitmap; l.x = r.x; l.y = r.y }
    }
}

extension Layer {
    /// Turns text or a shape into plain pixels.
    func rasterize() { if isVector { props.kind = .raster; props.text = nil; props.shape = nil; bump() } }
}

extension Bitmap {
    /// Multiplies by a document-sized mask; (x, y) is where this bitmap sits in the document.
    public func multiply(by m: Mask, x: Int = 0, y: Int = 0, inverted: Bool = false) {
        parallelRows(h) { rows in
            for yy in rows { for xx in 0..<w {
                var k: UInt8 = m.bounds.contains(xx + x, yy + y) ? m.at(xx + x, yy + y)[0] : 0
                if inverted { k = 255 - k }
                if k != 255 { let p = at(xx, yy); p[0] = mul255(p[0], k); p[1] = mul255(p[1], k); p[2] = mul255(p[2], k); p[3] = mul255(p[3], k) }
            } }
        }
    }
}

extension ShapeData {
    func transformed(_ m: Affine, strokeScale k: Double) -> ShapeData {
        var s = self
        let p = m.apply(Pt(x, y))
        s.x = p.x; s.y = p.y; s.w = w * m.a; s.h = h * m.d; s.strokeWidth *= k; s.radius *= k
        s.points = points.map { q in
            let a = m.apply(Pt(q.x, q.y)), i = m.apply(Pt(q.ix, q.iy)), o = m.apply(Pt(q.ox, q.oy))
            return PathPoint(x: a.x, y: a.y, ix: i.x, iy: i.y, ox: o.x, oy: o.y)
        }
        return s
    }
}

// MARK: - gradient tool

public enum GradientFill {
    public enum Colors: String, CaseIterable, Sendable { case foregroundToBackground, foregroundToTransparent, spectrum }

    /// Document-sized gradient dragged from `a` to `b`.
    public static func draw(w: Int, h: Int, from a: Pt, to b: Pt, style: GradientStyle, colors: Colors, reverse: Bool, fg: RGB, bg: RGB) -> Bitmap {
        let stops: [GradientStop] = switch colors {
        case .foregroundToBackground: [.init(0, fg.hex), .init(1, bg.hex)]
        case .foregroundToTransparent: [.init(0, fg.hex), .init(1, fg.hex, 0)]
        case .spectrum: ["#ff0000", "#ffff00", "#00ff00", "#00ffff", "#0000ff", "#ff00ff", "#ff0000"].enumerated().map { .init(Double($0.offset) / 6, $0.element) }
        }
        let out = Bitmap(w, h), len = max(1e-6, a.distance(b)), ux = (b.x - a.x) / len, uy = (b.y - a.y) / len, base = atan2(uy, ux)
        fillGradient(out, gradientLut(stops, reverse: reverse)) { x, y in
            let dx = x - a.x, dy = y - a.y, along = (dx * ux + dy * uy) / len
            switch style {
            case .linear: return along
            case .radial: return hypot(dx, dy) / len
            case .reflected: return abs(along)
            case .diamond: return abs(along) + abs(-dx * uy + dy * ux) / len
            case .angle: let t = (atan2(dy, dx) - base) / (2 * .pi); return t - t.rounded(.down)
            }
        }
        return out
    }
}
