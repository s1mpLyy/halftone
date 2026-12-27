import HalftoneCore
import SwiftUI

/// Layers and history: a column on iPad, a sheet on iPhone.
struct SidePanel: View {
    @Bindable var model: EditorModel
    /// Beside the picture. A navigation stack in there would make the outer one drop the editor, so the column has its own header.
    var column = false
    @Environment(\.verticalSizeClass) private var height
    @State private var page = 0
    var body: some View {
        if column {
            VStack(spacing: 0) {
                HStack(spacing: 8) {
                    pages
                    if page == 0 { add.labelStyle(.iconOnly).font(.title3).frame(width: 44, height: 44).contentShape(.rect) }
                }
                .frame(minHeight: 44).padding(.horizontal, 16).padding(.top, 8)
                list.scrollContentBackground(.hidden)
            }
            .background(Color(white: 0.07), ignoresSafeAreaEdges: .all) // the same as around the picture
            .overlay(alignment: .leading) { Divider().ignoresSafeArea() }
        } else {
            NavigationStack {
                list
                    .toolbar {
                        ToolbarItem(placement: .principal) { pages.frame(width: 190) }
                        if page == 0 { ToolbarItem(placement: .topBarTrailing) { add } }
                        // the sheet fills the screen in landscape, without a grabber
                        if height == .compact { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { model.showPanel = false } } }
                    }
                    .navigationBarTitleDisplayMode(.inline)
            }
        }
    }
    @ViewBuilder private var list: some View { if page == 0 { LayersList(model: model) } else { HistoryList(model: model) } }
    private var pages: some View { Picker("Panel", selection: $page) { Text("Layers").tag(0); Text("History").tag(1) }.pickerStyle(.segmented) }
    private var add: some View {
        Menu("Add Layer", systemImage: "plus") {
            Button("New Layer", systemImage: "plus.square") { model.doc.newLayer() }
            Button("New Group", systemImage: "folder.badge.plus") { model.doc.newGroup() }
            Menu("Adjustment", systemImage: "slider.horizontal.3") { AdjustmentMenu(model: model) }
        }
        .accessibilityIdentifier("add-layer")
    }
}

private struct LayerRowItem: Identifiable {
    let layer: Layer, depth: Int
    var id: Int { layer.id }
}

private struct LayersList: View {
    let model: EditorModel
    @State private var renaming: Layer?
    @State private var name = ""

    /// Top to bottom, without the contents of closed groups.
    private var rows: [LayerRowItem] {
        func go(_ l: [Layer], _ d: Int) -> [LayerRowItem] { l.reversed().flatMap { [LayerRowItem(layer: $0, depth: d)] + ($0.isGroup && $0.expanded ? go($0.children, d + 1) : []) } }
        return go(model.doc.layers, 0)
    }

    var body: some View {
        let _ = model.rev
        let d = model.doc
        List {
            if let l = d.active { Section { LayerSettings(model: model, layer: l, key: "\(l.id)-\(model.rev)") } }
            Section {
                ForEach(rows) { r in
                    LayerRow(model: model, layer: r.layer, depth: r.depth)
                        .listRowBackground(r.id == d.activeId ? Color.brand.opacity(0.22) : nil)
                        .contentShape(.rect)
                        .onTapGesture { d.activeId = r.id; model.canvas.refreshOverlay(); model.rev += 1 }
                        .swipeActions(edge: .trailing) {
                            Button("Delete", systemImage: "trash", role: .destructive) { d.activeId = r.id; d.deleteActive() }
                            Button("Duplicate", systemImage: "plus.square.on.square") { d.activeId = r.id; d.duplicateActive() }.tint(.indigo)
                        }
                        .contextMenu {
                            // the same commands as the Layer menu, for this layer
                            Section { Button("Rename", systemImage: "pencil") { name = r.layer.name; renaming = r.layer } }
                            RowItems(model: model, layer: r.layer)
                        }
                }
                .onMove(perform: move)
            }
        }
        .listStyle(.insetGrouped)
        .contentMargins(.top, 8, for: .scrollContent)
        .alert("Rename Layer", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } }), presenting: renaming) { l in
            TextField("Name", text: $name)
            Button("Cancel", role: .cancel) {}
            Button("Rename") { if !name.isEmpty { d.set("Rename Layer", l, \.name, name) } }
        }
    }

    private func move(_ from: IndexSet, _ to: Int) {
        var list = rows
        guard let i = from.first, i != to, i + 1 != to else { return }
        let l = list[i].layer, d = model.doc
        list.remove(at: i)
        let at = to > i ? to - 1 : to
        let above = at > 0 ? list[at - 1].layer : nil
        if let a = above, a.isGroup, a.expanded, a.children.allSatisfy({ $0 === l }) { return d.move(l, to: a, at: 0) } // into an empty group
        if at < list.count {
            let below = list[at].layer
            d.move(l, to: d.parent(of: below), at: d.siblings(of: below).firstIndex { $0 === below }! + 1)
        } else { d.move(l, to: nil, at: 0) }
    }
}

/// Selects its layer first, then offers the layer commands.
private struct RowItems: View {
    let model: EditorModel, layer: Layer
    private func on(_ f: @escaping (Doc) throws -> Void) -> () -> Void { { model.doc.activeId = layer.id; model.rev += 1; model.perform { try f(model.doc) } } }
    var body: some View {
        Section {
            Button("Duplicate", systemImage: "plus.square.on.square", action: on { $0.duplicateActive() })
            if layer.kind != .adjustment { Button("Effects…", systemImage: "sparkles", action: on { _ in model.sheet = .effects }) }
            if layer.kind == .adjustment || layer.kind == .text { Button("Edit", systemImage: "slider.horizontal.3") { model.edit(layer) } }
            if layer.mask == nil { Button("Add Mask", systemImage: "circle.rectangle.filled.pattern.diagonalline", action: on { $0.addMask() }) } else { Button("Delete Mask", systemImage: "circle.slash", action: on { $0.deleteMask() }) }
            Button(layer.clip ? "Release Clipping Mask" : "Clip to Layer Below", systemImage: "arrow.turn.left.down", action: on { $0.set("Clipping Mask", layer, \.clip, !layer.clip) })
        }
        Section {
            if layer.isGroup { Button("Ungroup", systemImage: "folder.badge.minus", action: on { $0.ungroup() }) } else { Button("Group", systemImage: "folder", action: on { $0.groupActive() }) }
            Button("Merge Down", systemImage: "arrow.down.to.line", action: on { try $0.mergeDown() })
        }
        Section { Button("Delete", systemImage: "trash", role: .destructive, action: on { $0.deleteActive() }) }
    }
}

private struct LayerRow: View {
    let model: EditorModel, layer: Layer, depth: Int
    var body: some View {
        let d = model.doc, active = d.activeId == layer.id
        HStack(spacing: 10) {
            if layer.isGroup {
                Button { layer.expanded.toggle(); model.rev += 1 } label: { Image(systemName: "chevron.right").rotationEffect(.degrees(layer.expanded ? 90 : 0)).frame(width: 30, height: 44).contentShape(.rect) }
                    .buttonStyle(.plain).accessibilityLabel(layer.expanded ? "Close Group" : "Open Group")
            }
            if layer.clip { Image(systemName: "arrow.turn.left.down").font(.caption).foregroundStyle(.secondary).accessibilityLabel("Clipped") }
            Thumb(model: model, layer: layer, mask: false)
                .overlay { if active, layer.mask != nil, !d.editMask { RoundedRectangle(cornerRadius: 7).strokeBorder(.white, lineWidth: 2) } }
                .onTapGesture { if active, layer.kind == .adjustment || layer.kind == .text { model.edit(layer) } else { d.activeId = layer.id; d.editMask = false; d.onLayers?() } }
                .accessibilityHidden(true)
            if layer.mask != nil {
                Thumb(model: model, layer: layer, mask: true)
                    .opacity(layer.maskEnabled ? 1 : 0.4)
                    .overlay { if active, d.editMask { RoundedRectangle(cornerRadius: 7).strokeBorder(.white, lineWidth: 2) } }
                    .onTapGesture { d.activeId = layer.id; d.editMask = true; d.onLayers?() }
                    .accessibilityLabel("Mask").accessibilityAddTraits(.isButton)
            }
            Button { d.activeId = layer.id; model.canvas.refreshOverlay(); model.rev += 1 } label: {
                Text(layer.name).font(.subheadline).lineLimit(3).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(.rect)
            }
            .buttonStyle(.plain).accessibilityAddTraits(active ? .isSelected : [])
            if layer.locked { Image(systemName: "lock.fill").font(.caption).foregroundStyle(.secondary) }
            if layer.hasStyles { Image(systemName: "sparkles").font(.caption).foregroundStyle(.secondary).accessibilityLabel("Has effects") }
            Button { d.set(layer.visible ? "Hide Layer" : "Show Layer", layer, \.visible, !layer.visible) } label: {
                Image(systemName: layer.visible ? "eye" : "eye.slash").font(.system(size: 17)).foregroundStyle(layer.visible ? .primary : .tertiary).frame(width: 44, height: 44).contentShape(.rect)
            }
            .buttonStyle(.plain).accessibilityLabel(layer.visible ? "Hide \(layer.name)" : "Show \(layer.name)")
        }
        .padding(.leading, CGFloat(depth) * 16)
        .accessibilityElement(children: .contain).accessibilityIdentifier("layer-\(layer.name)")
    }
}

private struct Thumb: View {
    let model: EditorModel, layer: Layer, mask: Bool
    @State private var image: CGImage?
    private var icon: String? {
        if mask { return nil }
        switch layer.kind { case .group: return "folder.fill"; case .adjustment: return layer.adjust?.type.icon ?? "slider.horizontal.3"; case .text: return "textformat"; default: return nil }
    }
    var body: some View {
        RoundedRectangle(cornerRadius: 7).fill(mask ? Color.black : Color(white: icon == nil ? 0.85 : 0.25)).frame(width: 38, height: 38)
            .overlay {
                if let icon { Image(systemName: icon).foregroundStyle(.white) } else if let image { Image(decorative: image, scale: 1).resizable().scaledToFit() }
            }
            .clipShape(.rect(cornerRadius: 7))
            .task(id: layer.version) { if icon == nil { image = small() } }
    }
    private func small() -> CGImage? {
        guard let b = mask ? layer.mask?.bitmap(.white) : layer.bitmap else { return nil }
        let k = min(1, 114 / Double(max(b.w, b.h)))
        // nearest neighbour is enough at this size and quick on large layers
        return resized(b, max(1, Int(Double(b.w) * k)), max(1, Int(Double(b.h) * k)), smooth: b.w * b.h < 2_000_000).cgImage
    }
}

/// Blend mode, opacity and locks of the active layer.
private struct LayerSettings: View {
    let model: EditorModel, layer: Layer
    /// Changes when the layer does, so the controls show its new values.
    let key: String
    @State private var before: DocState?
    var body: some View {
        let d = model.doc
        Picker("Blend Mode", selection: Binding(get: { layer.blend }, set: { d.set("Blend Mode", layer, \.blend, $0) })) {
            ForEach(BlendMode.allCases, id: \.self) { Text($0.label).tag($0) }
        }
        .font(.subheadline).disabled(layer.kind == .adjustment)
        ValueSlider(label: "Opacity", value: Binding(get: { layer.opacity }, set: { v in
            let start = before ?? d.capture()
            layer.opacity = v; d.onChange?(nil); model.rev += 1
            if before == nil { d.commit("Opacity", since: start) }
        }), range: 0...1, step: 0.01, percent: true) { editing in
            if editing { before = d.capture() } else if let b = before { before = nil; d.commit("Opacity", since: b) }
        }
        ViewThatFits(in: .horizontal) {
            HStack { buttons(d) }
            VStack(alignment: .leading) { buttons(d) }
        }
        .toggleStyle(.button).buttonStyle(.bordered).font(.footnote).labelStyle(.titleOnly).foregroundStyle(.primary).lineLimit(1).minimumScaleFactor(0.6)
    }
    @ViewBuilder private func buttons(_ d: Doc) -> some View {
        Toggle(isOn: Binding(get: { layer.locked }, set: { d.set("Lock Layer", layer, \.locked, $0) })) { Label("Lock", systemImage: "lock") }
        Toggle(isOn: Binding(get: { layer.lockAlpha }, set: { d.set("Lock Transparency", layer, \.lockAlpha, $0) })) { Label("Transparency", systemImage: "checkerboard.rectangle") }.disabled(layer.kind != .raster)
        Spacer(minLength: 0)
        if layer.kind != .adjustment { Button { model.sheet = .effects } label: { Label("Effects", systemImage: "sparkles") } } else if layer.adjust?.type != .invert { Button("Edit") { model.edit(layer) } }
    }
}

private struct HistoryList: View {
    let model: EditorModel
    var body: some View {
        let _ = model.rev
        let h = model.doc.history
        List {
            row("Opened", 0, h)
            ForEach(Array(h.labels.enumerated()), id: \.offset) { i, s in row(s, i + 1, h) }
        }
        .listStyle(.insetGrouped)
    }
    private func row(_ s: String, _ n: Int, _ h: History) -> some View {
        Button { h.jump(to: n) } label: {
            HStack { Text(s).foregroundStyle(n <= h.index ? .primary : .tertiary); Spacer(); if n == h.index { Image(systemName: "checkmark").foregroundStyle(Color.brand) } }
        }
        .tint(.primary).accessibilityAddTraits(n == h.index ? .isSelected : [])
    }
}
