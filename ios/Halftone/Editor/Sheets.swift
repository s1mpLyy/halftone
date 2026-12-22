import HalftoneCore
import Photos
import SwiftUI

struct EditorSheetView: View {
    let sheet: EditorSheet
    let model: EditorModel
    var body: some View {
        Group {
            switch sheet {
            case .imageSize: ImageSizeSheet(model: model)
            case .canvasSize: CanvasSizeSheet(model: model)
            case .rotate: RotateSheet(model: model)
            case .fill: FillSheet(model: model)
            case .stroke: StrokeSheet(model: model)
            case .modify: ModifySheet(model: model)
            case .colorRange: ColorRangeSheet(model: model)
            case .export: ExportSheet(model: model)
            case .effects: EffectsSheet(model: model)
            case .guide: ToolGuide { model.select(tool: $0) }
            }
        }
        .presentationDetents(sheet == .guide ? [.large] : sheet == .effects || sheet == .export ? [.medium, .large] : [.medium])
        .presentationBackgroundInteraction(sheet == .effects ? .enabled(upThrough: .medium) : .disabled)
        .presentationBackground(.thickMaterial)
        .tint(.brand)
    }
}

/// A form with Cancel and a confirming button.
private struct FormSheet<Content: View>: View {
    let title: String, action: String
    var disabled = false
    let done: () throws -> Void
    @ViewBuilder let content: Content
    @Environment(\.dismiss) private var dismiss
    @State private var problem: String?
    var body: some View {
        NavigationStack {
            Form {
                content
                if let problem { Text(problem).font(.footnote).foregroundStyle(.red) }
            }
            .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button(action) { do { try done(); dismiss() } catch { problem = error.localizedDescription } }.disabled(disabled) }
            }
        }
    }
}

private struct ImageSizeSheet: View {
    let model: EditorModel
    @State private var w: Int
    @State private var h: Int
    @State private var linked = true
    @State private var smooth = true
    init(model: EditorModel) { self.model = model; _w = State(initialValue: model.doc.w); _h = State(initialValue: model.doc.h) }
    var body: some View {
        let d = model.doc, ratio = Double(d.w) / Double(d.h)
        FormSheet(title: "Image Size", action: "Resize", disabled: Doc.sizeProblem(w, h) != nil) { try d.resizeImage(w, h, smooth: smooth) } content: {
            Section {
                NumberRow(label: "Width", value: Binding(get: { w }, set: { w = $0; if linked { h = max(1, Int((Double($0) / ratio).rounded())) } }))
                NumberRow(label: "Height", value: Binding(get: { h }, set: { h = $0; if linked { w = max(1, Int((Double($0) * ratio).rounded())) } }))
                Toggle("Keep Proportions", isOn: $linked)
                Toggle("Smooth", isOn: $smooth)
            } footer: { Text(Doc.sizeProblem(w, h) ?? (smooth ? "" : "Turn Smooth off to keep hard edges in pixel art.")) }
        }
    }
}

private struct CanvasSizeSheet: View {
    let model: EditorModel
    @State private var w: Int
    @State private var h: Int
    @State private var anchor = 4
    init(model: EditorModel) { self.model = model; _w = State(initialValue: model.doc.w); _h = State(initialValue: model.doc.h) }
    private static let names = ["Top Left", "Top", "Top Right", "Left", "Center", "Right", "Bottom Left", "Bottom", "Bottom Right"]
    var body: some View {
        FormSheet(title: "Canvas Size", action: "Change", disabled: Doc.sizeProblem(w, h) != nil) { try model.doc.resizeCanvas(w, h, ax: Double(anchor % 3) / 2, ay: Double(anchor / 3) / 2) } content: {
            Section { NumberRow(label: "Width", value: $w); NumberRow(label: "Height", value: $h) } footer: { Text(Doc.sizeProblem(w, h) ?? "") }
            Section("Keep in Place") {
                Grid(horizontalSpacing: 6, verticalSpacing: 6) {
                    ForEach(0..<3) { y in GridRow { ForEach(0..<3) { x in
                        let i = y * 3 + x
                        Button { anchor = i } label: { RoundedRectangle(cornerRadius: 8).fill(i == anchor ? Color.brand : Color(.tertiarySystemFill)).frame(width: 48, height: 40) }
                            .buttonStyle(.plain).accessibilityLabel(Self.names[i]).accessibilityAddTraits(i == anchor ? .isSelected : [])
                    } } }
                }
                .frame(maxWidth: .infinity)
            }
        }
    }
}

private struct RotateSheet: View {
    let model: EditorModel
    @State private var angle = 0.0
    @State private var expand = true
    var body: some View {
        FormSheet(title: "Rotate Image", action: "Rotate", disabled: angle == 0) { try model.doc.rotate(angle, expand: expand) } content: {
            ValueSlider(label: "Angle", value: $angle, range: -180...180, step: 0.5, unit: "°", reset: 0)
            Toggle("Grow Canvas to Fit", isOn: $expand)
        }
    }
}

private struct FillSheet: View {
    let model: EditorModel
    @State private var color: RGB
    @State private var opacity = 1.0
    @State private var keepAlpha = false
    init(model: EditorModel) { self.model = model; _color = State(initialValue: model.fg) }
    var body: some View {
        FormSheet(title: "Fill", action: "Fill") {
            if let p = model.doc.paintProblem() { throw EditError(p) }
            model.doc.fill(color, opacity: opacity, preserveAlpha: keepAlpha)
        } content: {
            Section {
                ColorField(label: "Color", color: $color)
                ValueSlider(label: "Opacity", value: $opacity, range: 0.01...1, step: 0.01, percent: true)
                Toggle("Keep Transparent Areas", isOn: $keepAlpha)
            } footer: { Text(model.doc.selection == nil ? "Fills the whole layer." : "Fills the selection.") }
        }
    }
}

private struct StrokeSheet: View {
    let model: EditorModel
    @State private var color: RGB
    @State private var width = 4.0
    @State private var position = LayerStyles.Stroke.Position.center
    init(model: EditorModel) { self.model = model; _color = State(initialValue: model.fg) }
    var body: some View {
        FormSheet(title: "Stroke Selection", action: "Stroke") {
            if let p = model.doc.paintProblem(.pixels) { throw EditError(p) }
            try model.doc.strokeSelection(color, width: width, position: position)
        } content: {
            ColorField(label: "Color", color: $color)
            ValueSlider(label: "Width", value: $width, range: 1...200, unit: "px", curved: true)
            Picker("Position", selection: $position) { Text("Inside").tag(LayerStyles.Stroke.Position.inside); Text("Center").tag(LayerStyles.Stroke.Position.center); Text("Outside").tag(LayerStyles.Stroke.Position.outside) }.pickerStyle(.segmented)
        }
    }
}

private struct ModifySheet: View {
    let model: EditorModel
    @State private var kind = 0
    @State private var amount = 8.0
    private static let names = ["Feather", "Expand", "Contract", "Border"]
    var body: some View {
        FormSheet(title: "Modify Selection", action: "Apply") {
            guard let s = model.doc.selection else { return }
            model.doc.select([Select.feather, Select.grow, Select.shrink, Select.border][kind](s, amount), Self.names[kind])
        } content: {
            Picker("Change", selection: $kind) { ForEach(0..<4) { Text(Self.names[$0]).tag($0) } }.pickerStyle(.segmented)
            ValueSlider(label: "Amount", value: $amount, range: 1...250, unit: "px", curved: true)
        }
    }
}

private struct ColorRangeSheet: View {
    let model: EditorModel
    @State private var color: RGB
    @State private var fuzz = 40.0
    init(model: EditorModel) { self.model = model; _color = State(initialValue: model.fg) }
    var body: some View {
        FormSheet(title: "Color Range", action: "Select") {
            model.canvas.finish()
            model.doc.select(Select.colorRange(model.canvas.picture, color, fuzz: fuzz), "Color Range")
        } content: {
            Section {
                ColorField(label: "Color", color: $color)
                ValueSlider(label: "Range", value: $fuzz, range: 1...200)
            } footer: { Text("Selects similar colors everywhere in the image. Pick the color with the eyedropper first, or in the color picker.") }
        }
    }
}

// MARK: - effects

private struct EffectsSheet: View {
    let model: EditorModel
    @Environment(\.dismiss) private var dismiss
    @State private var s = LayerStyles()
    @State private var before: DocState?
    @State private var saved = false

    var body: some View {
        NavigationStack {
            Form {
                effect("Drop Shadow", $s.dropShadow.enabled) { shadow($s.dropShadow) }
                effect("Inner Shadow", $s.innerShadow.enabled) { shadow($s.innerShadow) }
                effect("Outline", $s.stroke.enabled) {
                    HexField(label: "Color", hex: $s.stroke.color)
                    px("Size", $s.stroke.size, 100); opacity($s.stroke.opacity)
                    Picker("Position", selection: $s.stroke.position) { ForEach(LayerStyles.Stroke.Position.allCases, id: \.self) { Text($0.rawValue.capitalized).tag($0) } }.pickerStyle(.segmented)
                }
                effect("Outer Glow", $s.outerGlow.enabled) { HexField(label: "Color", hex: $s.outerGlow.color); px("Size", $s.outerGlow.size, 250); opacity($s.outerGlow.opacity) }
                effect("Inner Glow", $s.innerGlow.enabled) { HexField(label: "Color", hex: $s.innerGlow.color); px("Size", $s.innerGlow.size, 250); opacity($s.innerGlow.opacity) }
                effect("Bevel", $s.bevel.enabled) {
                    px("Size", $s.bevel.size, 100); ValueSlider(label: "Depth", value: $s.bevel.depth, range: 1...500, unit: "%"); angle($s.bevel.angle)
                    HexField(label: "Highlight", hex: $s.bevel.highlight); HexField(label: "Shadow", hex: $s.bevel.shadow); opacity($s.bevel.opacity)
                }
                effect("Satin", $s.satin.enabled) {
                    HexField(label: "Color", hex: $s.satin.color); opacity($s.satin.opacity); angle($s.satin.angle); px("Distance", $s.satin.distance, 250); px("Size", $s.satin.size, 250); Toggle("Invert", isOn: $s.satin.invert)
                }
                effect("Color Overlay", $s.colorOverlay.enabled) { HexField(label: "Color", hex: $s.colorOverlay.color); opacity($s.colorOverlay.opacity) }
                effect("Gradient Overlay", $s.gradientOverlay.enabled) {
                    ForEach(s.gradientOverlay.stops.indices, id: \.self) { i in
                        HexField(label: i == 0 ? "Start" : i == s.gradientOverlay.stops.count - 1 ? "End" : "Color \(i + 1)", hex: $s.gradientOverlay.stops[i].color)
                    }
                    Picker("Shape", selection: $s.gradientOverlay.style) { ForEach(GradientStyle.allCases, id: \.self) { Text($0.rawValue.capitalized).tag($0) } }
                    angle($s.gradientOverlay.angle); ValueSlider(label: "Scale", value: $s.gradientOverlay.scale, range: 10...300, unit: "%"); opacity($s.gradientOverlay.opacity); Toggle("Reverse", isOn: $s.gradientOverlay.reverse)
                }
                effect("Pattern Overlay", $s.patternOverlay.enabled) {
                    Picker("Pattern", selection: Binding(get: { s.patternOverlay.pattern.id }, set: { id in if let p = patterns.first(where: { $0.id == id }) { s.patternOverlay.pattern = p } })) { ForEach(patterns) { Text($0.name).tag($0.id) } }
                    ValueSlider(label: "Scale", value: $s.patternOverlay.scale, range: 10...1000, unit: "%", curved: true); opacity($s.patternOverlay.opacity)
                }
            }
            .navigationTitle("Effects").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", systemImage: "xmark") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Done", systemImage: "checkmark") { saved = true; dismiss() } }
            }
        }
        .onAppear { before = model.doc.capture(); s = model.doc.active?.styles ?? LayerStyles() }
        .onChange(of: s) { if before != nil { model.doc.active?.styles = s; model.canvas.invalidate(nil) } }
        .onDisappear {
            guard let before else { return }
            if saved { model.doc.commit("Layer Effects", since: before) } else { model.doc.restore(before) }
        }
    }
    /// The built-in patterns, and the layer's own if it came from a file.
    private var patterns: [PatternData] { let p = s.patternOverlay.pattern; return builtinPatterns.contains { $0.id == p.id } ? builtinPatterns : builtinPatterns + [p] }

    @ViewBuilder private func effect(_ name: String, _ on: Binding<Bool>, @ViewBuilder _ c: () -> some View) -> some View {
        Section { Toggle(name, isOn: on.animation()); if on.wrappedValue { c() } }
    }
    @ViewBuilder private func shadow(_ v: Binding<LayerStyles.Shadow>) -> some View {
        HexField(label: "Color", hex: v.color); opacity(v.opacity); angle(v.angle); px("Distance", v.distance, 250); px("Blur", v.size, 250)
    }
    private func px(_ l: String, _ v: Binding<Double>, _ top: Double) -> some View { ValueSlider(label: l, value: v, range: 0...top, unit: "px", curved: true) }
    private func opacity(_ v: Binding<Double>) -> some View { ValueSlider(label: "Opacity", value: v, range: 0...1, step: 0.01, percent: true) }
    private func angle(_ v: Binding<Double>) -> some View { ValueSlider(label: "Angle", value: v, range: -180...180, unit: "°") }
}

// MARK: - export

private struct ExportSheet: View {
    let model: EditorModel
    @Environment(\.dismiss) private var dismiss
    @AppStorage("export.format") private var format = ExportFormat.png
    @AppStorage("export.quality") private var quality = 0.9
    @State private var scale = 1.0
    @State private var working = false
    @State private var problem: String?
    @State private var warnings: [String] = []
    @State private var share: URL?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("Format", selection: $format) { ForEach(ExportFormat.allCases) { Text($0.rawValue).tag($0) } }.accessibilityIdentifier("format")
                    if format.hasQuality { ValueSlider(label: "Quality", value: $quality, range: 0.1...1, step: 0.01, percent: true) }
                    if !format.isLayered {
                        Picker("Size", selection: $scale) { Text("Full Size").tag(1.0); Text("Half").tag(0.5); Text("Quarter").tag(0.25) }
                        LabeledContent("Pixels", value: "\(px(model.doc.w)) × \(px(model.doc.h))")
                    }
                } footer: { Text(format.detail) }
                if !warnings.isEmpty { Section("Note") { ForEach(warnings, id: \.self) { Text($0).font(.footnote) } } }
                if let problem { Section { Text(problem).foregroundStyle(.red).font(.footnote) } }
                Section {
                    if format.forPhotos { Button("Save to Photos", systemImage: "photo.badge.arrow.down") { run(toPhotos: true) }.accessibilityIdentifier("save-photos") }
                    Button("Share or Save to Files…", systemImage: "square.and.arrow.up") { run(toPhotos: false) }.accessibilityIdentifier("share")
                }
                .disabled(working)
            }
            .navigationTitle("Export").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { dismiss() } }
                if working { ToolbarItem(placement: .topBarTrailing) { ProgressView() } }
            }
        }
        .onChange(of: format) { warnings = []; problem = nil }
        .sheet(isPresented: Binding(get: { share != nil }, set: { if !$0 { share = nil } })) { if let share { ShareSheet(url: share).presentationDetents([.medium, .large]).ignoresSafeArea() } }
    }
    private func px(_ v: Int) -> String { Int((Double(v) * scale).rounded()).formatted(.number.grouping(.never)) }

    private func run(toPhotos: Bool) {
        working = true; problem = nil
        Task {
            defer { working = false }
            do {
                let u = try await file()
                if toPhotos {
                    guard await PHPhotoLibrary.requestAuthorization(for: .addOnly) == .authorized else { throw EditError("Allow Halftone to add photos in Settings, under Privacy & Security, Photos.") }
                    try await PHPhotoLibrary.shared().performChanges { PHAssetCreationRequest.forAsset().addResource(with: .photo, fileURL: u, options: nil) }
                    dismiss()
                    model.toast("Saved to Photos")
                } else { share = u }
            } catch { problem = error.localizedDescription }
        }
    }
    private func file() async throws -> URL {
        let d = model.doc, f = format, q = quality, k = scale
        let folder = FileManager.default.temporaryDirectory.appending(path: "Export")
        try? FileManager.default.removeItem(at: folder)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let u = folder.appending(path: model.url.deletingPathExtension().lastPathComponent + "." + f.ext)
        switch f {
        case .psd: let r = PSD.write(d); warnings = r.warnings; try r.data.write(to: u)
        case .halftone:
            let s = Project.snapshot(d)
            try await Task.detached { try Project.encode(s, codec: PNGCodec()).write(to: u) }.value
        default:
            model.canvas.finish()
            let b = model.canvas.picture.copy()
            try await Task.detached { try Exporter.encode(b, f, quality: q, scale: k).write(to: u) }.value
        }
        return u
    }
}

private struct ShareSheet: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> UIActivityViewController { UIActivityViewController(activityItems: [url], applicationActivities: nil) }
    func updateUIViewController(_ v: UIActivityViewController, context: Context) {}
}
