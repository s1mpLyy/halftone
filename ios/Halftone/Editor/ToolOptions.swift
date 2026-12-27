import HalftoneCore
import SwiftUI
import TipKit

/// Puts sliders next to each other, or below each other when the text is very large.
struct SideBySide<Content: View>: View {
    @Environment(\.dynamicTypeSize) private var size
    @ViewBuilder let content: Content
    var body: some View {
        (size.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .trailing, spacing: 14)) : AnyLayout(HStackLayout(spacing: 14))) { content }
    }
}

/// A row with something at each end, or two rows when the text is too large for one.
struct FitRow<Leading: View, Trailing: View>: View {
    @ViewBuilder let leading: Leading
    @ViewBuilder let trailing: Trailing
    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) { leading; Spacer(minLength: 0); trailing }
            VStack(alignment: .leading, spacing: 8) { HStack(spacing: 8) { leading }; HStack(spacing: 8) { trailing } }.frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

/// The card above the tools with the current tool's settings. Tools without settings show nothing.
struct ToolOptions: View {
    @Bindable var model: EditorModel
    @State private var expanded = false

    var body: some View {
        let id = model.toolID
        let _ = model.rev
        VStack(spacing: 10) {
            if model.doc.editMask, model.doc.target == .mask {
                HStack {
                    Label("Editing Mask", systemImage: "circle.rectangle.filled.pattern.diagonalline").font(.footnote.weight(.semibold))
                    Spacer()
                    Button("Done") { model.doc.editMask = false; model.doc.onLayers?() }.font(.footnote.weight(.semibold)).foregroundStyle(Color.brand)
                }
                .padding(.horizontal, 16).padding(.vertical, 10).glass(in: .capsule)
            }
            if id.isBrush { card { brush(id) } } else if id.isSelection { card { selection(id) } } else if id.isShape { card { shape(id) } } else {
                switch id {
                case .gradient: card { gradient }
                case .bucket: card { bucket }
                case .move: card { Toggle("Select Layer by Touch", isOn: $model.autoSelect).font(.subheadline) }
                case .eyedropper: card { Picker("Color", selection: $model.pickBackground) { Text("Foreground").tag(false); Text("Background").tag(true) }.pickerStyle(.segmented) }
                default: EmptyView()
                }
            }
        }
        .animation(.snappy, value: expanded)
        .onChange(of: id) { expanded = false }
    }

    private func card(@ViewBuilder _ c: () -> some View) -> some View {
        VStack(spacing: 10, content: c).padding(14).glass(in: .rect(cornerRadius: 24))
            .accessibilityElement(children: .contain).accessibilityIdentifier("options")
    }
    private var more: some View {
        Button { expanded.toggle() } label: { Image(systemName: expanded ? "chevron.down" : "slider.horizontal.3").frame(width: 44, height: 44).contentShape(.rect) }
            .buttonStyle(.plain).accessibilityLabel(expanded ? "Fewer Options" : "More Options").accessibilityIdentifier("more-options")
    }

    @ViewBuilder private func brush(_ id: ToolID) -> some View {
        let s = Binding(get: { model.brush(id) }, set: { model.setBrush(id, $0) })
        if expanded {
            if id != .pencil { ValueSlider(label: "Hardness", value: s.hardness, range: 0...1, step: 0.01, percent: true) }
            if !id.hasStrength, id != .spotHeal, id != .heal, id != .pencil { ValueSlider(label: "Flow", value: s.flow, range: 0.01...1, step: 0.01, percent: true) }
            if id == .dodge || id == .burn { Picker("Range", selection: $model.toneRange) { ForEach(ToneRange.allCases, id: \.self) { Text($0.rawValue.capitalized).tag($0) } }.pickerStyle(.segmented) }
            if id == .clone || id == .heal {
                Toggle("Keep Distance Between Strokes", isOn: $model.aligned).font(.subheadline)
                Toggle("Copy from All Layers", isOn: $model.sampleAll).font(.subheadline)
            }
            Toggle("Pencil Pressure Changes Size", isOn: s.pressure).font(.subheadline)
        }
        if id == .clone || id == .heal {
            Toggle(isOn: $model.settingSource) { Label("Set Source", systemImage: "scope").frame(maxWidth: .infinity) }.toggleStyle(.button)
        }
        SideBySide {
            ValueSlider(label: "Size", value: s.size, range: 1...1000, unit: "px", curved: true)
            if id.hasStrength {
                ValueSlider(label: "Strength", value: Binding(get: { model.strength(id) }, set: { model.setStrength(id, $0) }), range: 0.01...1, step: 0.01, percent: true)
            } else if id != .spotHeal, id != .heal { ValueSlider(label: "Opacity", value: s.opacity, range: 0.01...1, step: 0.01, percent: true) }
            more
        }
    }

    @ViewBuilder private func selection(_ id: ToolID) -> some View {
        if expanded {
            ValueSlider(label: "Feather", value: $model.feather, range: 0...200, unit: "px", curved: true)
            if id == .wand { Toggle("Look at All Layers", isOn: $model.sampleAll).font(.subheadline) }
        }
        if id == .wand {
            SideBySide {
                ValueSlider(label: "Tolerance", value: $model.tolerance, range: 0...255)
                Toggle("Connected", isOn: $model.contiguous).font(.footnote).fixedSize()
            }
        }
        if model.pathOpen { pathButtons("Close Shape") }
        HStack(spacing: 10) {
            Picker("Mode", selection: $model.selectionMode) {
                ForEach(SelectionMode.allCases, id: \.self) { s in Image(systemName: Self.modeIcon(s)).accessibilityLabel(Self.modeName(s)).tag(s) }
            }
            .pickerStyle(.segmented)
            Button { model.selectSubject() } label: { Text("Subject").foregroundStyle(Color.primary) }.buttonStyle(.bordered).fixedSize()
            if model.doc.selection != nil {
                Menu { SelectItems(model: model) } label: { Image(systemName: "ellipsis").frame(width: 44, height: 44).contentShape(.rect) }.buttonStyle(.plain).accessibilityLabel("Selection Actions")
            }
            more
        }
    }
    private static func modeIcon(_ m: SelectionMode) -> String { switch m { case .new: "square.dashed"; case .add: "plus.square"; case .subtract: "minus.square"; case .intersect: "square.on.square.intersection.dashed" } }
    private static func modeName(_ m: SelectionMode) -> String { switch m { case .new: "New Selection"; case .add: "Add"; case .subtract: "Subtract"; case .intersect: "Intersect" } }
    private func pathButtons(_ done: String) -> some View {
        HStack {
            Button("Discard", role: .destructive) { model.discardPath() }.buttonStyle(.bordered)
            Button { model.closePath() } label: { Text(done).frame(maxWidth: .infinity) }.buttonStyle(.borderedProminent)
        }
    }

    @ViewBuilder private func shape(_ id: ToolID) -> some View {
        if expanded {
            if id == .rectShape { ValueSlider(label: "Corner Radius", value: $model.shapeRadius, range: 0...500, unit: "px", curved: true) }
            if id != .pen { Toggle(id == .lineShape ? "Snap to 45°" : "Equal Sides", isOn: $model.shapeSquare).font(.subheadline) }
        }
        if id == .polygonShape { Stepper("\(model.shapeSides) Sides", value: $model.shapeSides, in: 3...24).font(.subheadline) }
        if model.pathOpen {
            pathButtons("Close Shape")
            Button("Finish Open Line") { model.closePath(false) }.font(.subheadline)
        }
        if id == .lineShape { SideBySide { ValueSlider(label: "Width", value: $model.shapeStrokeWidth, range: 1...200, unit: "px", curved: true); more } } else {
            HStack(spacing: 12) {
                Toggle("Fill", isOn: $model.shapeFill).toggleStyle(.button)
                Toggle("Outline", isOn: $model.shapeStroke).toggleStyle(.button)
                if model.shapeStroke {
                    ColorPicker("Outline Color", selection: Binding(get: { Color(model.shapeStrokeColor) }, set: { model.shapeStrokeColor = RGB($0) }), supportsOpacity: false).labelsHidden()
                    ValueSlider(label: "Width", value: $model.shapeStrokeWidth, range: 1...200, unit: "px", curved: true)
                } else { Spacer() }
                if id != .pen { more }
            }
        }
    }

    @ViewBuilder private var gradient: some View {
        if expanded {
            Picker("Shape", selection: $model.gradientStyle) { ForEach(GradientStyle.allCases, id: \.self) { Text($0.rawValue.capitalized).tag($0) } }.pickerStyle(.segmented)
            ValueSlider(label: "Opacity", value: $model.fillOpacity, range: 0.01...1, step: 0.01, percent: true)
            Toggle("Reverse", isOn: $model.gradientReverse).font(.subheadline)
        }
        HStack {
            Picker("Colors", selection: $model.gradientColors) {
                Text("Foreground to Background").tag(GradientFill.Colors.foregroundToBackground); Text("Foreground to Clear").tag(GradientFill.Colors.foregroundToTransparent); Text("Rainbow").tag(GradientFill.Colors.spectrum)
            }
            Spacer()
            more
        }
    }
    @ViewBuilder private var bucket: some View {
        if expanded {
            Toggle("Connected Areas Only", isOn: $model.contiguous).font(.subheadline)
            Toggle("Look at All Layers", isOn: $model.sampleAll).font(.subheadline)
        }
        SideBySide {
            ValueSlider(label: "Tolerance", value: $model.tolerance, range: 0...255)
            ValueSlider(label: "Opacity", value: $model.fillOpacity, range: 0.01...1, step: 0.01, percent: true)
            more
        }
    }
}

// MARK: - edits with a preview

/// Controls of the edit in progress. Cancel and Done are in the navigation bar.
struct SessionPanel: View {
    let session: Session
    let model: EditorModel
    private let compare = CompareTip()
    @Environment(\.verticalSizeClass) private var height
    var body: some View {
        VStack(spacing: 12) {
            if height == .regular, session is AdjustSession || session is FilterSession || session is PresetSession { TipView(compare).editorTip(card: false) }
            switch session {
            case let s as AdjustSession: AdjustPanel(s: s)
            case let s as PresetSession: PresetPanel(s: s)
            case let s as FilterSession: FilterPanel(s: s)
            case let s as LiquifySession: LiquifyPanel(s: s)
            case let s as CropSession: CropPanel(s: s)
            case let s as TransformEdit: TransformPanel(s: s)
            case let s as TextSession: TextPanel(s: s, model: model)
            default: EmptyView()
            }
        }
        .padding(16)
        .glass(in: .rect(cornerRadius: 28))
        .accessibilityElement(children: .contain).accessibilityIdentifier("session")
    }
}

/// Scrolls when the controls don't fit in half the screen.
private struct Scrolling<Content: View>: View {
    var limit: CGFloat = 250
    @ViewBuilder let content: Content
    var body: some View {
        ViewThatFits(in: .vertical) {
            VStack(spacing: 12) { content }
            ScrollView { VStack(spacing: 12) { content } }.scrollBounceBehavior(.basedOnSize)
        }
        .frame(maxHeight: limit)
        .fixedSize(horizontal: false, vertical: true)
    }
}

private struct ParamSliders: View {
    let params: [ParamDef]
    let value: (String) -> Binding<Double>
    var body: some View {
        ForEach(params) { p in
            if p.isToggle { Toggle(p.label, isOn: Binding(get: { value(p.key).wrappedValue >= 0.5 }, set: { value(p.key).wrappedValue = $0 ? 1 : 0 })).font(.subheadline) } else {
                ValueSlider(label: p.label, value: value(p.key), range: p.min...p.max, step: p.step, reset: p.def)
            }
        }
    }
}

private struct AdjustPanel: View {
    @Bindable var s: AdjustSession
    var body: some View {
        VStack(spacing: 12) {
            if s.adjust.type == .curves { CurveEditor(s: s) } else {
                if s.adjust.type == .levels { Histogram(bins: s.bins).frame(height: 48) }
                Scrolling { ParamSliders(params: s.adjust.type.params) { k in Binding(get: { s.adjust[k] }, set: { s.adjust.values[k] = $0 }) } }
            }
            FitRow {
                Toggle("Layer Below Only", isOn: $s.clip).toggleStyle(.button).buttonStyle(.bordered).font(.subheadline)
            } trailing: {
                Button { s.adjust = Adjustment(s.adjust.type) } label: { Text("Reset").foregroundStyle(Color.primary) }.font(.subheadline).buttonStyle(.bordered)
            }
        }
    }
}

private struct Histogram: View {
    let bins: [Int]
    var body: some View {
        Canvas { c, size in
            let top = Double(bins.max() ?? 1), w = size.width / 256
            var p = Path()
            for (i, n) in bins.enumerated() where n > 0 { let h = (Double(n) / max(1, top)).squareRoot() * size.height; p.addRect(CGRect(x: CGFloat(i) * w, y: size.height - h, width: w + 0.5, height: h)) }
            c.fill(p, with: .color(.secondary))
        }
        .accessibilityHidden(true)
    }
}

/// Drag points to shape the curve; tap to add one; drag one off the graph to remove it.
private struct CurveEditor: View {
    @Bindable var s: AdjustSession
    @State private var active: Int?
    private var points: [CurvePoint] { get { s.adjust.curves[s.channel] ?? Adjustment.identity } }
    private var color: Color { ["r": .red, "g": .green, "b": .blue][s.channel] ?? .primary }
    var body: some View {
        VStack(spacing: 10) {
            Picker("Channel", selection: $s.channel) { Text("RGB").tag("rgb"); Text("Red").tag("r"); Text("Green").tag("g"); Text("Blue").tag("b") }.pickerStyle(.segmented)
            GeometryReader { g in
                let W = g.size.width, H = g.size.height
                ZStack {
                    RoundedRectangle(cornerRadius: 12).fill(.black.opacity(0.35))
                    Histogram(bins: s.bins).opacity(0.6)
                    Path { p in
                        for i in 1..<4 { let x = W * CGFloat(i) / 4, y = H * CGFloat(i) / 4; p.move(to: CGPoint(x: x, y: 0)); p.addLine(to: CGPoint(x: x, y: H)); p.move(to: CGPoint(x: 0, y: y)); p.addLine(to: CGPoint(x: W, y: y)) }
                    }.stroke(.white.opacity(0.12))
                    Path { p in
                        for (i, v) in curveLut(points).enumerated() { let q = CGPoint(x: CGFloat(i) / 255 * W, y: H - CGFloat(v) / 255 * H); if i == 0 { p.move(to: q) } else { p.addLine(to: q) } }
                    }.stroke(color, lineWidth: 2)
                    ForEach(Array(points.enumerated()), id: \.offset) { i, p in
                        Circle().fill(i == active ? Color.brand : .white).frame(width: 14).position(x: p.x / 255 * W, y: H - p.y / 255 * H)
                    }
                }
                .clipShape(.rect(cornerRadius: 12))
                .contentShape(.rect)
                .gesture(DragGesture(minimumDistance: 0).onChanged { drag($0, W, H) }.onEnded { _ in active = nil })
            }
            .frame(height: 170)
            .accessibilityLabel("Curve").accessibilityIdentifier("curve")
        }
    }
    private func drag(_ v: DragGesture.Value, _ W: CGFloat, _ H: CGFloat) {
        let q = CurvePoint((v.location.x / W * 255).clamped(0, 255), (255 - v.location.y / H * 255).clamped(0, 255))
        var p = points
        if active == nil {
            if v.translation != .zero, abs(v.translation.width) + abs(v.translation.height) > 60 { return } // its point was dragged off
            let near = p.indices.min { abs(p[$0].x - q.x) < abs(p[$1].x - q.x) }!
            if hypot((p[near].x - q.x) / 255 * W, (p[near].y - q.y) / 255 * H) < 26 { active = near } else if p.count < 16 { p.append(q); p.sort { $0.x < $1.x }; active = p.firstIndex(of: q) }
        }
        guard let i = active else { return }
        let off = v.location.y < -40 || v.location.y > H + 40
        if off, i > 0, i < p.count - 1 { p.remove(at: i); active = nil } else {
            let lo = i > 0 ? p[i - 1].x + 1 : 0, hi = i < p.count - 1 ? p[i + 1].x - 1 : 255
            p[i] = CurvePoint(q.x.clamped(lo, max(lo, hi)), q.y)
        }
        s.adjust.curves[s.channel] = p
    }
}

private struct FilterPanel: View {
    @Bindable var s: FilterSession
    var body: some View {
        Scrolling { ParamSliders(params: s.type.params) { k in Binding(get: { s.params[k] ?? 0 }, set: { s.params[k] = $0 }) } }
    }
}

private struct LiquifyPanel: View {
    @Bindable var s: LiquifySession
    var body: some View {
        VStack(spacing: 12) {
            Picker("Tool", selection: $s.tool) { ForEach(LiquifyField.Tool.allCases, id: \.self) { Text($0.rawValue.capitalized).tag($0) } }.pickerStyle(.segmented)
            SideBySide {
                ValueSlider(label: "Size", value: $s.size, range: 5...2000, unit: "px", curved: true)
                ValueSlider(label: "Strength", value: $s.strength, range: 0.05...1, step: 0.01, percent: true)
            }
        }
    }
}

private struct CropPanel: View {
    @Bindable var s: CropSession
    var body: some View {
        VStack(spacing: 12) {
            ValueSlider(label: "Straighten", value: $s.angle, range: -45...45, step: 0.1, unit: "°", reset: 0)
            FitRow {
                Menu {
                    Picker("Aspect Ratio", selection: $s.aspect) { ForEach(CropSession.Aspect.allCases) { Text($0.rawValue).tag($0) } }
                } label: { Label(s.aspect.rawValue, systemImage: "aspectratio").font(.subheadline).lineLimit(1).foregroundStyle(Color.primary) }
                .buttonStyle(.bordered).accessibilityIdentifier("aspect")
            } trailing: {
                Text("\(Int(s.rect.width.rounded()).formatted(.number.grouping(.never))) × \(Int(s.rect.height.rounded()).formatted(.number.grouping(.never)))").font(.footnote.monospacedDigit())
                PanelButton("Rotate Left", "rotate.left") { s.change { try $0.rotate(-90) } }
                PanelButton("Flip Horizontal", "arrow.left.and.right.righttriangle.left.righttriangle.right") { s.change { try $0.flip(horizontal: true) } }
            }
        }
    }
}

struct PanelButton: View {
    let label: String, icon: String
    let action: () -> Void
    init(_ l: String, _ i: String, _ a: @escaping () -> Void) { label = l; icon = i; action = a }
    var body: some View {
        Button(action: action) { Image(systemName: icon).frame(width: 44, height: 44).contentShape(.rect) }.buttonStyle(.plain).accessibilityLabel(label)
    }
}

private struct TransformPanel: View {
    @Bindable var s: TransformEdit
    var body: some View {
        VStack(spacing: 12) {
            Picker("Mode", selection: $s.mode) { Text("Free").tag(TransformSession.Mode.free); Text("Perspective").tag(TransformSession.Mode.perspective); Text("Warp").tag(TransformSession.Mode.warp) }.pickerStyle(.segmented)
            if s.mode == .free { ValueSlider(label: "Angle", value: $s.angle, range: -180...180, step: 0.5, unit: "°", reset: 0) }
            FitRow {
                if s.mode == .free { Toggle("Keep Proportions", isOn: $s.keepProportions).toggleStyle(.button).font(.subheadline) }
            } trailing: {
                if s.mode == .free { PanelButton("Rotate Right", "rotate.right") { s.turnQuarter() } }
                PanelButton("Flip Horizontal", "arrow.left.and.right.righttriangle.left.righttriangle.right") { s.flip(horizontal: true) }
                PanelButton("Flip Vertical", "arrow.up.and.down.righttriangle.up.righttriangle.down") { s.flip(horizontal: false) }
            }
        }
    }
}

private struct TextPanel: View {
    @Bindable var s: TextSession
    let model: EditorModel
    @FocusState private var typing: Bool
    private static let families = UIFont.familyNames.filter { !$0.hasPrefix(".") && !$0.contains("System") }.sorted()
    var body: some View {
        VStack(spacing: 12) {
            TextField("Type something", text: $s.data.text, axis: .vertical).lineLimit(1...4).focused($typing)
                .padding(10).background(.black.opacity(0.3), in: .rect(cornerRadius: 12)).accessibilityIdentifier("text-input")
            HStack(spacing: 8) {
                Menu {
                    Picker("Font", selection: $s.data.font) { ForEach(Self.families, id: \.self) { Text($0).tag($0) } }
                } label: { Label(s.data.font, systemImage: "textformat").lineLimit(1).font(.subheadline).foregroundStyle(Color.primary) }.buttonStyle(.bordered)
                Toggle(isOn: $s.data.bold) { Image(systemName: "bold") }.toggleStyle(.button).accessibilityLabel("Bold")
                Toggle(isOn: $s.data.italic) { Image(systemName: "italic") }.toggleStyle(.button).accessibilityLabel("Italic")
                Spacer(minLength: 0)
                ColorPicker("Text Color", selection: Binding(get: { Color(RGB(hex: s.data.color)) }, set: { s.data.color = RGB($0).hex }), supportsOpacity: false).labelsHidden()
                if typing { PanelButton("Hide Keyboard", "keyboard.chevron.compact.down") { typing = false } }
            }
            ValueSlider(label: "Size", value: $s.data.size, range: 4...1200, unit: "px", curved: true)
            if !typing {
                SideBySide {
                    ValueSlider(label: "Line Height", value: $s.data.lineHeight, range: 0.5...3, step: 0.05)
                    ValueSlider(label: "Spacing", value: $s.data.letterSpacing, range: -20...100, step: 0.5, unit: "px")
                }
                Picker("Alignment", selection: Binding(get: { s.data.align }, set: { a in
                    // keep the block where it is
                    let b = s.data.box
                    var d = s.data
                    d.align = a; d.x = a == .left ? b.minX : a == .center ? b.midX : b.maxX
                    s.data = d
                })) {
                    Image(systemName: "text.alignleft").accessibilityLabel("Left").tag(TextData.Align.left); Image(systemName: "text.aligncenter").accessibilityLabel("Center").tag(TextData.Align.center); Image(systemName: "text.alignright").accessibilityLabel("Right").tag(TextData.Align.right)
                }.pickerStyle(.segmented)
            }
        }
        .onAppear { if s.data.text.isEmpty { typing = true } }
    }
}
