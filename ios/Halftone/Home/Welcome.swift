import HalftoneCore
import SwiftUI

/// A small first edit on a sample photo: opens the photo with the right tool in hand.
struct Starter: Identifiable {
    let sample: Sample
    let title: String, detail: String, icon: String
    let begin: @MainActor (EditorModel) -> Void
    var id: String { sample.id }

    static let all: [Starter] = [
        Starter(sample: .coffee, title: "Make Colors Pop", detail: "Drag a slider and watch the photo change", icon: "slider.horizontal.3") { $0.begin(AdjustSession($0, new: .vibrance)) },
        Starter(sample: .cat, title: "Retouch a Photo", detail: "Paint over a spot to make it disappear", icon: "bandage") { $0.select(tool: .spotHeal) },
        Starter(sample: .rocket, title: "Add a Title", detail: "Tap the photo and type", icon: "textformat") { $0.select(tool: .text) },
        Starter(sample: .astronaut, title: "Cut Out a Person", detail: "Remove the background in one step", icon: "person.and.background.dotted") { $0.removeBackground() },
    ]
}

struct StarterCard: View {
    let starter: Starter
    let action: () -> Void
    @Environment(\.dynamicTypeSize) private var size
    var body: some View {
        let large = size.isAccessibilitySize // the picture goes above the text, which needs the whole width
        Button(action: action) {
            (large ? AnyLayout(VStackLayout(alignment: .leading, spacing: 10)) : AnyLayout(HStackLayout(spacing: 14))) {
                Color.clear.frame(width: 76, height: 76)
                    .overlay { if let i = starter.sample.image { Image(uiImage: i).resizable().scaledToFill().allowsHitTesting(false) } }
                    .clipShape(.rect(cornerRadius: 14))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    Text(starter.title).font(.headline).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                    Text(starter.detail).font(.subheadline).foregroundStyle(Color.explanation).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                }
                if !large {
                    Spacer(minLength: 0)
                    Image(systemName: starter.icon).font(.title3).foregroundStyle(Color.brand).frame(width: 32).accessibilityHidden(true)
                }
            }
            .padding(10)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: large ? .topLeading : .leading)
            .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 22))
            .contentShape(.rect(cornerRadius: 22))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(starter.title).accessibilityHint(starter.detail)
        .accessibilityIdentifier("try-\(starter.id)")
        .hoverEffect(.lift)
    }
}

struct StarterGrid: View {
    let open: (Starter) -> Void
    var body: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 290), spacing: 12)], spacing: 12) {
            ForEach(Starter.all) { s in StarterCard(starter: s) { open(s) } }
        }
    }
}

/// The first thing a new person sees: ways to begin, small edits to try, and what they may be wondering about.
struct WelcomeView: View {
    let openPhoto: () -> Void, openFile: () -> Void, newCanvas: () -> Void, showGuide: () -> Void
    let start: (Starter) -> Void
    @Environment(\.colorScheme) private var scheme
    @ScaledMetric(relativeTo: .title3) private var iconWidth = 30.0

    var body: some View {
        ScrollView {
            VStack(spacing: 36) {
                VStack(spacing: 20) {
                    VStack(spacing: 8) {
                        Text("Edit Your First Photo").font(.title.bold()).accessibilityAddTraits(.isHeader)
                        Text("Retouch, cut out, add text and blend layers. Your original photo is never changed.").foregroundStyle(Color.explanation)
                    }
                    .multilineTextAlignment(.center)
                    VStack(spacing: 12) {
                        Button(action: openPhoto) { Label("Open Photo", systemImage: "photo.on.rectangle").foregroundStyle(scheme == .dark ? .black : .white).frame(maxWidth: .infinity) }.glassButton(prominent: true)
                        ViewThatFits(in: .horizontal) {
                            HStack(spacing: 12) { others }
                            VStack(spacing: 12) { others }
                        }
                    }
                    .controlSize(.large).frame(maxWidth: 420)
                }
                VStack(alignment: .leading, spacing: 12) {
                    Text("Things to Try").font(.title3.bold()).accessibilityAddTraits(.isHeader)
                    StarterGrid(open: start)
                }
                VStack(alignment: .leading, spacing: 18) {
                    Text("Good to Know").font(.title3.bold()).accessibilityAddTraits(.isHeader)
                    fact("lock.fill", "Private", "There’s no account, and photos you edit stay on this device.")
                    fact("clock.arrow.circlepath", "Saved as You Go", "Projects keep their layers. Find them here and in the Files app.")
                    fact("doc.on.doc.fill", "Works with PSD", "Open and export layered PSD files, or export PNG, JPEG and more.")
                    Button(action: showGuide) { Label("See What Each Tool Does", systemImage: "questionmark.circle") }
                        .font(.body.weight(.medium)).frame(minHeight: 44).accessibilityIdentifier("open-guide")
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.horizontal).padding(.vertical, 24)
            .frame(maxWidth: 760).frame(maxWidth: .infinity)
        }
    }
    @ViewBuilder private var others: some View {
        Button(action: openFile) { Label("Open File", systemImage: "folder").frame(maxWidth: .infinity) }.glassButton()
        Button(action: newCanvas) { Label("New Canvas", systemImage: "square.dashed").frame(maxWidth: .infinity) }.glassButton()
    }
    private func fact(_ icon: String, _ title: String, _ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 14) {
            Image(systemName: icon).font(.title3).foregroundStyle(Color.brand).frame(width: iconWidth).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.headline)
                Text(text).font(.subheadline).foregroundStyle(Color.explanation)
            }
        }
        .accessibilityElement(children: .combine)
    }
}
