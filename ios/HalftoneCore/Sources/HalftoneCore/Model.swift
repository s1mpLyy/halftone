import Foundation

/// Raw values are the Canvas operation names used in `.halftone` files.
public enum BlendMode: String, CaseIterable, Sendable {
    case normal = "source-over", darken, multiply, colorBurn = "color-burn", lighten, screen, colorDodge = "color-dodge", add = "lighter"
    case overlay, softLight = "soft-light", hardLight = "hard-light", difference, exclusion, hue, saturation, color, luminosity

    public var label: String {
        switch self {
        case .normal: "Normal"
        case .add: "Linear Dodge (Add)"
        default: rawValue.split(separator: "-").map(\.capitalized).joined(separator: " ")
        }
    }
}

public enum LayerKind: String, Sendable { case raster, group, text, shape, adjustment }

public struct TextData: Equatable, Sendable {
    public enum Align: String, Sendable, CaseIterable { case left, center, right }
    public var text = "", font = "Helvetica Neue", size = 48.0, color = "#000000", bold = false, italic = false
    public var align = Align.left, x = 0.0, y = 0.0, lineHeight = 1.2, letterSpacing = 0.0
    public init() {}
}

public struct PathPoint: Equatable, Sendable {
    /// The point, its incoming handle (i) and its outgoing handle (o), all in document space.
    public var x, y, ix, iy, ox, oy: Double
    public init(x: Double, y: Double) { self.x = x; self.y = y; ix = x; iy = y; ox = x; oy = y }
    public init(x: Double, y: Double, ix: Double, iy: Double, ox: Double, oy: Double) { self.x = x; self.y = y; self.ix = ix; self.iy = iy; self.ox = ox; self.oy = oy }
}

public struct ShapeData: Equatable, Sendable {
    public enum Kind: String, Sendable { case rect, ellipse, polygon, line, path }
    public var kind = Kind.rect, x = 0.0, y = 0.0, w = 0.0, h = 0.0, sides = 6, radius = 0.0
    public var points: [PathPoint] = [], closed = false
    public var fill: String?, stroke: String?, strokeWidth = 4.0
    public init(_ kind: Kind = .rect) { self.kind = kind }
}

// MARK: - layer styles

public struct GradientStop: Equatable, Sendable {
    public var pos: Double, color: String, opacity: Double
    public init(_ pos: Double, _ color: String, _ opacity: Double = 1) { self.pos = pos; self.color = color; self.opacity = opacity }
}
public enum GradientStyle: String, CaseIterable, Sendable { case linear, radial, angle, reflected, diamond }

/// A repeating tile; `data` is w*h*4 straight RGBA bytes.
public struct PatternData: Equatable, Sendable, Identifiable {
    public var id, name: String, w, h: Int, data: Data
    public init(id: String, name: String, w: Int, h: Int, data: Data) { self.id = id; self.name = name; self.w = w; self.h = h; self.data = data }
}

public struct LayerStyles: Equatable, Sendable {
    public struct Shadow: Equatable, Sendable { public var enabled = false, color = "#000000", opacity = 0.6, angle = 120.0, distance = 8.0, size = 12.0; public init() {} }
    public struct Stroke: Equatable, Sendable {
        public enum Position: String, CaseIterable, Sendable { case outside, inside, center }
        public var enabled = false, color = "#000000", opacity = 1.0, size = 3.0, position = Position.outside; public init() {}
    }
    public struct Glow: Equatable, Sendable { public var enabled = false, color = "#ffe08a", opacity = 0.75, size = 16.0; public init() {} }
    public struct Bevel: Equatable, Sendable { public var enabled = false, size = 8.0, depth = 100.0, angle = 120.0, highlight = "#ffffff", shadow = "#000000", opacity = 0.6; public init() {} }
    public struct ColorOverlay: Equatable, Sendable { public var enabled = false, color = "#ff8a3d", opacity = 1.0; public init() {} }
    public struct Satin: Equatable, Sendable { public var enabled = false, color = "#000000", opacity = 0.4, angle = 20.0, distance = 10.0, size = 14.0, invert = false; public init() {} }
    public struct GradientOverlay: Equatable, Sendable {
        public var enabled = false, opacity = 1.0, style = GradientStyle.linear, angle = 90.0, scale = 100.0, reverse = false
        public var stops = [GradientStop(0, "#000000"), GradientStop(1, "#ffffff")]; public init() {}
    }
    public struct PatternOverlay: Equatable, Sendable { public var enabled = false, opacity = 1.0, scale = 100.0, pattern = builtinPatterns[0]; public init() {} }

    public var dropShadow = Shadow(), innerShadow = Shadow(), stroke = Stroke(), outerGlow = Glow(), innerGlow = Glow(), bevel = Bevel()
    public var colorOverlay = ColorOverlay(), satin = Satin(), gradientOverlay = GradientOverlay(), patternOverlay = PatternOverlay()
    public init() {
        innerShadow.distance = 5; innerShadow.size = 8
        innerGlow.color = "#ffffff"; innerGlow.opacity = 0.6; innerGlow.size = 10
    }
    public var anyEnabled: Bool {
        dropShadow.enabled || innerShadow.enabled || stroke.enabled || outerGlow.enabled || innerGlow.enabled || bevel.enabled
            || colorOverlay.enabled || satin.enabled || gradientOverlay.enabled || patternOverlay.enabled
    }
}

// MARK: - layers

/// Everything about a layer that undo restores, apart from its place in the tree.
public struct LayerProps {
    public var name: String
    public var kind: LayerKind
    /// Pixels of a raster layer, or the rendered cache of a text or shape layer, placed at (x, y).
    public var bitmap: Bitmap?
    public var x = 0, y = 0
    public var visible = true, opacity = 1.0, blend = BlendMode.normal
    public var locked = false, lockAlpha = false, clip = false
    /// Document-sized; 255 reveals.
    public var mask: Mask?
    public var maskEnabled = true, expanded = true
    public var text: TextData?, shape: ShapeData?, adjust: Adjustment?, styles: LayerStyles?
    public var preset: PresetMark?

    /// Same look and settings. Bitmaps compare by identity; caches of text and shapes are ignored.
    func same(_ o: LayerProps) -> Bool {
        let vector = kind == .text || kind == .shape
        return name == o.name && kind == o.kind && (vector || (bitmap === o.bitmap && x == o.x && y == o.y)) && visible == o.visible
            && opacity == o.opacity && blend == o.blend && locked == o.locked && lockAlpha == o.lockAlpha && clip == o.clip && mask === o.mask
            && maskEnabled == o.maskEnabled && expanded == o.expanded && text == o.text && shape == o.shape && adjust == o.adjust && styles == o.styles && preset == o.preset
    }
}

@dynamicMemberLookup
public final class Layer: Identifiable {
    private static var counter = 0
    private static let lock = NSLock()
    /// Locked because files are read on background threads.
    static func nextVersion() -> Int { lock.lock(); defer { lock.unlock() }; counter += 1; return counter }

    public let id: Int
    public var props: LayerProps
    /// Groups only, bottom to top.
    public var children: [Layer] = []
    /// Changes whenever the layer's look does; caches key on it.
    public private(set) var version: Int

    public init(_ kind: LayerKind, name: String, bitmap: Bitmap? = nil, x: Int = 0, y: Int = 0) {
        id = Self.nextVersion(); version = id
        props = LayerProps(name: name, kind: kind, bitmap: bitmap, x: x, y: y)
    }
    public subscript<T>(dynamicMember k: WritableKeyPath<LayerProps, T>) -> T {
        get { props[keyPath: k] }
        set { props[keyPath: k] = newValue; bump() }
    }
    public func bump() { version = Self.nextVersion() }

    public var isGroup: Bool { props.kind == .group }
    public var isVector: Bool { props.kind == .text || props.kind == .shape }
    public var hasStyles: Bool { props.styles?.anyEnabled ?? false }
    /// Where the bitmap sits in the document.
    public var frame: IntRect? { props.bitmap.map { IntRect(x: props.x, y: props.y, w: $0.w, h: $0.h) } }

    public func duplicate(renamed: Bool = true) -> Layer {
        let l = Layer(props.kind, name: props.name + (renamed ? " copy" : ""))
        let name = l.props.name
        l.props = props
        l.props.name = name
        l.props.bitmap = props.bitmap?.copy(); l.props.mask = props.mask?.copy()
        l.children = children.map { $0.duplicate(renamed: false) }
        return l
    }
}
