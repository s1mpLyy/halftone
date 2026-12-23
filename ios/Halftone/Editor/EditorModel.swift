import HalftoneCore
import SwiftUI

/// Everything the editor's screens show and change: the document, the current tool and its settings.
@MainActor @Observable final class EditorModel: Hashable {
    nonisolated static func == (a: EditorModel, b: EditorModel) -> Bool { a === b }
    nonisolated func hash(into h: inout Hasher) { h.combine(ObjectIdentifier(self)) }

    @ObservationIgnored let doc: Doc
    @ObservationIgnored private(set) var url: URL
    @ObservationIgnored private let library: Library
    @ObservationIgnored private(set) lazy var canvas = CanvasView(model: self)
    /// Goes up whenever the document's layers, selection or history change, so views that read it update.
    var rev = 0
    /// Goes up when the picture has been redrawn after a change.
    private(set) var pictureRev = 0

    // MARK: tools

    private(set) var toolID = ToolID.move
    @ObservationIgnored private lazy var tool: CanvasHandler = makeTool(.move, self)
    private(set) var session: Session?
    /// Whatever touches go to.
    var handler: CanvasHandler { session ?? tool }
    /// The last tool used in each group, shown in the toolbar.
    private(set) var groupTool: [ToolID: ToolID] = [:]

    var fg = RGB.black
    var bg = RGB.white
    private var brushes: [ToolID: BrushSettings] = [:]
    private var strengths: [ToolID: Double] = [:]
    var toneRange = ToneRange.midtones
    var aligned = true
    var settingSource = true
    /// Tools that look at colours use the whole picture instead of the active layer.
    var sampleAll = false
    var selectionMode = SelectionMode.new
    var feather = 0.0
    var tolerance = 32.0
    var contiguous = true
    var gradientStyle = GradientStyle.linear
    var gradientColors = GradientFill.Colors.foregroundToBackground
    var gradientReverse = false
    var fillOpacity = 1.0
    var shapeFill = true
    var shapeStroke = false
    var shapeStrokeColor = RGB.black
    var shapeStrokeWidth = 6.0
    var shapeRadius = 0.0
    var shapeSides = 6
    var shapeSquare = false
    var pathOpen = false
    var autoSelect = false
    var pickBackground = false
    var textStyle: TextData = { var t = TextData(); t.size = 96; return t }()

    // MARK: view

    var showGuides = true { didSet { canvas.refreshOverlay() } }
    var showGrid = false { didSet { canvas.refreshOverlay() } }
    var gridSize = 32 { didSet { canvas.refreshOverlay() } }
    var zoomPercent = 100
    /// Space on the left taken by the iPad's toolbar.
    @ObservationIgnored var sideInset: CGFloat = 0
    var fingerPans: Bool {
        session == nil && toolID == .hand
    }
    var showPanel = false
    var sheet: EditorSheet?
    /// A message that has to be dismissed.
    var notice: String?
    /// A message that goes away by itself.
    private(set) var toastText: String?
    @ObservationIgnored private var toastTask: Task<Void, Never>?
    var busy: String?

    init(doc: Doc, url: URL, library: Library) {
        self.doc = doc; self.url = url; self.library = library
        let k = (Double(max(doc.w, doc.h)) / 1500).clamped(0.4, 4) // brushes start at a useful size for the picture
        for t in ToolID.allCases where t.isBrush && t != .pencil { var b = t.defaultBrush; b.size = (b.size * k).rounded(); brushes[t] = b }
        textStyle.size = (Double(min(doc.w, doc.h)) / 10).rounded().clamped(8, 600)
        shapeStrokeWidth = (6 * k).rounded()
        doc.onLayers = { [weak self] in
            guard let self else { return }
            if self.doc.history.canUndo { GesturesTip.edited.sendDonation() }
            self.rev += 1; self.needsSave = true; self.canvas.refreshOverlay(); self.saveSoon()
        }
        doc.onChange = { [weak self] r in self?.canvas.invalidate(r) }
    }

    func brush(_ t: ToolID) -> BrushSettings { brushes[t] ?? t.defaultBrush }
    func setBrush(_ t: ToolID, _ b: BrushSettings) { brushes[t] = b }
    func strength(_ t: ToolID) -> Double { strengths[t] ?? t.defaultStrength }
    func setStrength(_ t: ToolID, _ v: Double) { strengths[t] = v }

    func select(tool id: ToolID) {
        if session != nil { finishSession(apply: true) }
        if id == toolID { return }
        tool.leave()
        toolID = id; groupTool[id.group[0]] = id
        tool = makeTool(id, self)
        if id == .clone || id == .heal { settingSource = true }
        canvas.refreshOverlay()
        let new = AppTips.isFirstUse(of: id)
        if let h = id.hint { toast(h) } else if new { toast("\(id.label): \(id.about)") }
        MoreToolsTip.pickedTool.sendDonation()
    }
    /// The open pen path or polygon.
    func closePath(_ closed: Bool = true) {
        if let t = tool as? PenTool { t.finish(closed: closed) } else { (tool as? PolygonLassoTool)?.close() }
        canvas.refreshOverlay()
    }
    func discardPath() { (tool as? PolygonLassoTool)?.leave(); if tool is PenTool { tool = makeTool(.pen, self); pathOpen = false }; canvas.refreshOverlay() }

    func begin(_ s: Session?) {
        guard let s else { return }
        if session != nil { finishSession(apply: true) }
        tool.leave()
        withAnimation(.snappy) { session = s }
        showPanel = false
        canvas.refreshOverlay()
    }
    func finishSession(apply: Bool) {
        guard let s = session else { return }
        if apply { s.apply() } else { s.cancel() }
        if apply, s is AdjustSession || s is PresetSession { LayersTip.adjusted.sendDonation() }
        withAnimation(.snappy) { session = nil }
        rev += 1
        canvas.refreshOverlay()
    }
    func beginTransform() { perform { begin(try TransformEdit.make(self)) } }
    func edit(_ l: Layer) {
        doc.activeId = l.id; rev += 1
        if l.kind == .adjustment, l.adjust?.type != .invert { begin(AdjustSession(self, editing: l)) } else if l.kind == .text { begin(TextSession(self, layer: l, at: Pt(0, 0))) }
    }

    // MARK: actions

    /// Runs something that can fail with a message for the person.
    func perform(_ f: () throws -> Void) { do { try f() } catch { toast(error.localizedDescription) } }
    func undo() { if session == nil, doc.history.canUndo { let l = doc.history.undoLabel ?? ""; doc.history.undo(); toast("Undo \(l)") } }
    func redo() { if session == nil, doc.history.canRedo { let l = doc.history.redoLabel ?? ""; doc.history.redo(); toast("Redo \(l)") } }

    func toast(_ s: String) {
        withAnimation(.snappy) { toastText = s }
        AccessibilityNotification.Announcement(s).post()
        toastTask?.cancel()
        toastTask = Task { [weak self] in
            // the tests ask for longer with -toast-seconds, because looking at the screen can take them 5 seconds
            try? await Task.sleep(for: .seconds(max(UserDefaults.standard.double(forKey: "toast-seconds"), s.count > 45 ? 4 : 2)))
            if !Task.isCancelled { withAnimation(.snappy) { self?.toastText = nil } }
        }
    }

    /// Combines a new selection with the current one as the options say.
    func select(_ n: Mask, _ label: String) {
        if feather > 0 { doc.select(Select.combine(doc.selection, Select.feather(n, feather), selectionMode), label) } else { doc.select(Select.combine(doc.selection, n, selectionMode), label) }
        if doc.selection == nil { toast("Nothing is selected") }
    }
    func paintShape(_ s: inout ShapeData) {
        s.fill = shapeFill && s.kind != .line ? fg.hex : nil
        s.stroke = shapeStroke ? shapeStrokeColor.hex : s.kind == .line || !shapeFill ? fg.hex : nil
        s.strokeWidth = shapeStrokeWidth
    }
    /// The topmost visible layer with something at a point.
    func layer(at p: Pt) -> Layer? {
        let x = Int(p.x.rounded(.down)), y = Int(p.y.rounded(.down))
        return doc.all.reversed().first { l in
            guard !l.isGroup, l.kind != .adjustment, doc.isVisible(l), let f = l.frame, f.contains(x, y) else { return false }
            return l.bitmap!.at(x - f.x, y - f.y)[3] > 20
        }
    }

    func selectSubject(in box: IntRect? = nil) {
        canvas.finish()
        let b = canvas.picture.copy()
        analyse(b, box) { m in self.select(m, box == nil ? "Select Subject" : "Object Selection") }
    }
    func removeBackground() {
        guard let l = doc.active, l.kind == .raster else { return toast("Select a pixel layer first") }
        analyse(doc.renderAlone(l), nil) { m in if self.doc.find(l.id) != nil { self.doc.activeId = l.id; self.doc.maskActive(with: m, "Remove Background") } }
    }
    private func analyse(_ b: Bitmap, _ box: IntRect?, _ then: @escaping (Mask) -> Void) {
        busy = "Finding the subject…"
        Task {
            defer { busy = nil }
            do { if let m = try await Subject.mask(b, box: box.flatMap { $0.intersection(b.bounds) }) { then(m) } else { toast("No subject found") } } catch { toast(error.localizedDescription) }
        }
    }

    // MARK: clipboard

    func copy(merged: Bool = false, cut: Bool = false) {
        guard let b = doc.copyPixels(merged: merged), let i = b.cgImage else { return toast("There is nothing to copy") }
        UIPasteboard.general.image = UIImage(cgImage: i)
        if cut { if let p = doc.paintProblem() { toast(p) } else { doc.clearPixels() } } else { toast("Copied") }
    }
    func paste() {
        guard let i = UIPasteboard.general.image, let d = i.pngData(), let b = try? ImportedFile.bitmap(d).bitmap else { return toast("There is no image to paste") }
        doc.place(b, name: "Pasted Image", label: "Paste")
    }
    func place(_ data: Data, name: String) { perform { doc.place(try ImportedFile.bitmap(data).bitmap, name: name); select(tool: .move) } }

    // MARK: saving

    var needsSave = false
    @ObservationIgnored private let cache = Project.Cache()
    @ObservationIgnored private var saveTask: Task<Void, Never>?
    @ObservationIgnored private var timer: Task<Void, Never>?

    func pictureSettled() { pictureRev += 1 }

    private func saveSoon() {
        timer?.cancel()
        timer = Task { [weak self] in
            try? await Task.sleep(for: .seconds(8))
            if !Task.isCancelled { await self?.save() }
        }
    }
    /// Writes the project if it changed. An edit that is still open isn't included.
    func save() async {
        await saveTask?.value
        guard needsSave, session == nil else { return }
        needsSave = false
        canvas.finish()
        let snap = Project.snapshot(doc, cache: cache), to = url, thumb = library.thumbURL(url), cache = SendableBox(cache)
        let k = min(1, 480 / Double(max(doc.w, doc.h)))
        let small = resized(canvas.picture, max(1, Int(Double(doc.w) * k)), max(1, Int(Double(doc.h) * k)))
        let work = Task.detached(priority: .utility) { () -> String? in
            do {
                try Project.encode(snap, codec: PNGCodec(), cache: cache.value).write(to: to, options: .atomic)
                try? PNGCodec().encodePNG(small).write(to: thumb, options: .atomic)
                return nil
            } catch { return error.localizedDescription }
        }
        saveTask = Task { [weak self] in if let e = await work.value { self?.needsSave = true; self?.notice = "The project couldn’t be saved. \(e)" } }
        await saveTask?.value
    }
    /// Saves with extra time from the system when the app goes to the background.
    func saveInBackground() {
        let id = UIApplication.shared.beginBackgroundTask()
        Task { await save(); UIApplication.shared.endBackgroundTask(id) }
    }
}

struct SendableBox<T>: @unchecked Sendable { let value: T; init(_ v: T) { value = v } }

enum EditorSheet: String, Identifiable {
    case imageSize, canvasSize, rotate, fill, stroke, modify, colorRange, export, effects, guide
    var id: String { rawValue }
}
