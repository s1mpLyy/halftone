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
    var message: Text? { Text("Your adjustment is a layer above the photo. Open Layers to edit, hide or delete it.") }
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
        if #available(iOS 18.0, *) { GroupedTips() } else { TipView(MoreToolsTip()).tipCard() }
    }
}

@available(iOS 18.0, *) private struct GroupedTips: View {
    @State private var tips = TipGroup(.firstAvailable) {
        LayersTip()
        GesturesTip()
        MoreToolsTip()
    }
    var body: some View {
        TipView(tips.currentTip as? LayersTip).tipCard()
        TipView(tips.currentTip as? GesturesTip).tipCard()
        TipView(tips.currentTip as? MoreToolsTip).tipCard()
    }
}

extension View {
    func tipCard() -> some View { tipBackground(.thickMaterial).tipCornerRadius(24) }
}
