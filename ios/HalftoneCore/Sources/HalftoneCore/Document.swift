import Foundation

public struct EditError: LocalizedError, Equatable {
    public let message: String
    public init(_ m: String) { message = m }
    public var errorDescription: String? { message }
}

/// The whole document at one moment; bitmaps are held by reference.
public struct DocState {
    struct Node { let layer: Layer; let props: LayerProps; let children: [Node] }
    var w, h: Int, roots: [Node], selection: Mask?, activeId: Int, guidesH, guidesV: [Double]

    func same(_ o: DocState) -> Bool {
        func eq(_ a: [Node], _ b: [Node]) -> Bool {
            a.count == b.count && zip(a, b).allSatisfy { $0.layer === $1.layer && $0.props.same($1.props) && eq($0.children, $1.children) }
        }
        return w == o.w && h == o.h && selection === o.selection && activeId == o.activeId && guidesH == o.guidesH && guidesV == o.guidesV && eq(roots, o.roots)
    }
    func forEachProps(_ f: (LayerProps) -> Void) {
        func go(_ n: [Node]) { for x in n { f(x.props); go(x.children) } }
        go(roots)
    }
}

/// A layered image. Not thread safe: use it from one thread (the app uses the main thread).
public final class Doc {
    public enum Target { case pixels, mask }

    public var name: String
    public private(set) var w, h: Int
    /// Bottom to top.
    public var layers: [Layer] = []
    public var activeId = 0 { didSet { if activeId != oldValue, active?.mask == nil { editMask = false } } }
    /// Painting goes to the active layer's mask.
    public var editMask = false
    public internal(set) var selection: Mask?
    public var guidesH: [Double] = [], guidesV: [Double] = []
    public private(set) lazy var history = History(self)
    /// Changed since it was opened or last saved.
    public var dirty = false

    /// Pixels changed: a document-space rect, or nil for everything.
    public var onChange: ((IntRect?) -> Void)?
    /// Structure, properties, selection or history changed.
    public var onLayers: (() -> Void)?

    let styleCache = StyleCache()

    public init(_ w: Int, _ h: Int, name: String = "Untitled") { self.w = max(1, w); self.h = max(1, h); self.name = name }

    public var bounds: IntRect { IntRect(x: 0, y: 0, w: w, h: h) }
    public var active: Layer? { find(activeId) }
    public var target: Target { editMask && active?.mask != nil ? .mask : .pixels }

    /// Every layer, parents before children, bottom to top.
    public var all: [Layer] {
        func go(_ l: [Layer]) -> [Layer] { l.flatMap { [$0] + go($0.children) } }
        return go(layers)
    }
    public func find(_ id: Int) -> Layer? { all.first { $0.id == id } }
    /// The group holding a layer; nil at the top level.
    public func parent(of l: Layer) -> Layer? { all.first { $0.children.contains { $0 === l } } }
    public func siblings(of l: Layer) -> [Layer] { parent(of: l)?.children ?? layers }
    func setSiblings(_ list: [Layer], in group: Layer?) { if let group { group.children = list; group.bump() } else { layers = list } }

    public func isVisible(_ l: Layer) -> Bool { l.visible && (parent(of: l).map(isVisible) ?? true) }

    /// Adds above the active layer, or inside it when it is an open group.
    public func add(_ l: Layer) {
        if let a = active, a.isGroup, a.expanded { a.children.append(l); a.bump() } else if let a = active {
            let p = parent(of: a)
            var s = siblings(of: a)
            s.insert(l, at: s.firstIndex { $0 === a }! + 1)
            setSiblings(s, in: p)
        } else { layers.append(l) }
        activeId = l.id
    }
    public func remove(_ l: Layer) {
        let p = parent(of: l)
        var s = siblings(of: l)
        guard let i = s.firstIndex(where: { $0 === l }) else { return }
        s.remove(at: i); setSiblings(s, in: p)
        if find(activeId) == nil { activeId = (i < s.count ? s[i] : i > 0 ? s[i - 1] : p ?? layers.last)?.id ?? 0 }
    }
    public func nextName(_ base: String, _ kind: LayerKind) -> String { "\(base) \(all.filter { $0.kind == kind }.count + 1)" }

    // MARK: undo

    public func capture() -> DocState {
        func go(_ l: [Layer]) -> [DocState.Node] { l.map { .init(layer: $0, props: $0.props, children: go($0.children)) } }
        return DocState(w: w, h: h, roots: go(layers), selection: selection, activeId: activeId, guidesH: guidesH, guidesV: guidesV)
    }
    public func restore(_ s: DocState) {
        func go(_ n: [DocState.Node]) -> [Layer] { n.map { $0.layer.props = $0.props; $0.layer.children = go($0.children); $0.layer.bump(); return $0.layer } }
        w = s.w; h = s.h; layers = go(s.roots); selection = s.selection; guidesH = s.guidesH; guidesV = s.guidesV
        activeId = s.activeId
        if active == nil { activeId = layers.last?.id ?? 0 }
        if active?.mask == nil { editMask = false }
        onLayers?(); onChange?(nil)
    }

    /// Runs `body` and records whatever it changed as one undo step. If it throws, nothing is changed.
    public func transact(_ label: String, _ body: () throws -> Void) rethrows {
        let before = capture()
        do { try body() } catch { restore(before); throw error }
        commit(label, since: before)
    }
    /// Records the changes made since `before` as one undo step.
    public func commit(_ label: String, since before: DocState) {
        let after = capture()
        if !before.same(after) { history.push(SnapshotCommand(label: label, doc: self, before: before, after: after)) }
        onLayers?(); onChange?(nil)
    }
    func setSize(_ w: Int, _ h: Int) { self.w = w; self.h = h }

    public func select(_ m: Mask?, _ label: String) {
        let before = capture()
        selection = m.flatMap { $0.isEmpty ? nil : $0 }
        let after = capture()
        if !before.same(after) { history.push(SnapshotCommand(label: label, doc: self, before: before, after: after)) }
        onLayers?()
    }

    // MARK: pixel edits

    /// Why the active layer can't be painted on, or nil if it can.
    public func paintProblem(_ t: Target? = nil) -> String? {
        guard let l = active else { return "Select a layer first" }
        if (t ?? target) == .mask { return l.mask == nil ? "This layer has no mask" : nil }
        if l.locked { return "This layer is locked" }
        switch l.kind {
        case .group: return "Groups have no pixels. Select a layer inside it."
        case .adjustment: return "Adjustment layers have no pixels. Paint on the mask instead."
        case .text, .shape: return "Rasterize this layer first to paint on it"
        case .raster: return isVisible(l) ? nil : "This layer is hidden"
        }
    }

    /// Changes pixels of a raster layer in place inside `area` (document space) and records an undo patch.
    /// `body` gets the bitmap and the offset of its corner in the document.
    public func pixelEdit(_ l: Layer, _ area: IntRect, _ label: String, _ body: (Bitmap, Int, Int) -> Void) {
        guard let area = area.intersection(bounds) else { return }
        let before = capture()
        let grew = cover(l, area)
        guard let b = l.props.bitmap, let r = area.offset(-l.x, -l.y).intersection(b.bounds) else { return }
        let old = b.crop(r)
        body(b, l.x, l.y)
        let patch = PixelCommand(label: label, layer: l, rect: r, before: old, after: b.crop(r))
        l.bump()
        history.push(grew ? CompoundCommand(label: label, parts: [SnapshotCommand(label: label, doc: self, before: before, after: capture()), patch]) : patch)
        onChange?(l.hasStyles || inStyledGroup(l) ? nil : area); onLayers?()
    }
    public func maskEdit(_ l: Layer, _ area: IntRect, _ label: String, _ body: (Mask) -> Void) {
        guard let m = l.props.mask, let r = area.intersection(bounds) else { return }
        let old = m.crop(r)
        body(m)
        l.bump()
        history.push(MaskCommand(label: label, layer: l, rect: r, before: old, after: m.crop(r)))
        onChange?(inStyledGroup(l) ? nil : r); onLayers?()
    }
    /// True when an edit inside this layer can change the look of a styled group around it anywhere.
    public func inStyledGroup(_ l: Layer) -> Bool {
        var p = parent(of: l)
        while let g = p { if g.hasStyles { return true }; p = parent(of: g) }
        return false
    }

    /// Grows a raster layer's bitmap to contain `area`. Returns true if the bitmap was replaced.
    @discardableResult func cover(_ l: Layer, _ area: IntRect) -> Bool {
        guard let b = l.props.bitmap, let f = l.frame else {
            l.props.bitmap = Bitmap(area.w, area.h); l.props.x = area.x; l.props.y = area.y; l.bump()
            return true
        }
        let u = f.union(area)
        if u == f { return false }
        let n = Bitmap(u.w, u.h)
        n.paste(b, f.x - u.x, f.y - u.y)
        l.props.bitmap = n; l.props.x = u.x; l.props.y = u.y; l.bump()
        return true
    }
}

// MARK: - history

protocol Command: AnyObject {
    var label: String { get }
    func undo()
    func redo()
    /// Document area the command changes, when it changes nothing else.
    var area: IntRect? { get }
    /// Calls `f` with every buffer the command keeps alive.
    func buffers(_ f: (AnyObject, Int) -> Void)
}

private final class SnapshotCommand: Command {
    let label: String, before, after: DocState
    unowned let doc: Doc
    init(label: String, doc: Doc, before: DocState, after: DocState) { self.label = label; self.doc = doc; self.before = before; self.after = after }
    func undo() { doc.restore(before) }
    func redo() { doc.restore(after) }
    var area: IntRect? { nil }
    func buffers(_ f: (AnyObject, Int) -> Void) {
        for s in [before, after] {
            if let m = s.selection { f(m, m.w * m.h) }
            s.forEachProps { p in
                if let b = p.bitmap { f(b, b.byteCount) }
                if let m = p.mask { f(m, m.w * m.h) }
            }
        }
    }
}
private final class PixelCommand: Command {
    let label: String, layer: Layer, rect: IntRect, before, after: Bitmap
    init(label: String, layer: Layer, rect: IntRect, before: Bitmap, after: Bitmap) { self.label = label; self.layer = layer; self.rect = rect; self.before = before; self.after = after }
    func undo() { layer.props.bitmap?.paste(before, rect.x, rect.y); layer.bump() }
    func redo() { layer.props.bitmap?.paste(after, rect.x, rect.y); layer.bump() }
    var area: IntRect? { layer.hasStyles ? nil : rect.offset(layer.x, layer.y) }
    func buffers(_ f: (AnyObject, Int) -> Void) { f(before, before.byteCount); f(after, after.byteCount) }
}
private final class MaskCommand: Command {
    let label: String, layer: Layer, rect: IntRect, before, after: Mask
    init(label: String, layer: Layer, rect: IntRect, before: Mask, after: Mask) { self.label = label; self.layer = layer; self.rect = rect; self.before = before; self.after = after }
    func undo() { layer.props.mask?.paste(before, rect.x, rect.y); layer.bump() }
    func redo() { layer.props.mask?.paste(after, rect.x, rect.y); layer.bump() }
    var area: IntRect? { rect }
    func buffers(_ f: (AnyObject, Int) -> Void) { f(before, before.w * before.h); f(after, after.w * after.h) }
}
private final class CompoundCommand: Command {
    let label: String, parts: [any Command]
    init(label: String, parts: [any Command]) { self.label = label; self.parts = parts }
    func undo() { parts.reversed().forEach { $0.undo() } }
    func redo() { parts.forEach { $0.redo() } }
    var area: IntRect? { nil }
    func buffers(_ f: (AnyObject, Int) -> Void) { parts.forEach { $0.buffers(f) } }
}

public final class History {
    private unowned let doc: Doc
    private var stack: [any Command] = []
    /// Number of applied steps.
    public private(set) var index = 0
    public static let maxSteps = 80
    /// Oldest steps are dropped when undo data passes this many bytes.
    public var memoryLimit = 500_000_000

    init(_ d: Doc) { doc = d }
    public var labels: [String] { stack.map(\.label) }
    public var canUndo: Bool { index > 0 }
    public var canRedo: Bool { index < stack.count }
    public var undoLabel: String? { canUndo ? stack[index - 1].label : nil }
    public var redoLabel: String? { canRedo ? stack[index].label : nil }

    /// Bytes kept only for undo: buffers the document itself still uses are not counted.
    public var bytes: Int { cost(stack) }
    private func cost(_ s: [any Command]) -> Int {
        var seen = Set<ObjectIdentifier>(), n = 0
        for l in doc.all {
            if let b = l.props.bitmap { seen.insert(ObjectIdentifier(b)) }
            if let m = l.props.mask { seen.insert(ObjectIdentifier(m)) }
        }
        for c in s { c.buffers { o, size in if seen.insert(ObjectIdentifier(o)).inserted { n += size } } }
        return n
    }

    func push(_ c: any Command) {
        stack.removeSubrange(index...)
        stack.append(c)
        if stack.count > Self.maxSteps { stack.removeFirst() }
        while stack.count > 1, cost(stack) > memoryLimit { stack.removeFirst() }
        index = stack.count
        doc.dirty = true
    }
    /// Frees memory by forgetting all but the latest steps.
    public func trim(to n: Int) {
        let drop = max(0, index - n)
        stack.removeFirst(drop); index -= drop
        doc.onLayers?()
    }
    public func undo() { if canUndo { index -= 1; let c = stack[index]; c.undo(); changed(c) } }
    public func redo() { if canRedo { let c = stack[index]; index += 1; c.redo(); changed(c) } }
    public func jump(to n: Int) {
        while index > max(0, n) { index -= 1; stack[index].undo() }
        while index < min(stack.count, n) { stack[index].redo(); index += 1 }
        doc.dirty = true; doc.onLayers?(); doc.onChange?(nil)
    }
    private func changed(_ c: any Command) {
        doc.dirty = true
        let styled = doc.all.contains { $0.isGroup && $0.hasStyles }
        doc.onLayers?(); doc.onChange?(styled ? nil : c.area)
    }
}
