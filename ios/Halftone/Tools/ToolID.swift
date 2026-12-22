import HalftoneCore
import SwiftUI

enum ToolID: String, CaseIterable, Identifiable {
    case move, marquee, ellipse, lasso, polygonLasso, wand, objectSelect, spotHeal, heal, clone, brush, pencil, eraser, gradient, bucket, blur, sharpen, smudge, dodge, burn, text, pen, rectShape, ellipseShape, polygonShape, lineShape, eyedropper, hand
    var id: String { rawValue }

    /// Tools that share one place in the toolbar.
    static let groups: [[ToolID]] = [[.move], [.brush, .pencil], [.eraser], [.spotHeal, .heal, .clone], [.marquee, .ellipse], [.lasso, .polygonLasso], [.wand, .objectSelect], [.text], [.rectShape, .ellipseShape, .polygonShape, .lineShape, .pen],
                                     [.gradient, .bucket], [.blur, .sharpen, .smudge], [.dodge, .burn], [.eyedropper], [.hand]]
    var group: [ToolID] { Self.groups.first { $0.contains(self) }! }

    var label: String {
        switch self {
        case .move: "Move"; case .marquee: "Rectangle Selection"; case .ellipse: "Ellipse Selection"; case .lasso: "Lasso"; case .polygonLasso: "Polygon Lasso"
        case .wand: "Magic Wand"; case .objectSelect: "Object Selection"; case .spotHeal: "Spot Healing"; case .heal: "Healing Brush"; case .clone: "Clone Stamp"
        case .brush: "Brush"; case .pencil: "Pencil"; case .eraser: "Eraser"; case .gradient: "Gradient"; case .bucket: "Paint Bucket"; case .blur: "Blur"; case .sharpen: "Sharpen"; case .smudge: "Smudge"
        case .dodge: "Dodge"; case .burn: "Burn"; case .text: "Text"; case .pen: "Pen"; case .rectShape: "Rectangle"; case .ellipseShape: "Ellipse"; case .polygonShape: "Polygon"; case .lineShape: "Line"
        case .eyedropper: "Eyedropper"; case .hand: "Pan"
        }
    }
    var icon: String {
        switch self {
        case .move: "arrow.up.and.down.and.arrow.left.and.right"; case .marquee: "rectangle.dashed"; case .ellipse: "circle.dashed"; case .lasso: "lasso"; case .polygonLasso: "pentagon"
        case .wand: "wand.and.rays"; case .objectSelect: "person.and.background.dotted"; case .spotHeal: "bandage"; case .heal: "bandage.fill"; case .clone: "square.on.square.dashed"
        case .brush: "paintbrush.pointed"; case .pencil: "pencil"; case .eraser: "eraser"; case .gradient: "circle.lefthalf.filled"; case .bucket: "drop.fill"; case .blur: "drop"; case .sharpen: "triangle"; case .smudge: "hand.point.up.left"
        case .dodge: "sun.max"; case .burn: "flame"; case .text: "textformat"; case .pen: "pencil.tip"; case .rectShape: "rectangle"; case .ellipseShape: "circle"; case .polygonShape: "hexagon"; case .lineShape: "line.diagonal"
        case .eyedropper: "eyedropper"; case .hand: "hand.draw"
        }
    }
    var hint: String? {
        switch self {
        case .clone, .heal: "Turn on Set Source and tap where to copy from, then paint"
        case .polygonLasso: "Tap to add corners. Tap the first one to close the shape."
        case .pen: "Tap for corners, drag for curves. Tap the first point to close the shape."
        case .objectSelect: "Drag a box around something to select it"
        case .spotHeal: "Paint over a blemish to remove it"
        case .text: "Tap to add text, or tap existing text to edit it"
        default: nil
        }
    }
    var isBrush: Bool { [.brush, .pencil, .eraser, .spotHeal, .heal, .clone, .blur, .sharpen, .smudge, .dodge, .burn].contains(self) }
    var isSelection: Bool { [.marquee, .ellipse, .lasso, .polygonLasso, .wand, .objectSelect].contains(self) }
    var isShape: Bool { [.rectShape, .ellipseShape, .polygonShape, .lineShape, .pen].contains(self) }
    /// Tools with a strength instead of an opacity.
    var hasStrength: Bool { [.blur, .sharpen, .smudge, .dodge, .burn].contains(self) }

    var defaultBrush: BrushSettings {
        switch self {
        case .pencil: BrushSettings(size: 2, hardness: 1); case .eraser: BrushSettings(size: 60); case .clone: BrushSettings(size: 80, hardness: 0.5); case .heal: BrushSettings(size: 50, hardness: 0.5)
        case .spotHeal: BrushSettings(size: 40, hardness: 0.6); case .dodge, .burn: BrushSettings(size: 100, hardness: 0.3); case .blur, .sharpen, .smudge: BrushSettings(size: 60, hardness: 0.4)
        default: BrushSettings(size: 30)
        }
    }
    var defaultStrength: Double { self == .sharpen ? 0.3 : self == .smudge ? 0.6 : self == .blur ? 0.5 : 0.35 }
}
