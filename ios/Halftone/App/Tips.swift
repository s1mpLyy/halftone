import SwiftUI
import TipKit

// Short tips that appear once somebody has started using the thing they are about.

struct MoreToolsTip: Tip {
    static let pickedTool = Event(id: "picked-tool")
    var title: Text { Text("Find More Tools") }
    var message: Text? { Text("Touch and hold a tool with a small triangle to see the ones that share its place.") }
    var image: Image? { Image(systemName: "hand.tap.fill") }
    var rules: [Rule] { #Rule(Self.pickedTool) { $0.donations.count >= 2 } }
}

struct GesturesTip: Tip {
    static let edited = Event(id: "edited")
    var title: Text { Text("Undo with Two Fingers") }
    var message: Text? { Text("Tap the picture with two fingers to undo and with three to redo. Pinch to zoom.") }
    var image: Image? { Image(systemName: "hand.raised.fingers.spread.fill") }
    var rules: [Rule] { #Rule(Self.edited) { $0.donations.count >= 3 } }
}

struct LayersTip: Tip {
    static let adjusted = Event(id: "adjusted")
    var title: Text { Text("Change It Any Time") }
    var message: Text? { Text("Your adjustment is its own layer. Open Layers to edit, hide or delete it.") }
    var image: Image? { Image(systemName: "square.3.layers.3d.top.filled") }
    var rules: [Rule] { #Rule(Self.adjusted) { $0.donations.count >= 1 } }
}

struct CompareTip: Tip {
    var title: Text { Text("Compare with the Original") }
    var message: Text? { Text("Touch and hold the picture to see it without this change.") }
    var image: Image? { Image(systemName: "hand.tap.fill") }
}

enum AppTips {
    /// Tests start without tips, so that a tip never moves what they are looking for. "-tips" starts them as for a new person.
    static func start() {
        let options = ProcessInfo.processInfo.arguments
        if options.contains("-empty-library") { UserDefaults.standard.removeObject(forKey: "hide-starters") }
        if options.contains("-tips") { try? Tips.resetDatastore(); UserDefaults.standard.removeObject(forKey: seenKey) } else if options.contains("-empty-library") { Tips.hideAllTipsForTesting() }
        try? Tips.configure([.displayFrequency(.immediate)])
    }

    private static let seenKey = "seen-tools"
    /// Whether a tool is used for the first time.
    static func isFirstUse(of t: ToolID) -> Bool {
        var seen = UserDefaults.standard.stringArray(forKey: seenKey) ?? []
        if seen.contains(t.rawValue) { return false }
        seen.append(t.rawValue)
        UserDefaults.standard.set(seen, forKey: seenKey)
        return true
    }
}

/// The editor's tips, one at a time, above the tools. Not popovers: a popover would keep the layers panel and other sheets from opening.
struct EditorTips: View {
    var body: some View {
        if #available(iOS 18.0, *) { GroupedTips() } else { TipView(MoreToolsTip()).editorTip(card: true) }
    }
}

@available(iOS 18.0, *) private struct GroupedTips: View {
    @State private var tips = TipGroup(.firstAvailable) {
        LayersTip()
        GesturesTip()
        MoreToolsTip()
    }
    var body: some View {
        TipView(tips.currentTip as? LayersTip).editorTip(card: true)
        TipView(tips.currentTip as? GesturesTip).editorTip(card: true)
        TipView(tips.currentTip as? MoreToolsTip).editorTip(card: true)
    }
}

extension View {
    /// The style draws its own background, so the system's is switched off.
    func editorTip(card: Bool) -> some View { tipViewStyle(EditorTipStyle(card: card)).tipBackground(.clear).tipCornerRadius(0) }
}

/// Like the system's tips, with text that stays readable on glass over any photo and a full-size close button.
struct EditorTipStyle: TipViewStyle {
    /// On its own above the tools, or inside a panel that already has a background.
    let card: Bool
    func makeBody(configuration c: Configuration) -> some View {
        HStack(alignment: .top, spacing: 12) {
            c.image?.font(.title2).foregroundStyle(Color.brand).frame(width: 32).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                c.title?.font(.subheadline.bold())
                c.message?.font(.subheadline).foregroundStyle(Color.explanation)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Button { c.tip.invalidate(reason: .tipClosed) } label: { Image(systemName: "xmark").font(.footnote.bold()).foregroundStyle(Color.explanation).frame(width: 44, height: 44).contentShape(.rect) }
                .buttonStyle(.plain).padding(-12).accessibilityLabel("Close Tip")
        }
        .padding(card ? 16 : 0)
        .background { if card { RoundedRectangle(cornerRadius: 24).fill(.thickMaterial) } }
    }
}
