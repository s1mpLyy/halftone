import SwiftUI

/// What every tool does. In the editor, tapping a tool also picks it up.
struct ToolGuide: View {
    var use: ((ToolID) -> Void)?
    @Environment(\.dismiss) private var dismiss
    @State private var search = ""

    private struct Entry: Identifiable {
        let name: String, about: String, icon: String
        var tool: ToolID?
        var id: String { name }
    }
    private static let basics = [
        Entry(name: "Zoom and Move", about: "Pinch or drag the picture with two fingers", icon: "arrow.up.left.and.arrow.down.right"),
        Entry(name: "Undo and Redo", about: "Tap with two fingers to undo, with three to redo", icon: "arrow.uturn.backward"),
        Entry(name: "Compare", about: "Touch and hold the picture while you adjust or filter it", icon: "eye"),
        Entry(name: "More Tools", about: "Touch and hold a tool with a small triangle", icon: "hand.tap"),
        Entry(name: "Layers", about: "Stack, blend, mask and add effects", icon: "square.3.layers.3d"),
    ]
    private static func entries(_ i: StripItem) -> [Entry] {
        switch i {
        case .presets: [Entry(name: "Presets", about: "Change the whole look in one tap, or save your own", icon: "wand.and.stars")]
        case .adjust: [Entry(name: "Adjust", about: "Change light and color, on a layer you can edit later", icon: "slider.horizontal.3")]
        case .filters: [Entry(name: "Filters", about: "Blur, sharpen, add grain or liquify the active layer", icon: "camera.filters")]
        case .crop: [Entry(name: "Crop", about: "Trim, straighten and turn the picture", icon: "crop.rotate")]
        case .transform: [Entry(name: "Transform", about: "Resize, turn or bend the active layer", icon: "skew")]
        case .tools(let t): t.map { Entry(name: $0.label, about: $0.about, icon: $0.icon, tool: $0) }
        }
    }
    /// The basics, then everything in the order of the tool strip.
    private static let sections: [(String, [Entry])] = [("Basics", basics)] + ToolID.sections.map { ($0.title, $0.items.flatMap(entries)) }

    var body: some View {
        NavigationStack {
            List {
                ForEach(Self.sections, id: \.0) { title, entries in
                    let found = entries.filter { search.isEmpty || $0.name.localizedCaseInsensitiveContains(search) || $0.about.localizedCaseInsensitiveContains(search) }
                    if !found.isEmpty { Section(title) { ForEach(found) { row($0) } } }
                }
            }
            .searchable(text: $search, prompt: "Find a tool")
            .navigationTitle("Tool Guide").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { dismiss() } } }
        }
    }

    @ViewBuilder private func row(_ e: Entry) -> some View {
        if let use, let t = e.tool {
            Button { dismiss(); use(t) } label: { label(e) }.tint(.primary).accessibilityHint("Picks up this tool")
        } else { label(e).accessibilityElement(children: .combine) }
    }
    private func label(_ e: Entry) -> some View {
        Label {
            VStack(alignment: .leading, spacing: 2) {
                Text(e.name).font(.body)
                Text(e.about).font(.subheadline).foregroundStyle(Color.explanation)
            }
        } icon: { Image(systemName: e.icon).foregroundStyle(Color.brand).accessibilityHidden(true) }
        .contentShape(.rect)
    }
}
