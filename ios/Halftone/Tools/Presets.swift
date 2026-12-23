import HalftoneCore
import SwiftUI

/// The presets somebody saved, in one file outside the projects.
@MainActor @Observable final class PresetStore {
    static let shared = PresetStore()
    private(set) var presets: [Preset] = []
    @ObservationIgnored private let file = URL.applicationSupportDirectory.appending(path: "presets.json")

    private init() {
        if ProcessInfo.processInfo.arguments.contains("-empty-library") { try? FileManager.default.removeItem(at: file) }
        guard let d = try? Data(contentsOf: file) else { return }
        if let g = try? PresetGroup.decode(d) { presets = g.flatMap(\.presets) } else {
            // keep what can't be read instead of writing over it
            try? FileManager.default.moveItem(at: file, to: file.appendingPathExtension("damaged-\(Int(Date.now.timeIntervalSince1970))"))
        }
    }
    private func change(_ f: (inout [Preset]) -> Void) throws {
        var n = presets
        f(&n)
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try PresetGroup.encode([PresetGroup(name: "Yours", presets: n)]).write(to: file, options: .atomic)
        presets = n
    }
    func add(_ p: Preset) throws { try change { $0.insert(p, at: 0) } }
    func rename(_ p: Preset, to name: String) throws { try change { l in if let i = l.firstIndex(where: { $0.id == p.id }) { l[i].name = name } } }
    func delete(_ p: Preset) throws { try change { $0.removeAll { $0.id == p.id } } }
}

/// Choosing a ready-made or saved look, how strong it is, and saving a new one.
@Observable final class PresetSession: Session {
    static let own = "Yours"
    @ObservationIgnored private let before: DocState
    @ObservationIgnored private var small: Bitmap
    @ObservationIgnored private var hidden: [Layer] = []
    private let store = PresetStore.shared
    private(set) var current: Preset?
    /// Small pictures of the photo with each preset; "" is the photo without one.
    private(set) var thumbs: [String: UIImage] = [:]
    var group: String
    var amount: Double { didSet { if amount != oldValue, let current { doc.use(current, amount: amount) } } }
    var saving = false

    init(_ m: EditorModel, saving: Bool = false) {
        before = m.doc.capture()
        m.canvas.finish()
        let mark = m.doc.presetMark, whole = mark == nil ? m.canvas.picture : m.doc.compositeWithoutPreset()
        let k = min(1, 216 / Double(min(whole.w, whole.h)))
        let s = resized(whole, Int((Double(whole.w) * k).rounded()), Int((Double(whole.h) * k).rounded())), side = min(s.w, s.h)
        small = s.crop(IntRect(x: (s.w - side) / 2, y: (s.h - side) / 2, w: side, h: side))
        let groups = [PresetGroup(name: Self.own, presets: PresetStore.shared.presets)] + PresetGroup.builtIn
        let found = mark.flatMap { mark in groups.first { $0.presets.contains { $0.id == mark.id } } }
        group = saving ? Self.own : found?.name ?? PresetGroup.builtIn.first?.name ?? Self.own
        current = found?.presets.first { $0.id == mark?.id }
        amount = mark?.amount ?? 1
        self.saving = saving
        super.init(m)
        draw([Preset(id: "", name: "", steps: [])] + groups.flatMap(\.presets))
    }
    var groups: [PresetGroup] { [PresetGroup(name: Self.own, presets: store.presets)] + PresetGroup.builtIn }
    var shown: [Preset] { groups.first { $0.name == group }?.presets ?? [] }

    private func draw(_ list: [Preset]) {
        let b = small
        Task { [weak self] in
            let r = await Task.detached(priority: .userInitiated) { SendableBox(list.compactMap { p in p.applied(to: b).cgImage.map { (p.id, $0) } }) }.value
            for (id, i) in r.value { self?.thumbs[id] = UIImage(cgImage: i) }
        }
    }

    /// A new look starts at full strength. Tapping the one in use changes nothing.
    func choose(_ p: Preset?) {
        if let p, p.id == current?.id { return }
        current = p; amount = 1
        doc.use(p)
        AccessibilityNotification.Announcement(p?.name ?? "Original").post()
    }

    // MARK: saved presets

    var sources: [Layer] { doc.presetSources }
    func startSaving() { if doc.presetSources.isEmpty { m.toast(Self.nothingToSave) } else { saving = true } }
    static let nothingToSave = "Adjust the picture first. Then you can save those settings as a preset."
    func save(_ name: String, _ layers: [Layer]) {
        let undone = doc.capture(), p = doc.makePreset(name, from: layers)
        do { try store.add(p) } catch { doc.restore(undone); return m.toast("The preset couldn’t be saved. \(error.localizedDescription)") }
        // the picture already looks like this, so the new preset is the one in use
        current = p; amount = 1; group = Self.own
        draw([p])
        m.toast("Saved “\(name)” to Yours")
    }
    func rename(_ p: Preset, to name: String) {
        m.perform { try store.rename(p, to: name) }
        if current?.id == p.id { current?.name = name }
    }
    /// Pictures that use it keep their look.
    func delete(_ p: Preset) {
        m.perform { try store.delete(p) }
        if current?.id == p.id { current = nil }
    }
    func isOwn(_ p: Preset) -> Bool { store.presets.contains { $0.id == p.id } }

    // MARK: session

    override var title: String { "Presets" }
    override func apply() { reveal(); doc.commit(doc.presetMark == nil ? "Remove Preset" : "Preset\(current.map { ": \($0.name)" } ?? "")", since: before) }
    override func cancel() { doc.restore(before) }
    // touch and hold shows the picture without it
    override func began(_ t: TouchPoint) {
        CompareTip().invalidate(reason: .actionPerformed)
        hidden = doc.presetLayers.filter(\.visible)
        for l in hidden { l.visible = false }
        canvas.invalidate(nil)
    }
    override func ended(_ t: TouchPoint) { reveal() }
    override func cancelled() { reveal() }
    private func reveal() {
        for l in hidden { l.visible = true }
        hidden = []
        canvas.invalidate(nil)
    }
}

extension EditorModel {
    func openPresets() { begin(PresetSession(self)) }
    func savePreset() { if doc.presetSources.isEmpty { toast(PresetSession.nothingToSave) } else { begin(PresetSession(self, saving: true)) } }
}

// MARK: - controls

struct PresetPanel: View {
    @Bindable var s: PresetSession
    @State private var renaming: Preset?
    @State private var name = ""

    var body: some View {
        VStack(spacing: 12) {
            if s.current != nil { ValueSlider(label: "Strength", value: $s.amount, range: Preset.strength, step: 0.01, percent: true, reset: 1) }
            tiles
            groups
        }
        .sheet(isPresented: $s.saving) { SavePresetSheet(s: s) }
        .alert("Rename Preset", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } }), presenting: renaming) { p in
            TextField("Name", text: $name)
            Button("Cancel", role: .cancel) {}
            Button("Rename") { let n = name.trimmingCharacters(in: .whitespaces); if !n.isEmpty { s.rename(p, to: n) } }
        }
    }

    private var tiles: some View {
        ScrollViewReader { scroll in
            ScrollView(.horizontal) {
                HStack(alignment: .top, spacing: 10) {
                    if s.group == PresetSession.own {
                        PresetTile(name: "Save Current", selected: false, action: s.startSaving) { Image(systemName: "plus").font(.title2) }.accessibilityIdentifier("save-preset")
                    }
                    tile(nil).id("")
                    ForEach(s.shown) { p in tile(p).id(p.id) }
                }
            }
            .scrollIndicators(.hidden)
            .onAppear { if let c = s.current { scroll.scrollTo(c.id, anchor: .center) } }
            .onChange(of: s.group) { scroll.scrollTo(s.shown.contains { $0.id == s.current?.id } ? s.current!.id : "") }
        }
    }
    @ViewBuilder private func tile(_ p: Preset?) -> some View {
        let t = PresetTile(name: p?.name ?? "Original", selected: s.current?.id == p?.id) { s.choose(p) } picture: {
            if let i = s.thumbs[p?.id ?? ""] { Image(uiImage: i).resizable().scaledToFill() } else { Color.white.opacity(0.08) }
        }
        .accessibilityIdentifier("preset-\(p?.id ?? "none")")
        if let p, s.isOwn(p) {
            t.contextMenu {
                Button("Rename", systemImage: "pencil") { name = p.name; renaming = p }
                Button("Delete", systemImage: "trash", role: .destructive) { withAnimation(.snappy) { s.delete(p) } }
            }
        } else { t }
    }

    private var groups: some View {
        ScrollViewReader { scroll in
            ScrollView(.horizontal) {
                HStack(spacing: 4) {
                    ForEach(s.groups) { g in
                        let on = s.group == g.name
                        Button { s.group = g.name } label: {
                            Text(g.name).font(.subheadline).fixedSize().padding(.horizontal, 14).frame(minHeight: 44)
                                .foregroundStyle(on ? AnyShapeStyle(.black) : AnyShapeStyle(.primary))
                                .background { if on { Capsule().fill(Color.brand).padding(.vertical, 5) } }
                                .contentShape(.rect)
                        }
                        .buttonStyle(.plain).accessibilityAddTraits(on ? .isSelected : []).accessibilityIdentifier("group-\(g.name)").id(g.name)
                    }
                }
            }
            .scrollIndicators(.hidden)
            .onAppear { scroll.scrollTo(s.group) }
            .onChange(of: s.group) { _, g in withAnimation(.snappy) { scroll.scrollTo(g) } }
        }
    }
}

private struct PresetTile<Picture: View>: View {
    let name: String, selected: Bool
    let action: () -> Void
    @ViewBuilder let picture: Picture
    @ScaledMetric(relativeTo: .caption) private var side = 80.0
    var body: some View {
        Button(action: action) {
            VStack(spacing: 5) {
                picture.frame(width: 80, height: 80).frame(maxWidth: .infinity)
                    .background(.white.opacity(0.08))
                    .clipShape(.rect(cornerRadius: 14))
                    .overlay { if selected { RoundedRectangle(cornerRadius: 14).strokeBorder(Color.brand, lineWidth: 3) } }
                Text(name).font(.caption).fontWeight(selected ? .semibold : .regular).lineLimit(1).minimumScaleFactor(0.7)
            }
            .frame(width: side).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore).accessibilityLabel(name).accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    }
}

/// A name and the adjustments a new preset gets.
private struct SavePresetSheet: View {
    let s: PresetSession
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var chosen: Set<Int>
    @FocusState private var typing: Bool
    private let layers: [Layer]
    private let partial: Set<Int>

    init(s: PresetSession) {
        self.s = s
        layers = s.sources
        partial = Set(layers.filter { l in l.maskEnabled && l.mask.map { !$0.isFull } == true }.map(\.id))
        let whole = Set(layers.map(\.id)).subtracting(partial)
        _chosen = State(initialValue: whole.isEmpty ? partial : whole)
    }
    private var clean: String { String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(40)) }

    var body: some View {
        NavigationStack {
            Form {
                Section { TextField("Name", text: $name).focused($typing).submitLabel(.done).accessibilityIdentifier("preset-name") }
                Section {
                    ForEach(layers) { l in
                        Toggle(isOn: Binding(get: { chosen.contains(l.id) }, set: { if $0 { chosen.insert(l.id) } else { chosen.remove(l.id) } })) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(l.name)
                                if partial.contains(l.id) { Text("Changes only part of this picture").font(.subheadline).foregroundStyle(Color.explanation) }
                            }
                        }
                    }
                } header: { Text("Settings to Include") } footer: { Text("A preset changes the whole picture, or the selection if there is one. Masks aren’t saved with it.") }
            }
            .navigationTitle("New Preset").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", systemImage: "xmark") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Save") { dismiss(); s.save(clean, layers.filter { chosen.contains($0.id) }) }.disabled(clean.isEmpty || chosen.isEmpty) }
            }
            .onAppear { typing = true }
        }
        .presentationDetents([.medium, .large])
    }
}
