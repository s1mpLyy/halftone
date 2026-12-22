import HalftoneCore
import PhotosUI
import SwiftUI

struct HomeView: View {
    @Environment(Library.self) private var library
    @State private var path: [EditorModel] = []
    @State private var pickingPhoto = false
    @State private var pickingFile = false
    @State private var newCanvas = false
    @State private var photo: PhotosPickerItem?
    @State private var busy = false
    @State private var problem: String?
    @State private var renaming: ProjectFile?
    @State private var newName = ""
    @State private var deleting: ProjectFile?
    @Namespace private var zoom

    var body: some View {
        NavigationStack(path: $path) {
            Group {
                if library.projects.isEmpty { start } else { gallery }
            }
            .navigationTitle("Halftone")
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Menu {
                        Button("Open Photo", systemImage: "photo.on.rectangle") { pickingPhoto = true }
                        Button("Open File", systemImage: "folder") { pickingFile = true }
                        Button("New Canvas", systemImage: "square.dashed") { newCanvas = true }
                        Section("Sample Photos") { ForEach(Sample.all) { s in Button(s.name) { open(s) } } }
                    } label: { Label("Add", systemImage: "plus") }
                }
            }
            .navigationDestination(for: EditorModel.self) { m in
                EditorView(model: m).zoomed(from: m.url, in: zoom)
            }
        }
        .overlay { if busy { ProgressView().controlSize(.large).padding(28).glass(in: .rect(cornerRadius: 24)) } }
        .allowsHitTesting(!busy)
        .photosPicker(isPresented: $pickingPhoto, selection: $photo, matching: .images, preferredItemEncoding: .current)
        .onChange(of: photo) { _, item in
            guard let item else { return }
            photo = nil
            load { (try await item.loadTransferable(type: Data.self), "Photo") }
        }
        .fileImporter(isPresented: $pickingFile, allowedContentTypes: [.image, .psd, .halftoneProject]) { r in
            switch r { case .success(let u): open(u); case .failure(let e): problem = e.localizedDescription }
        }
        .onOpenURL { open($0) }
        .sheet(isPresented: $newCanvas) { NewCanvasView { w, h, fill in create(w, h, fill) } }
        .alert("Something Went Wrong", isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } })) { Button("OK") {} } message: { Text(problem ?? "") }
        .alert("Rename Project", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } }), presenting: renaming) { p in
            TextField("Name", text: $newName)
            Button("Cancel", role: .cancel) {}
            Button("Rename") { attempt { try library.rename(p, to: newName) } }
        }
        .onChange(of: path) { _, p in if p.isEmpty { library.reload() } }
    }

    private var gallery: some View {
        ScrollView {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 150, maximum: 260), spacing: 16)], spacing: 20) {
                ForEach(library.projects) { p in
                    Button { open(p) } label: { ProjectTile(project: p, thumb: library.thumbURL(p.url)) }
                        .buttonStyle(.plain)
                        .zoomSource(p.url, in: zoom)
                        .contextMenu {
                            Button("Rename", systemImage: "pencil") { newName = p.name; renaming = p }
                            Button("Duplicate", systemImage: "plus.square.on.square") { attempt { try library.duplicate(p) } }
                            ShareLink(item: p.url)
                            Divider()
                            Button("Delete", systemImage: "trash", role: .destructive) { deleting = p }
                        }
                        .confirmationDialog("Delete “\(p.name)”?", isPresented: Binding(get: { deleting == p }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible) {
                            Button("Delete Project", role: .destructive) { attempt { try library.delete(p) } }
                        } message: { Text("You can’t undo this.") }
                }
            }
            .padding()
        }
    }

    private var start: some View {
        ScrollView {
            VStack(spacing: 32) {
                ContentUnavailableView {
                    Label("Edit Your First Photo", systemImage: "photo.artframe")
                } description: {
                    Text("Layers, masks, retouching and filters. Everything stays on this device.")
                } actions: {
                    Button { pickingPhoto = true } label: { Label("Open Photo", systemImage: "photo.on.rectangle").frame(minWidth: 180) }.glassButton(prominent: true).controlSize(.large)
                    Button { pickingFile = true } label: { Label("Open File", systemImage: "folder").frame(minWidth: 180) }.glassButton().controlSize(.large)
                    Button { newCanvas = true } label: { Label("New Canvas", systemImage: "square.dashed").frame(minWidth: 180) }.glassButton().controlSize(.large)
                }
                VStack(alignment: .leading, spacing: 12) {
                    Text("Or Try a Sample").font(.headline)
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 140, maximum: 200), spacing: 12)], spacing: 12) {
                        ForEach(Sample.all) { s in
                            Button { open(s) } label: {
                                Color.clear.aspectRatio(4 / 3, contentMode: .fit)
                                    .overlay { if let i = s.image { Image(uiImage: i).resizable().scaledToFill().allowsHitTesting(false).accessibilityHidden(true) } }
                                    .clipShape(.rect(cornerRadius: 16)).contentShape(.rect(cornerRadius: 16))
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Sample photo: \(s.name)").accessibilityIdentifier("sample-\(s.id)")
                        }
                    }
                }
                .padding(.horizontal)
            }
            .padding(.vertical)
            .frame(maxWidth: 700).frame(maxWidth: .infinity)
        }
    }

    // MARK: opening

    private func attempt(_ f: () throws -> Void) { do { try f() } catch { problem = error.localizedDescription } }

    private func show(_ d: Doc, url: URL, notes: [String], isNew: Bool) {
        let m = EditorModel(doc: d, url: url, library: library)
        if isNew { m.needsSave = true }
        if !notes.isEmpty { m.notice = notes.joined(separator: "\n") }
        path = [m]
    }
    /// Loads data in the background and opens it as a new project.
    private func load(_ get: @escaping () async throws -> (Data?, String)) {
        busy = true
        Task {
            defer { busy = false }
            do {
                let (data, name) = try await get()
                guard let data else { throw EditError("The photo couldn’t be loaded") }
                let r = try await Task.detached { Loaded(try ImportedFile.document(data, name: name)) }.value
                show(r.doc, url: library.freeURL(name), notes: r.notes, isNew: true)
            } catch { problem = error.localizedDescription }
        }
    }
    private func open(_ p: ProjectFile) {
        busy = true
        Task {
            defer { busy = false }
            do {
                let r = try await Task.detached { Loaded(try ImportedFile.document(Data(contentsOf: p.url), name: p.name)) }.value
                show(r.doc, url: p.url, notes: r.notes, isNew: false)
            } catch { problem = error.localizedDescription }
        }
    }
    private func open(_ u: URL) {
        if let p = library.projects.first(where: { $0.url.standardizedFileURL == u.standardizedFileURL }) { return open(p) }
        load {
            try await Task.detached { () -> (Data?, String) in
                let scoped = u.startAccessingSecurityScopedResource()
                defer { if scoped { u.stopAccessingSecurityScopedResource() } }
                return (try Data(contentsOf: u), u.deletingPathExtension().lastPathComponent)
            }.value
        }
    }
    private func open(_ s: Sample) { load { (s.url.flatMap { try? Data(contentsOf: $0) }, s.name) } }
    private func create(_ w: Int, _ h: Int, _ fill: RGB?) {
        let d = Doc(w, h, name: "Untitled"), l = Layer(.raster, name: fill == nil ? "Layer 1" : "Background", bitmap: fill.map { Bitmap(w, h, fill: $0) } ?? Bitmap(w, h))
        d.layers = [l]; d.activeId = l.id
        show(d, url: library.freeURL("Untitled"), notes: [], isNew: true)
    }
}

/// Carries a document that was just made on a background thread to the main one.
private struct Loaded: @unchecked Sendable {
    let doc: Doc, notes: [String]
    init(_ r: (doc: Doc, notes: [String])) { doc = r.doc; notes = r.notes }
}

struct Sample: Identifiable {
    let id, name: String
    static let all = [Sample(id: "astronaut", name: "Astronaut"), Sample(id: "cat", name: "Cat"), Sample(id: "coffee", name: "Coffee"), Sample(id: "rocket", name: "Rocket")]
    var url: URL? { Bundle.main.url(forResource: id, withExtension: "jpg") }
    var image: UIImage? { url.flatMap { UIImage(contentsOfFile: $0.path) } }
}

private struct ProjectTile: View {
    let project: ProjectFile
    let thumb: URL
    @State private var image: UIImage?
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Color(.secondarySystemBackground).aspectRatio(1, contentMode: .fit)
                .overlay {
                    if let image { Image(uiImage: image).resizable().scaledToFit().padding(8) } else { Image(systemName: "photo").font(.largeTitle).foregroundStyle(.tertiary) }
                }
                .clipShape(.rect(cornerRadius: 18))
            VStack(alignment: .leading, spacing: 1) {
                Text(project.name).font(.subheadline.weight(.medium)).lineLimit(1)
                Text(project.date, format: .relative(presentation: .named)).font(.caption).foregroundStyle(.secondary)
            }
            .padding(.horizontal, 4)
        }
        .task(id: project.date) { let u = thumb; image = await Task.detached { UIImage(contentsOfFile: u.path)?.preparingForDisplay() }.value }
        .accessibilityElement(children: .combine)
    }
}

private extension View {
    @ViewBuilder func zoomSource(_ id: URL, in n: Namespace.ID) -> some View {
        if #available(iOS 18.0, *) { matchedTransitionSource(id: id, in: n) } else { self }
    }
    @ViewBuilder func zoomed(from id: URL, in n: Namespace.ID) -> some View {
        if #available(iOS 18.0, *) { navigationTransition(.zoom(sourceID: id, in: n)) } else { self }
    }
}

struct NewCanvasView: View {
    let create: (Int, Int, RGB?) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var w = 1080
    @State private var h = 1080
    @State private var background = 0
    private static let presets: [(String, Int, Int)] = [("Square", 1080, 1080), ("Portrait 4:5", 1080, 1350), ("Story 9:16", 1080, 1920), ("Full HD", 1920, 1080), ("4K", 3840, 2160), ("A4 at 300 dpi", 2480, 3508)]

    var body: some View {
        NavigationStack {
            Form {
                Section("Size in Pixels") {
                    NumberRow(label: "Width", value: $w)
                    NumberRow(label: "Height", value: $h)
                    if let p = Doc.sizeProblem(w, h) { Text(p).font(.footnote).foregroundStyle(.red) }
                }
                Section("Background") {
                    Picker("Background", selection: $background) { Text("White").tag(0); Text("Black").tag(1); Text("Transparent").tag(2) }.pickerStyle(.segmented).labelsHidden()
                }
                Section("Presets") {
                    ForEach(Self.presets, id: \.0) { p in
                        Button { w = p.1; h = p.2 } label: {
                            LabeledContent(p.0) { HStack { Text("\(p.1) × \(p.2)".replacingOccurrences(of: ",", with: "")); if w == p.1, h == p.2 { Image(systemName: "checkmark").foregroundStyle(Color.brand) } } }
                        }
                        .tint(.primary)
                    }
                }
            }
            .navigationTitle("New Canvas").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Create") { dismiss(); create(w, h, [RGB.white, .black, nil][background]) }.disabled(Doc.sizeProblem(w, h) != nil)
                }
            }
        }
    }
}

struct NumberRow: View {
    let label: String
    @Binding var value: Int
    var unit = "px"
    var body: some View {
        LabeledContent(label) {
            HStack(spacing: 4) {
                TextField(label, value: $value, format: .number.grouping(.never)).keyboardType(.numberPad).multilineTextAlignment(.trailing)
                Text(unit).foregroundStyle(.secondary)
            }
        }
    }
}
