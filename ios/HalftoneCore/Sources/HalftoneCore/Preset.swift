import Foundation

/// A named look: adjustments that are added together as layers, so everything about them stays editable.
public struct Preset: Identifiable, Equatable, Sendable {
    public struct Step: Equatable, Sendable {
        public var adjust: Adjustment, opacity: Double
        public init(_ a: Adjustment, opacity: Double = 1) { adjust = a; self.opacity = opacity }

        /// This step at another strength: 0 changes nothing, 1 is as designed and 2 goes twice as far.
        func scaled(_ amount: Double) -> Step {
            var a = adjust
            switch a.type {
            case .blackWhite, .invert, .threshold, .posterize: return Step(a, opacity: opacity * min(1, amount)) // on or off, so these fade
            case .hueSaturation where a["colorize"] >= 0.5: return Step(a, opacity: opacity * min(1, amount))
            case .curves: a.curves = a.curves.mapValues { $0.map { CurvePoint($0.x, ($0.x + ($0.y - $0.x) * amount).clamped(0, 255)) } }
            default: for p in a.type.params { a[p.key] = (p.def + (a[p.key] - p.def) * amount).clamped(p.min, p.max) }
            }
            return Step(a, opacity: opacity)
        }
    }
    public let id: String
    public var name: String
    public var steps: [Step]
    public init(id: String = UUID().uuidString, name: String, steps: [Step]) { self.id = id; self.name = name; self.steps = steps }

    public static let strength = 0.0...2

    /// A copy of a small picture with this look, for a thumbnail.
    public func applied(to b: Bitmap, amount: Double = 1) -> Bitmap {
        let d = Doc(b.w, b.h)
        d.layers = [Layer(.raster, name: "", bitmap: b)] + steps.map { $0.scaled(amount) }.map { s in
            let l = Layer(.adjustment, name: "")
            l.adjust = s.adjust; l.opacity = s.opacity
            return l
        }
        return d.composite()
    }
}

public struct PresetGroup: Identifiable, Equatable, Sendable {
    public var name: String, presets: [Preset]
    public var id: String { name }
    public init(name: String, presets: [Preset]) { self.name = name; self.presets = presets }

    /// The looks that come with Halftone. The Android app reads the same file.
    public static let builtIn: [PresetGroup] = {
        guard let u = Bundle.module.url(forResource: "presets", withExtension: "json"), let d = try? Data(contentsOf: u) else { return [] }
        return (try? decode(d)) ?? []
    }()

    /// Presets made with a newer version, with adjustments that don't exist here, are left out.
    public static func decode(_ data: Data) throws -> [PresetGroup] {
        guard let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any], j["format"] as? String == "halftone-presets", let groups = j["groups"] as? [[String: Any]] else {
            throw EditError("This isn’t a file with Halftone presets, or it is damaged")
        }
        return groups.map { g in
            PresetGroup(name: g["name"] as? String ?? "", presets: (g["presets"] as? [[String: Any]] ?? []).compactMap { p in
                guard let id = p["id"] as? String, let name = p["name"] as? String, let list = p["steps"] as? [[String: Any]] else { return nil }
                let steps = list.compactMap { s in Project.adjust(s).map { Preset.Step($0, opacity: (Project.num(s["opacity"]) ?? 1).clamped(0, 1)) } }
                return steps.isEmpty || steps.count < list.count ? nil : Preset(id: id, name: name, steps: steps)
            })
        }
    }
    public static func encode(_ groups: [PresetGroup]) throws -> Data {
        let j: [String: Any] = ["format": "halftone-presets", "version": 1, "groups": groups.map { g -> [String: Any] in
            ["name": g.name, "presets": g.presets.map { p -> [String: Any] in
                ["id": p.id, "name": p.name, "steps": p.steps.map { s -> [String: Any] in Project.json(s.adjust).merging(["opacity": s.opacity]) { $1 } }]
            }]
        }]
        return try JSONSerialization.data(withJSONObject: j)
    }
}

/// Which preset a layer belongs to and how strong it is, so the preset can be changed or replaced later.
public struct PresetMark: Equatable, Sendable {
    public var id: String, amount: Double
    public init(id: String, amount: Double) { self.id = id; self.amount = amount }
}

extension Doc {
    /// Layers added by the current preset, bottom to top.
    public var presetLayers: [Layer] { layers.filter { $0.preset != nil } }
    /// The preset in use.
    public var presetMark: PresetMark? { presetLayers.last?.preset }

    /// Shows a preset instead of the one in use, or none. It goes on top of the picture, limited to the selection if there is one.
    /// Not an undo step by itself, because it runs for every move of the strength slider.
    public func use(_ p: Preset?, amount: Double = 1) {
        let old = presetLayers, steps = p?.steps.map { $0.scaled(amount) } ?? [], mark = p.map { PresetMark(id: $0.id, amount: amount) }
        // the same preset at another strength keeps its layers
        if let p, old.allSatisfy({ $0.preset?.id == p.id }), old.map({ $0.adjust?.type }) == steps.map({ $0.adjust.type }) {
            for (l, s) in zip(old, steps) { l.adjust = s.adjust; l.opacity = s.opacity; l.preset = mark }
        } else {
            let mask = selection ?? old.first?.mask
            let at = old.first.flatMap { o in layers.firstIndex { $0 === o } } ?? layers.count
            let new = zip(p?.steps ?? [], steps).map { _, s in
                let l = Layer(.adjustment, name: "\(p?.name ?? ""): \(s.adjust.type.label)")
                l.adjust = s.adjust; l.opacity = s.opacity; l.preset = mark; l.mask = mask?.copy()
                return l
            }
            layers.removeAll { $0.preset != nil }
            layers.insert(contentsOf: new, at: at)
            // the layer being worked on stays active, so painting and filters keep working on the photo
            if active == nil { activeId = (at > 0 ? layers[at - 1] : layers.last)?.id ?? 0 }
        }
        onLayers?(); onChange?(nil)
    }

    /// Adjustments a new preset can be made from. Those inside groups or clipped to a layer change only that part of the picture.
    public var presetSources: [Layer] { layers.filter { $0.kind == .adjustment && $0.adjust != nil && $0.visible && !$0.clip && $0.opacity > 0 } }

    /// Makes a preset from adjustment layers, which then count as this preset.
    public func makePreset(_ name: String, from sources: [Layer]) -> Preset {
        let p = Preset(name: name, steps: sources.map { Preset.Step($0.adjust!, opacity: $0.opacity) })
        for l in layers { l.preset = sources.contains { $0 === l } ? PresetMark(id: p.id, amount: 1) : nil }
        onLayers?()
        return p
    }

    /// The picture as it is without the preset in use.
    public func compositeWithoutPreset() -> Bitmap {
        let out = Bitmap(w, h)
        renderLayers(layers.filter { $0.preset == nil }, into: out, region: bounds, .init())
        return out
    }
}
