import HalftoneCore
import SwiftUI

struct ToolSection: Identifiable {
    let title: String, items: [StripItem]
    var id: String { title }
}
/// One place in the tool strip: an edit of the whole picture or layer, or tools that share a button.
enum StripItem: Hashable {
    case presets, adjust, filters, crop, transform, tools([ToolID])
}

enum ToolID: String, CaseIterable, Identifiable {
    case move, marquee, ellipse, lasso, polygonLasso, wand, objectSelect, spotHeal, heal, clone, brush, pencil, eraser, gradient, bucket, blur, sharpen, smudge, dodge, burn, text, pen, rectShape, ellipseShape, polygonShape, lineShape, eyedropper, hand
    var id: String { rawValue }

    /// Everything in the tool strip, what people editing a photo need most first. The tool guide and the Tools menu use the same order.
    static let sections: [ToolSection] = [
        ToolSection(title: "Whole Picture", items: [.presets, .adjust, .filters, .crop]),
        ToolSection(title: "Retouch and Text", items: [.tools([.spotHeal, .heal, .clone]), .tools([.text])]),
        ToolSection(title: "Select and Move", items: [.tools([.objectSelect, .wand]), .tools([.lasso, .polygonLasso]), .tools([.marquee, .ellipse]), .tools([.move]), .transform]),
        ToolSection(title: "Paint", items: [.tools([.brush, .pencil]), .tools([.eraser]), .tools([.gradient, .bucket])]),
        ToolSection(title: "Shapes", items: [.tools([.rectShape, .ellipseShape, .polygonShape, .lineShape, .pen])]),
        ToolSection(title: "Touch Up", items: [.tools([.blur, .sharpen, .smudge]), .tools([.dodge, .burn])]),
        ToolSection(title: "Look Around", items: [.tools([.eyedropper]), .tools([.hand])]),
    ]
    /// Tools that share one place in the strip.
    static let groups: [[ToolID]] = sections.flatMap(\.items).compactMap { if case .tools(let t) = $0 { t } else { nil } }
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
    /// What it does, for the tool guide, the first use and pointer tooltips. At most 75 characters, starting with a verb.
    var about: String {
        switch self {
        case .move: "Drag to move the active layer or the selected pixels"
        case .marquee: "Drag to select a rectangle"
        case .ellipse: "Drag to select a circle or oval"
        case .lasso: "Draw around an area to select it"
        case .polygonLasso: "Tap corner by corner to select an area with straight edges"
        case .wand: "Tap a color to select the area around it"
        case .objectSelect: "Drag a box around something to select its exact outline"
        case .spotHeal: "Paint over a blemish to remove it"
        case .heal: "Copy texture from another spot and blend it in"
        case .clone: "Copy one part of the picture onto another"
        case .brush: "Paint with the foreground color"
        case .pencil: "Draw with hard, pixel-sharp edges"
        case .eraser: "Rub out parts of the active layer"
        case .gradient: "Drag to fill with a smooth change of color"
        case .bucket: "Tap to fill an area with color"
        case .blur: "Paint to soften details"
        case .sharpen: "Paint to bring out details"
        case .smudge: "Drag to smear colors like wet paint"
        case .dodge: "Paint to lighten"
        case .burn: "Paint to darken"
        case .text: "Tap to add text, or tap text to edit it"
        case .rectShape: "Drag to draw a rectangle, with rounded corners if you like"
        case .ellipseShape: "Drag to draw a circle or oval"
        case .polygonShape: "Drag to draw a shape with 3 to 24 sides"
        case .lineShape: "Drag to draw a straight line"
        case .pen: "Tap and drag to draw precise lines and curves"
        case .eyedropper: "Tap to pick up a color from the picture"
        case .hand: "Drag with one finger to move around the picture"
        }
    }
    /// How to use tools that need more than one step.
    var hint: String? {
        switch self {
        case .clone, .heal: "Turn on Set Source and tap where to copy from, then paint"
        case .polygonLasso: "Tap to add corners. Tap the first one to close the shape."
        case .pen: "Tap for corners, drag for curves. Tap the first point to close the shape."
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
