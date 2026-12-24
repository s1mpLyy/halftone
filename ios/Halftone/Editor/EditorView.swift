import HalftoneCore
import PhotosUI
import SwiftUI

private struct CanvasHost: UIViewRepresentable {
    let model: EditorModel
    func makeUIView(context: Context) -> CanvasView { model.canvas }
    func updateUIView(_ v: CanvasView, context: Context) {}
}

/// Shows the layers panel, a column beside the picture where there's room and a sheet on iPhone, and the editor's other sheets.
/// On iPhone they share one sheet, because a second one can't open while the first is up: the new one takes its place.
/// Not an inspector: in this pushed view it and any nested navigation stack make the outer stack drop the editor right after it opens, on iPhone and iPad.
private struct PanelPresenter: ViewModifier {
    @Bindable var model: EditorModel
    let wide: Bool
    private enum Panel: Identifiable {
        case layers, other(EditorSheet)
        var id: String { switch self { case .layers: "layers"; case .other(let s): s.id } }
    }
    private var panel: Binding<Panel?> {
        Binding { model.sheet.map(Panel.other) ?? (model.showPanel ? .layers : nil) } set: { if $0 == nil { model.sheet = nil; model.showPanel = false } }
    }
    func body(content: Content) -> some View {
        if wide {
            HStack(spacing: 0) {
                content
                if model.showPanel { SidePanel(model: model, column: true).frame(width: 320).transition(.move(edge: .trailing)) }
            }
            .animation(.snappy, value: model.showPanel)
            .sheet(item: $model.sheet) { EditorSheetView(sheet: $0, model: model) }
        } else {
            content.sheet(item: panel) {
                switch $0 {
                case .layers:
                    SidePanel(model: model)
                        .presentationDetents([.medium, .large])
                        .presentationBackgroundInteraction(.enabled(upThrough: .medium))
                        .presentationContentInteraction(.scrolls)
                        .presentationBackground(.thickMaterial) // clear glass over a bright photo makes the text hard to read
                case .other(let s): EditorSheetView(sheet: s, model: model)
                }
            }
            .onChange(of: model.sheet) { _, s in if s != nil { model.showPanel = false } }
        }
    }
}

struct EditorView: View {
    @Bindable var model: EditorModel
    @Environment(\.horizontalSizeClass) private var width
    @Environment(\.verticalSizeClass) private var height
    @Environment(\.scenePhase) private var phase
    @Environment(\.dismiss) private var dismiss
    @State private var placing = false
    @State private var placed: PhotosPickerItem?
    private var wide: Bool { width == .regular }

    var body: some View {
        CanvasHost(model: model)
            .ignoresSafeArea()
            .overlay(alignment: .leading) { if wide, model.session == nil { ToolStrip(model: model, axis: .vertical).padding(.leading, 12).padding(.vertical, 8) } }
            .overlay(alignment: .bottom) { controls }
            .overlay(alignment: .top) { messages }
            .background(Color(white: 0.07))
            .navigationBarTitleDisplayMode(.inline)
            .navigationBarBackButtonHidden(true)
            .toolbar { toolbar }
            .toolbarBackground(.hidden, for: .navigationBar)
            .modifier(PanelPresenter(model: model, wide: wide))
            .onChange(of: model.showPanel || model.sheet == .effects) { _, on in model.canvas.sheetInset = on && (!wide || model.sheet == .effects) && height == .regular ? model.canvas.bounds.height * 0.53 : 0 }
            .photosPicker(isPresented: $placing, selection: $placed, matching: .images)
            .onChange(of: placed) { _, item in
                guard let item else { return }
                placed = nil
                Task { if let d = try? await item.loadTransferable(type: Data.self) { model.place(d, name: "Photo") } else { model.toast("The photo couldn’t be loaded") } }
            }
            .alert("Note", isPresented: Binding(get: { model.notice != nil }, set: { if !$0 { model.notice = nil } })) { Button("OK") {} } message: { Text(model.notice ?? "") }
            .environment(\.colorScheme, .dark)
            .preferredColorScheme(.dark) // like Photos, so the picture isn't judged against a bright frame
            .focusedSceneValue(\.editor, model)
            .onAppear { model.sideInset = wide ? 64 : 0; UIApplication.shared.isIdleTimerDisabled = false }
            .onChange(of: model.session == nil) { _, tools in model.sideInset = wide && tools ? 64 : 0; model.canvas.refit() } // the tools hide during an edit
            .onChange(of: wide) { model.sideInset = wide ? 64 : 0; model.canvas.fit() }
            .onChange(of: phase) { _, p in if p == .background { model.saveInBackground() } }
            .sensoryFeedback(.selection, trigger: model.toolID)
    }

    private var controls: some View {
        // side by side in landscape on iPhone, where height is scarce
        let low = !wide && height == .compact && model.session == nil
        // and an edit's panel goes beside the picture instead of below it
        let beside = !wide && height == .compact && model.session != nil
        return (low ? AnyLayout(HStackLayout(alignment: .bottom, spacing: 10)) : AnyLayout(VStackLayout(spacing: 10))) {
            if let s = model.session { SessionPanel(session: s, model: model) } else {
                if !low { EditorTips() }
                ToolOptions(model: model)
                if !wide { ToolStrip(model: model, axis: .horizontal) }
            }
        }
        .padding(.horizontal, 12)
        .padding(.leading, wide && model.session == nil ? 64 : 0)
        .padding(.bottom, 8)
        .frame(maxWidth: low ? .infinity : beside ? 380 : 760)
        .dynamicTypeSize(...DynamicTypeSize.accessibility2) // leaves room for the picture
        .onGeometryChange(for: CGFloat.self) { p in beside ? p.safeAreaInsets.bottom : p.size.height + p.safeAreaInsets.bottom + 34 } action: { model.canvas.bottomInset = $0 }
        .onChange(of: beside, initial: true) { model.canvas.trailingInset = beside ? 372 : 0 }
        .frame(maxWidth: .infinity, alignment: beside ? .trailing : .center)
    }

    private var messages: some View {
        VStack {
            if let b = model.busy {
                HStack(spacing: 10) { ProgressView(); Text(b) }.font(.subheadline).padding(.horizontal, 16).padding(.vertical, 10).glass(in: .capsule)
            } else if let t = model.toastText {
                Text(t).font(.subheadline).multilineTextAlignment(.center).padding(.horizontal, 16).padding(.vertical, 10).glass(in: .rect(cornerRadius: 20))
                    .transition(.opacity.combined(with: .move(edge: .top))).accessibilityIdentifier("toast")
            }
        }
        .padding(.top, 8).padding(.horizontal, 24)
        .allowsHitTesting(false)
    }

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        if let s = model.session {
            ToolbarItem(placement: .cancellationAction) { Button("Cancel", systemImage: "xmark") { model.finishSession(apply: false) }.keyboardShortcut(.cancelAction) }
            ToolbarItem(placement: .principal) { Text(s.title).font(.headline) }
            ToolbarItem(placement: .confirmationAction) { Button("Done", systemImage: "checkmark") { model.finishSession(apply: true) }.keyboardShortcut(.defaultAction) }
        } else {
            let _ = model.rev
            ToolbarItem(placement: .topBarLeading) {
                Button("Back", systemImage: "chevron.backward") { model.closePath(false); Task { await model.save(); dismiss() } }
            }
            ToolbarGap(placement: .topBarLeading)
            ToolbarItemGroup(placement: .topBarLeading) {
                Button("Undo", systemImage: "arrow.uturn.backward") { model.undo() }.disabled(!model.doc.history.canUndo)
                Button("Redo", systemImage: "arrow.uturn.forward") { model.redo() }.disabled(!model.doc.history.canRedo)
            }
            if wide { ToolbarItem(placement: .principal) { Text(model.url.deletingPathExtension().lastPathComponent).font(.headline).lineLimit(1) } }
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button("Layers", systemImage: "square.3.layers.3d") { model.showPanel.toggle() }
                Menu("More", systemImage: "ellipsis") { MoreMenu(model: model, place: { if !wide { model.showPanel = false }; placing = true }) }
            }
            ToolbarGap(placement: .topBarTrailing)
            ToolbarItem(placement: .topBarTrailing) { Button("Export", systemImage: "square.and.arrow.up") { model.sheet = .export } }
        }
    }
}

// MARK: - tool strip

/// The floating row (or column, on iPad) of tools.
struct ToolStrip: View {
    @Bindable var model: EditorModel
    let axis: Axis
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private var stack: AnyLayout { axis == .horizontal ? AnyLayout(HStackLayout(spacing: 2)) : AnyLayout(VStackLayout(spacing: 2)) }

    var body: some View {
        GlassGroup {
            stack {
                ScrollViewReader { scroll in
                    ScrollView(axis == .horizontal ? .horizontal : .vertical) {
                        stack {
                            ForEach(ToolID.sections) { s in
                                if s.id != ToolID.sections[0].id { divider }
                                ForEach(s.items, id: \.self) { item($0) }
                            }
                        }
                        .padding(4)
                    }
                    .scrollIndicators(.hidden)
                    .scrollBounceBehavior(.basedOnSize, axes: axis == .horizontal ? .horizontal : .vertical)
                    // the tool in hand stays in sight, however it was picked; a photo opens with Presets in sight instead
                    .onChange(of: model.toolID) { _, t in withAnimation(reduceMotion ? nil : .snappy) { scroll.scrollTo(StripItem.tools(t.group)) } }
                    .onAppear { if model.toolID != .move { scroll.scrollTo(StripItem.tools(model.toolID.group)) } }
                }
                // at the end, near the thumb, and always in sight
                divider
                ColorSwatches(model: model, axis: axis).padding(axis == .horizontal ? .trailing : .bottom, 8)
            }
            .buttonStyle(.plain)
            .fixedSize(horizontal: axis == .vertical, vertical: axis == .horizontal)
            .clipShape(.rect(cornerRadius: 28))
            .glass(in: .rect(cornerRadius: 28))
        }
    }

    private var divider: some View { Capsule().fill(.quaternary).frame(width: axis == .horizontal ? 1 : 24, height: axis == .horizontal ? 24 : 1).padding(4) }
    @ViewBuilder private func item(_ i: StripItem) -> some View {
        switch i {
        case .presets: Button { model.openPresets() } label: { StripIcon(name: "wand.and.stars") }.accessibilityLabel("Presets")
        case .adjust: Menu { AdjustmentMenu(model: model) } label: { StripIcon(name: "slider.horizontal.3") }.accessibilityLabel("Adjust")
        case .filters: Menu { FilterMenu(model: model) } label: { StripIcon(name: "camera.filters") }.accessibilityLabel("Filters")
        case .crop: Button { model.begin(CropSession(model)) } label: { StripIcon(name: "crop.rotate") }.accessibilityLabel("Crop")
        case .transform: Button { model.beginTransform() } label: { StripIcon(name: "skew") }.accessibilityLabel("Transform")
        case .tools(let g): ToolButton(tool: g.contains(model.toolID) ? model.toolID : model.groupTool[g[0]] ?? g[0], group: g, model: model)
        }
    }
}

private struct StripIcon: View {
    let name: String
    var selected = false, more = false
    var body: some View {
        Image(systemName: name)
            .font(.system(size: 19, weight: .medium))
            .frame(width: 44, height: 44)
            .foregroundStyle(selected ? AnyShapeStyle(.black) : AnyShapeStyle(.primary))
            .background { if selected { Circle().fill(Color.brand) } }
            .overlay(alignment: .bottomTrailing) {
                if more { Image(systemName: "triangle.fill").font(.system(size: 5)).rotationEffect(.degrees(135)).foregroundStyle(selected ? AnyShapeStyle(.black) : AnyShapeStyle(.secondary)).padding(8) }
            }
            .contentShape(.rect)
    }
}

/// Tap to use the tool; touch and hold for the others that share its place.
private struct ToolButton: View {
    let tool: ToolID, group: [ToolID]
    let model: EditorModel
    var body: some View {
        let selected = model.toolID == tool
        Group {
            if group.count > 1 {
                Menu {
                    ForEach(group) { t in Button(t.label, systemImage: t.icon) { model.select(tool: t) } }
                } label: { StripIcon(name: tool.icon, selected: selected, more: true) } primaryAction: { model.select(tool: tool) }
            } else {
                Button { model.select(tool: tool) } label: { StripIcon(name: tool.icon, selected: selected) }
            }
        }
        .help(tool.about)
        .accessibilityLabel(tool.label)
        .accessibilityIdentifier("tool-\(group[0].rawValue)")
        .accessibilityAddTraits(selected ? .isSelected : [])
        .hoverEffect(.highlight)
    }
}

/// Foreground and background colour, and a way to swap them.
private struct ColorSwatches: View {
    @Bindable var model: EditorModel
    let axis: Axis
    @State private var editing = false
    var body: some View {
        Button { editing = true } label: {
            ZStack {
                Circle().fill(Color(model.bg)).stroke(.white.opacity(0.7), lineWidth: 1.5).frame(width: 22).offset(x: 7, y: 7)
                Circle().fill(Color(model.fg)).stroke(.white, lineWidth: 2).frame(width: 26).offset(x: -4, y: -4)
            }
            .frame(width: 44, height: 44).contentShape(.rect)
        }
        .accessibilityLabel("Colors").accessibilityIdentifier("colors")
        .popover(isPresented: $editing) {
            VStack(spacing: 14) {
                ColorField(label: "Foreground", color: $model.fg)
                ColorField(label: "Background", color: $model.bg)
                HStack {
                    Button { swap(&model.fg, &model.bg) } label: { Label("Swap", systemImage: "arrow.left.arrow.right").foregroundStyle(Color.primary) }
                    Button { model.fg = .black; model.bg = .white } label: { Label("Reset", systemImage: "circle.lefthalf.filled").foregroundStyle(Color.primary) }
                }
                .buttonStyle(.bordered)
            }
            .padding(20).frame(width: 260)
            .presentationCompactAdaptation(.popover)
        }
    }
}

// MARK: - menus

struct AdjustmentMenu: View {
    let model: EditorModel
    private static let sections: [[AdjustType]] = [[.brightnessContrast, .levels, .curves, .exposure], [.vibrance, .hueSaturation, .colorBalance, .blackWhite], [.invert, .threshold, .posterize]]
    var body: some View {
        ForEach(Self.sections, id: \.[0]) { s in
            Section { ForEach(s, id: \.self) { t in Button(t.label, systemImage: t.icon) { model.addAdjustment(t) } } }
        }
        Section { Button("Save as Preset…", systemImage: "square.and.arrow.down") { model.savePreset() } }
    }
}
extension EditorModel {
    func addAdjustment(_ t: AdjustType) { if t == .invert { doc.newAdjustmentLayer(t) } else { begin(AdjustSession(self, new: t)) } }
}
extension AdjustType {
    var icon: String {
        switch self {
        case .brightnessContrast: "sun.max"; case .levels: "chart.bar"; case .curves: "point.topleft.down.to.point.bottomright.curvepath"; case .exposure: "plusminus.circle"; case .hueSaturation: "paintpalette"
        case .colorBalance: "slider.horizontal.3"; case .vibrance: "drop"; case .blackWhite: "circle.lefthalf.filled"; case .invert: "circle.righthalf.filled"; case .threshold: "circle.bottomhalf.filled"; case .posterize: "square.stack.3d.up"
        }
    }
}

struct FilterMenu: View {
    let model: EditorModel
    var body: some View {
        let groups = FilterType.allCases.reduce(into: [String]()) { if !$0.contains($1.group) { $0.append($1.group) } }
        ForEach(groups, id: \.self) { g in
            Section(g) { ForEach(FilterType.allCases.filter { $0.group == g }) { t in Button(t.label) { model.begin(FilterSession(model, t)) } } }
        }
        Section { Button("Liquify", systemImage: "water.waves") { model.begin(LiquifySession(liquify: model)) } }
    }
}

/// Commands that aren't tools. The iPad's menu bar shows the same ones.
struct MoreMenu: View {
    let model: EditorModel
    let place: () -> Void
    var body: some View {
        let _ = model.rev
        Section {
            Button("Place Photo", systemImage: "photo.badge.plus", action: place)
            Button("Paste", systemImage: "doc.on.clipboard") { model.paste() }
        }
        Menu("Edit", systemImage: "scissors") { EditItems(model: model) }
        Menu("Image", systemImage: "photo") { ImageItems(model: model) }
        Menu("Layer", systemImage: "square.3.layers.3d") { LayerItems(model: model) }
        Menu("Select", systemImage: "rectangle.dashed") { SelectItems(model: model) }
        Menu("View", systemImage: "eye") { ViewItems(model: model) }
        Section { Button("Tool Guide", systemImage: "questionmark.circle") { model.sheet = .guide } }
    }
}

struct EditItems: View {
    let model: EditorModel
    var body: some View {
        Section {
            Button("Cut", systemImage: "scissors") { model.copy(cut: true) }.keyboardShortcut("x")
            Button("Copy", systemImage: "doc.on.doc") { model.copy() }.keyboardShortcut("c")
            Button("Copy Merged", systemImage: "square.on.square") { model.copy(merged: true) }.keyboardShortcut("c", modifiers: [.command, .shift])
            Button("Paste", systemImage: "doc.on.clipboard") { model.paste() }.keyboardShortcut("v")
            Button("Clear", systemImage: "delete.left") { if let p = model.doc.paintProblem() { model.toast(p) } else { model.doc.clearPixels() } }.keyboardShortcut(.delete, modifiers: [])
        }
        Section {
            Button("Fill…", systemImage: "drop.fill") { model.sheet = .fill }
            Button("Stroke Selection…", systemImage: "square.dashed") { model.sheet = .stroke }.disabled(model.doc.selection == nil)
            Button("Transform", systemImage: "skew") { model.beginTransform() }.keyboardShortcut("t")
        }
    }
}
struct ImageItems: View {
    let model: EditorModel
    var body: some View {
        Section {
            Button("Image Size…", systemImage: "arrow.up.left.and.arrow.down.right") { model.sheet = .imageSize }.keyboardShortcut("i", modifiers: [.command, .option])
            Button("Canvas Size…", systemImage: "square.resize") { model.sheet = .canvasSize }.keyboardShortcut("c", modifiers: [.command, .option])
        }
        Section {
            Button("Rotate Right", systemImage: "rotate.right") { model.perform { try model.doc.rotate(90) } }
            Button("Rotate Left", systemImage: "rotate.left") { model.perform { try model.doc.rotate(-90) } }
            Button("Rotate by Angle…", systemImage: "angle") { model.sheet = .rotate }
            Button("Flip Horizontal", systemImage: "arrow.left.and.right.righttriangle.left.righttriangle.right") { model.perform { try model.doc.flip(horizontal: true) } }
            Button("Flip Vertical", systemImage: "arrow.up.and.down.righttriangle.up.righttriangle.down") { model.perform { try model.doc.flip(horizontal: false) } }
        }
        Section {
            Button("Crop to Selection", systemImage: "crop") { model.perform { try model.doc.cropToSelection() } }.disabled(model.doc.selection == nil)
            Button("Trim Transparent Edges", systemImage: "scissors") { model.perform { try model.doc.trim() } }
        }
    }
}
struct LayerItems: View {
    let model: EditorModel
    var body: some View {
        let d = model.doc, l = d.active
        Section {
            Button("New Layer", systemImage: "plus.square") { d.newLayer() }.keyboardShortcut("n", modifiers: [.command, .shift])
            Button("New Group", systemImage: "folder.badge.plus") { d.newGroup() }
            Button("Duplicate", systemImage: "plus.square.on.square") { d.duplicateActive() }.keyboardShortcut("j")
            Button("Layer from Selection", systemImage: "square.on.square.dashed") { model.perform { try d.layerViaCopy(cut: false) } }.disabled(d.selection == nil)
            Button("Cut Selection to Layer", systemImage: "scissors") { model.perform { try d.layerViaCopy(cut: true) } }.keyboardShortcut("j", modifiers: [.command, .shift]).disabled(d.selection == nil)
        }
        Section {
            Button("Remove Background", systemImage: "person.and.background.dotted") { model.removeBackground() }.disabled(l?.kind != .raster)
            Button("Effects…", systemImage: "sparkles") { model.sheet = .effects }.disabled(l == nil || l?.kind == .adjustment)
            Menu("Mask", systemImage: "circle.rectangle.filled.pattern.diagonalline") { MaskItems(model: model) }.disabled(l == nil)
            Button(l?.clip == true ? "Release Clipping Mask" : "Clip to Layer Below", systemImage: "arrow.turn.left.down") { if let l { d.set("Clipping Mask", l, \.clip, !l.clip) } }
                .keyboardShortcut("g", modifiers: [.command, .option]).disabled(l == nil)
        }
        Section {
            Button("Group", systemImage: "folder") { d.groupActive() }.keyboardShortcut("g").disabled(l == nil)
            Button("Ungroup", systemImage: "folder.badge.minus") { d.ungroup() }.keyboardShortcut("g", modifiers: [.command, .shift]).disabled(l?.isGroup != true)
            Menu("Arrange", systemImage: "square.2.layers.3d") {
                Button("Bring to Front", systemImage: "square.3.layers.3d.top.filled") { d.arrange(.front) }.keyboardShortcut("]", modifiers: [.command, .shift])
                Button("Bring Forward", systemImage: "square.2.layers.3d.top.filled") { d.arrange(.forward) }.keyboardShortcut("]")
                Button("Send Backward", systemImage: "square.2.layers.3d.bottom.filled") { d.arrange(.backward) }.keyboardShortcut("[")
                Button("Send to Back", systemImage: "square.3.layers.3d.bottom.filled") { d.arrange(.back) }.keyboardShortcut("[", modifiers: [.command, .shift])
            }
        }
        Section {
            Button("Rasterize", systemImage: "squareshape.split.3x3") { d.rasterizeActive() }.disabled(l?.isVector != true)
            Button("Merge Down", systemImage: "arrow.down.to.line") { model.perform { try d.mergeDown() } }.keyboardShortcut("e").disabled(l == nil)
            Button("Merge Visible", systemImage: "square.stack.3d.down.right") { d.mergeVisible() }.keyboardShortcut("e", modifiers: [.command, .shift])
            Button("Flatten Image", systemImage: "square.stack.3d.down.forward") { d.flatten() }
        }
        Section { Button("Delete Layer", systemImage: "trash", role: .destructive) { d.deleteActive() }.disabled(l == nil) }
    }
}
struct MaskItems: View {
    let model: EditorModel
    var body: some View {
        let d = model.doc, l = d.active, has = l?.mask != nil
        Button(d.selection == nil ? "Add Mask" : "Add Mask from Selection", systemImage: "plus.circle") { d.addMask() }.disabled(has)
        Button("Add Mask That Hides All", systemImage: "circle.slash") { d.addMask(hideAll: true) }.disabled(has)
        if has, let l {
            Button(d.editMask ? "Edit Layer Pixels" : "Edit Mask", systemImage: "paintbrush") { d.editMask.toggle(); d.onLayers?() }
            Button(l.maskEnabled ? "Turn Mask Off" : "Turn Mask On", systemImage: "eye") { d.set("Toggle Mask", l, \.maskEnabled, !l.maskEnabled) }
            Button("Apply Mask", systemImage: "checkmark.circle") { model.perform { try d.applyMask() } }
            Button("Delete Mask", systemImage: "trash", role: .destructive) { d.deleteMask() }
        }
    }
}
struct SelectItems: View {
    let model: EditorModel
    var body: some View {
        let d = model.doc, none = d.selection == nil
        Section {
            Button("Select All", systemImage: "rectangle.dashed") { d.select(Mask(d.w, d.h, fill: 255), "Select All") }.keyboardShortcut("a")
            Button("Deselect", systemImage: "xmark.square") { d.select(nil, "Deselect") }.keyboardShortcut("d").disabled(none)
            Button("Invert Selection", systemImage: "rectangle.righthalf.inset.filled") { d.select(d.selection.map(Select.invert) ?? Mask(d.w, d.h, fill: 255), "Inverse") }.keyboardShortcut("i", modifiers: [.command, .shift])
        }
        Section {
            Button("Subject", systemImage: "person.crop.rectangle") { model.selectSubject() }
            Button("Layer Pixels", systemImage: "square.dashed.inset.filled") { if let l = d.active { d.select(d.renderAlone(l).alphaMask(), "Select Layer Pixels") } }
            Button("Color Range…", systemImage: "eyedropper.halffull") { model.sheet = .colorRange }
            Button("Modify…", systemImage: "arrow.up.left.and.down.right.and.arrow.up.right.and.down.left") { model.sheet = .modify }.disabled(none)
        }
    }
}
struct ViewItems: View {
    @Bindable var model: EditorModel
    var body: some View {
        Section("Zoom: \(model.zoomPercent)%") {
            Button("Fit on Screen", systemImage: "arrow.down.right.and.arrow.up.left") { model.canvas.fit(animated: true) }.keyboardShortcut("0")
            Button("Actual Size", systemImage: "1.magnifyingglass") { model.canvas.actualSize() }.keyboardShortcut("1")
            Button("Zoom In", systemImage: "plus.magnifyingglass") { model.canvas.zoomBy(1.5) }.keyboardShortcut("+")
            Button("Zoom Out", systemImage: "minus.magnifyingglass") { model.canvas.zoomBy(1 / 1.5) }.keyboardShortcut("-")
        }
        Section {
            Toggle("Grid", systemImage: "grid", isOn: $model.showGrid)
            Picker("Grid Size", systemImage: "ruler", selection: $model.gridSize) { ForEach([8, 16, 32, 50, 64, 100], id: \.self) { Text("\($0) px").tag($0) } }.pickerStyle(.menu)
        }
        Section {
            Toggle("Guides", systemImage: "squareshape.split.2x2", isOn: $model.showGuides)
            Button("Add Center Guides", systemImage: "plus.viewfinder") { let d = model.doc; d.transact("New Guides") { d.guidesV.append(Double(d.w) / 2); d.guidesH.append(Double(d.h) / 2) }; model.showGuides = true }
            Button("Clear Guides", systemImage: "xmark") { let d = model.doc; d.transact("Clear Guides") { d.guidesV = []; d.guidesH = [] } }.disabled(model.doc.guidesV.isEmpty && model.doc.guidesH.isEmpty)
        }
    }
}

// MARK: - menu bar and keyboard

private struct EditorKey: FocusedValueKey { typealias Value = EditorModel }
extension FocusedValues { var editor: EditorModel? { get { self[EditorKey.self] } set { self[EditorKey.self] = newValue } } }

struct EditorCommands: Commands {
    @FocusedValue(\.editor) private var model
    private var open: EditorModel? { model?.session == nil ? model : nil }
    var body: some Commands {
        CommandGroup(replacing: .undoRedo) {
            Button("Undo") { open?.undo() }.keyboardShortcut("z").disabled(open == nil)
            Button("Redo") { open?.redo() }.keyboardShortcut("z", modifiers: [.command, .shift]).disabled(open == nil)
        }
        CommandGroup(replacing: .pasteboard) { if let m = open { EditItems(model: m) } }
        CommandGroup(replacing: .importExport) { Button("Export…") { open?.sheet = .export }.keyboardShortcut("e", modifiers: [.command, .option]).disabled(open == nil) }
        CommandMenu("Image") { if let m = open { ImageItems(model: m) } }
        CommandMenu("Layer") { if let m = open { LayerItems(model: m) } }
        CommandMenu("Select") { if let m = open { SelectItems(model: m) } }
        CommandGroup(before: .toolbar) { if let m = open { ViewItems(model: m) } }
        CommandGroup(replacing: .help) { Button("Tool Guide") { open?.sheet = .guide }.disabled(open == nil) }
        CommandMenu("Tools") {
            if let m = open {
                ForEach(Self.keys, id: \.0) { t, k in Button(t.label, systemImage: t.icon) { m.select(tool: t) }.keyboardShortcut(k, modifiers: []) }
                Button("Smaller Brush") { m.scaleBrush(1 / 1.2) }.keyboardShortcut("[", modifiers: [])
                Button("Larger Brush") { m.scaleBrush(1.2) }.keyboardShortcut("]", modifiers: [])
                Button("Swap Colors") { swap(&m.fg, &m.bg) }.keyboardShortcut("x", modifiers: [])
            }
        }
    }
    private static let keys: [(ToolID, KeyEquivalent)] = ToolID.groups.joined().compactMap { t in letters.first { $0.0 == t } }
    private static let letters: [(ToolID, KeyEquivalent)] = [(.move, "v"), (.marquee, "m"), (.lasso, "l"), (.wand, "w"), (.eyedropper, "i"), (.spotHeal, "j"), (.clone, "s"), (.brush, "b"), (.eraser, "e"), (.gradient, "g"), (.blur, "r"),
                                                              (.dodge, "o"), (.text, "t"), (.pen, "p"), (.rectShape, "u"), (.hand, "h")]
}
extension EditorModel {
    func scaleBrush(_ k: Double) {
        guard toolID.isBrush else { return }
        var b = brush(toolID); b.size = max(1, (k > 1 ? (b.size * k).rounded(.up) : (b.size * k).rounded(.down)).clamped(1, 1000)); setBrush(toolID, b)
        canvas.refreshOverlay()
    }
}
