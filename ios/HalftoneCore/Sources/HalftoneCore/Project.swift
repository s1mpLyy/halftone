import Foundation

/// PNG reading and writing, supplied by the app (ImageIO) or by tests.
public protocol ImageCodec: Sendable {
    func encodePNG(_ b: Bitmap) throws -> Data
    func decode(_ d: Data) throws -> Bitmap
}

/// The `.halftone` project format, shared with the web editor: JSON with images as PNG data URLs.
public enum Project {
    /// Remembers encoded layers between saves, so autosave only encodes what changed.
    public final class Cache {
        fileprivate var images: [String: (version: Int, url: String)] = [:]
        public init() {}
    }
    /// A document ready to be encoded away from the main thread.
    public struct Snapshot: @unchecked Sendable {
        fileprivate var json: [String: Any]
        fileprivate var layers: [Node]
        fileprivate struct Node { var json: [String: Any]; let key: String, version: Int; var image, mask: Bitmap?; var hasMask: Bool; var imageURL, maskURL: String?; var children: [Node] }
    }

    /// Copies what is needed to save. Layers that `cache` already holds are not copied.
    public static func snapshot(_ d: Doc, cache: Cache? = nil) -> Snapshot {
        func node(_ l: Layer) -> Snapshot.Node {
            let p = l.props, key = "\(l.id)"
            var j: [String: Any] = ["name": p.name, "kind": p.kind.rawValue, "x": p.x, "y": p.y, "visible": p.visible, "opacity": p.opacity, "blend": p.blend.rawValue,
                                    "locked": p.locked, "lockAlpha": p.lockAlpha, "clip": p.clip, "maskEnabled": p.maskEnabled, "expanded": p.expanded]
            j["text"] = p.text.map(json) ?? NSNull(); j["shape"] = p.shape.map(json) ?? NSNull()
            j["adjust"] = p.adjust.map(json) ?? NSNull(); j["styles"] = p.styles.map(json) ?? NSNull()
            if let m = p.preset { j["preset"] = ["id": m.id, "amount": m.amount] as [String: Any] }
            func hit(_ k: String) -> String? { cache?.images[k].flatMap { $0.version == l.version ? $0.url : nil } }
            let keep = p.kind == .raster || p.kind == .text
            let iu = keep ? hit(key) : nil, mu = p.mask == nil ? nil : hit(key + "m")
            return .init(json: j, key: key, version: l.version, image: keep && iu == nil ? p.bitmap?.copy() : nil, mask: mu == nil ? p.mask?.bitmap() : nil,
                         hasMask: p.mask != nil, imageURL: iu, maskURL: mu, children: l.children.map(node))
        }
        let ids = d.all.map(\.id)
        return Snapshot(json: ["format": "halftone", "version": 1, "name": d.name, "w": d.w, "h": d.h, "guidesH": d.guidesH, "guidesV": d.guidesV, "activeIndex": ids.firstIndex(of: d.activeId) ?? 0],
                        layers: d.layers.map(node))
    }

    /// Encodes a snapshot. Slow for large images; call it from a background thread (one at a time per cache).
    public static func encode(_ s: Snapshot, codec: ImageCodec, cache: Cache? = nil) throws -> Data {
        var used = Set<String>()
        func url(_ b: Bitmap?, _ have: String?, _ key: String, _ version: Int) throws -> String? {
            guard let u = try have ?? b.map({ "data:image/png;base64," + (try codec.encodePNG($0)).base64EncodedString() }) else { return nil }
            used.insert(key); cache?.images[key] = (version, u)
            return u
        }
        func out(_ n: Snapshot.Node) throws -> [String: Any] {
            var j = n.json
            if let u = try url(n.image, n.imageURL, n.key, n.version) { j["canvas"] = u }
            j["mask"] = n.hasMask ? try url(n.mask, n.maskURL, n.key + "m", n.version) ?? NSNull() : NSNull()
            j["children"] = try n.children.map(out)
            return j
        }
        var j = s.json
        j["layers"] = try s.layers.map(out)
        if let cache { cache.images = cache.images.filter { used.contains($0.key) } }
        return try JSONSerialization.data(withJSONObject: j)
    }

    public static func decode(_ data: Data, codec: ImageCodec) throws -> Doc {
        guard let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any], j["format"] as? String == "halftone",
              let w = int(j["w"]), let h = int(j["h"]) else { throw EditError("This isn’t a Halftone project, or it is damaged") }
        if let p = Doc.sizeProblem(w, h) { throw EditError(p) }
        let d = Doc(w, h, name: j["name"] as? String ?? "Untitled")
        d.guidesH = (j["guidesH"] as? [Any] ?? []).compactMap(num); d.guidesV = (j["guidesV"] as? [Any] ?? []).compactMap(num)
        func image(_ v: Any?) throws -> Bitmap? {
            guard let s = v as? String, let c = s.firstIndex(of: ",") else { return nil }
            guard let raw = Data(base64Encoded: String(s[s.index(after: c)...])) else { throw EditError("A layer in this project is damaged") }
            return try codec.decode(raw)
        }
        func layer(_ j: [String: Any]) throws -> Layer {
            guard let kind = (j["kind"] as? String).flatMap(LayerKind.init) else { throw EditError("This project was made with a newer version of Halftone") }
            let l = Layer(kind, name: j["name"] as? String ?? "Layer")
            var p = l.props
            p.x = int(j["x"]) ?? 0; p.y = int(j["y"]) ?? 0; p.visible = j["visible"] as? Bool ?? true; p.opacity = (num(j["opacity"]) ?? 1).clamped(0, 1)
            p.blend = (j["blend"] as? String).flatMap(BlendMode.init) ?? .normal
            p.locked = j["locked"] as? Bool ?? false; p.lockAlpha = j["lockAlpha"] as? Bool ?? false; p.clip = j["clip"] as? Bool ?? false
            p.maskEnabled = j["maskEnabled"] as? Bool ?? true; p.expanded = j["expanded"] as? Bool ?? true
            p.text = (j["text"] as? [String: Any]).map(text); p.shape = (j["shape"] as? [String: Any]).map(shape)
            p.adjust = (j["adjust"] as? [String: Any]).flatMap(adjust); p.styles = (j["styles"] as? [String: Any]).map(styles)
            if let m = j["preset"] as? [String: Any], let id = m["id"] as? String { p.preset = PresetMark(id: id, amount: (num(m["amount"]) ?? 1).clamped(0, 2)) }
            p.bitmap = try image(j["canvas"])
            if let m = try image(j["mask"]) { p.mask = m.w == w && m.h == h ? m.alphaMask() : m.alphaMask().crop(d.bounds) }
            if kind == .raster, p.bitmap == nil { p.bitmap = Bitmap(1, 1) }
            l.props = p
            l.children = try (j["children"] as? [[String: Any]] ?? []).map(layer)
            if kind == .shape || (kind == .text && p.bitmap == nil) { d.renderVector(l) }
            return l
        }
        d.layers = try (j["layers"] as? [[String: Any]] ?? []).map(layer)
        let all = d.all
        d.activeId = (int(j["activeIndex"]).flatMap { all.indices.contains($0) ? all[$0] : nil } ?? all.last)?.id ?? 0
        return d
    }

    // MARK: values

    static func num(_ v: Any?) -> Double? { (v as? NSNumber)?.doubleValue ?? v as? Double ?? (v as? Int).map(Double.init) }
    private static func int(_ v: Any?) -> Int? { num(v).flatMap { $0.isFinite && abs($0) < 1e9 ? Int($0.rounded()) : nil } }

    private static func json(_ t: TextData) -> [String: Any] {
        ["text": t.text, "font": t.font, "size": t.size, "color": t.color, "bold": t.bold, "italic": t.italic, "align": t.align.rawValue, "x": t.x, "y": t.y, "lineHeight": t.lineHeight, "letterSpacing": t.letterSpacing]
    }
    private static func text(_ j: [String: Any]) -> TextData {
        var t = TextData()
        t.text = j["text"] as? String ?? ""; t.font = j["font"] as? String ?? t.font; t.size = max(1, num(j["size"]) ?? t.size); t.color = j["color"] as? String ?? t.color
        t.bold = j["bold"] as? Bool ?? false; t.italic = j["italic"] as? Bool ?? false; t.align = (j["align"] as? String).flatMap(TextData.Align.init) ?? .left
        t.x = num(j["x"]) ?? 0; t.y = num(j["y"]) ?? 0; t.lineHeight = num(j["lineHeight"]) ?? 1.2; t.letterSpacing = num(j["letterSpacing"]) ?? 0
        return t
    }
    private static func json(_ s: ShapeData) -> [String: Any] {
        ["kind": s.kind.rawValue, "x": s.x, "y": s.y, "w": s.w, "h": s.h, "sides": s.sides, "radius": s.radius, "closed": s.closed, "strokeWidth": s.strokeWidth,
         "fill": s.fill ?? NSNull(), "stroke": s.stroke ?? NSNull(), "points": s.points.map { ["x": $0.x, "y": $0.y, "ix": $0.ix, "iy": $0.iy, "ox": $0.ox, "oy": $0.oy] }] as [String: Any]
    }
    private static func shape(_ j: [String: Any]) -> ShapeData {
        var s = ShapeData((j["kind"] as? String).flatMap(ShapeData.Kind.init) ?? .rect)
        s.x = num(j["x"]) ?? 0; s.y = num(j["y"]) ?? 0; s.w = num(j["w"]) ?? 0; s.h = num(j["h"]) ?? 0; s.sides = int(j["sides"]) ?? 6; s.radius = num(j["radius"]) ?? 0
        s.closed = j["closed"] as? Bool ?? false; s.strokeWidth = num(j["strokeWidth"]) ?? 0; s.fill = j["fill"] as? String; s.stroke = j["stroke"] as? String
        s.points = (j["points"] as? [[String: Any]] ?? []).map { p in
            let x = num(p["x"]) ?? 0, y = num(p["y"]) ?? 0
            return PathPoint(x: x, y: y, ix: num(p["ix"]) ?? x, iy: num(p["iy"]) ?? y, ox: num(p["ox"]) ?? x, oy: num(p["oy"]) ?? y)
        }
        return s
    }
    static func json(_ a: Adjustment) -> [String: Any] {
        var p: [String: Any] = a.values
        if a.type == .curves { p["channel"] = "rgb"; for (k, v) in a.curves { p[k] = v.map { [$0.x, $0.y] } } }
        return ["type": a.type.rawValue, "params": p]
    }
    static func adjust(_ j: [String: Any]) -> Adjustment? {
        guard let t = (j["type"] as? String).flatMap(AdjustType.init) else { return nil }
        var a = Adjustment(t)
        let p = j["params"] as? [String: Any] ?? [:]
        for d in t.params { if let v = num(p[d.key]) { a[d.key] = v } }
        if t == .curves { for c in Adjustment.channels {
            let pts = (p[c] as? [[Any]] ?? []).compactMap { q -> CurvePoint? in q.count == 2 ? num(q[0]).flatMap { x in num(q[1]).map { CurvePoint(x, $0) } } : nil }
            if pts.count > 1 { a.curves[c] = pts }
        } }
        return a
    }

    private static func json(_ s: LayerStyles) -> [String: Any] {
        func shadow(_ v: LayerStyles.Shadow) -> [String: Any] { ["enabled": v.enabled, "color": v.color, "opacity": v.opacity, "angle": v.angle, "distance": v.distance, "size": v.size] }
        func glow(_ v: LayerStyles.Glow) -> [String: Any] { ["enabled": v.enabled, "color": v.color, "opacity": v.opacity, "size": v.size] }
        let g = s.gradientOverlay, p = s.patternOverlay, b = s.bevel, t = s.satin
        return [
            "dropShadow": shadow(s.dropShadow), "innerShadow": shadow(s.innerShadow), "outerGlow": glow(s.outerGlow), "innerGlow": glow(s.innerGlow),
            "stroke": ["enabled": s.stroke.enabled, "color": s.stroke.color, "opacity": s.stroke.opacity, "size": s.stroke.size, "position": s.stroke.position.rawValue] as [String: Any],
            "bevel": ["enabled": b.enabled, "size": b.size, "depth": b.depth, "angle": b.angle, "highlight": b.highlight, "shadow": b.shadow, "opacity": b.opacity] as [String: Any],
            "colorOverlay": ["enabled": s.colorOverlay.enabled, "color": s.colorOverlay.color, "opacity": s.colorOverlay.opacity] as [String: Any],
            "satin": ["enabled": t.enabled, "color": t.color, "opacity": t.opacity, "angle": t.angle, "distance": t.distance, "size": t.size, "invert": t.invert] as [String: Any],
            "gradientOverlay": ["enabled": g.enabled, "opacity": g.opacity, "style": g.style.rawValue, "angle": g.angle, "scale": g.scale, "reverse": g.reverse,
                                "stops": g.stops.map { ["pos": $0.pos, "color": $0.color, "opacity": $0.opacity] as [String: Any] }] as [String: Any],
            "patternOverlay": ["enabled": p.enabled, "opacity": p.opacity, "scale": p.scale,
                               "pattern": ["id": p.pattern.id, "name": p.pattern.name, "w": p.pattern.w, "h": p.pattern.h, "data": p.pattern.data.base64EncodedString()] as [String: Any]] as [String: Any],
        ]
    }
    private static func styles(_ j: [String: Any]) -> LayerStyles {
        var s = LayerStyles()
        func sec(_ k: String, _ f: (_ on: Bool, _ n: (String, inout Double) -> Void, _ c: (String, inout String) -> Void, [String: Any]) -> Void) {
            guard let d = j[k] as? [String: Any] else { return }
            f(d["enabled"] as? Bool ?? false, { if let v = num(d[$0]) { $1 = v } }, { if let v = d[$0] as? String { $1 = v } }, d)
        }
        func shadow(_ v: inout LayerStyles.Shadow, _ k: String) { sec(k) { on, n, c, _ in v.enabled = on; c("color", &v.color); n("opacity", &v.opacity); n("angle", &v.angle); n("distance", &v.distance); n("size", &v.size) } }
        func glow(_ v: inout LayerStyles.Glow, _ k: String) { sec(k) { on, n, c, _ in v.enabled = on; c("color", &v.color); n("opacity", &v.opacity); n("size", &v.size) } }
        shadow(&s.dropShadow, "dropShadow"); shadow(&s.innerShadow, "innerShadow"); glow(&s.outerGlow, "outerGlow"); glow(&s.innerGlow, "innerGlow")
        sec("stroke") { on, n, c, d in s.stroke.enabled = on; c("color", &s.stroke.color); n("opacity", &s.stroke.opacity); n("size", &s.stroke.size); s.stroke.position = (d["position"] as? String).flatMap(LayerStyles.Stroke.Position.init) ?? .outside }
        sec("bevel") { on, n, c, _ in s.bevel.enabled = on; n("size", &s.bevel.size); n("depth", &s.bevel.depth); n("angle", &s.bevel.angle); n("opacity", &s.bevel.opacity); c("highlight", &s.bevel.highlight); c("shadow", &s.bevel.shadow) }
        sec("colorOverlay") { on, n, c, _ in s.colorOverlay.enabled = on; c("color", &s.colorOverlay.color); n("opacity", &s.colorOverlay.opacity) }
        sec("satin") { on, n, c, d in s.satin.enabled = on; c("color", &s.satin.color); n("opacity", &s.satin.opacity); n("angle", &s.satin.angle); n("distance", &s.satin.distance); n("size", &s.satin.size); s.satin.invert = d["invert"] as? Bool ?? false }
        sec("gradientOverlay") { on, n, _, d in
            s.gradientOverlay.enabled = on; n("opacity", &s.gradientOverlay.opacity); n("angle", &s.gradientOverlay.angle); n("scale", &s.gradientOverlay.scale)
            s.gradientOverlay.reverse = d["reverse"] as? Bool ?? false; s.gradientOverlay.style = (d["style"] as? String).flatMap(GradientStyle.init) ?? .linear
            let st = (d["stops"] as? [[String: Any]] ?? []).map { GradientStop(num($0["pos"]) ?? 0, $0["color"] as? String ?? "#000000", num($0["opacity"]) ?? 1) }
            if !st.isEmpty { s.gradientOverlay.stops = st }
        }
        sec("patternOverlay") { on, n, _, d in
            s.patternOverlay.enabled = on; n("opacity", &s.patternOverlay.opacity); n("scale", &s.patternOverlay.scale)
            if let p = d["pattern"] as? [String: Any], let w = int(p["w"]), let h = int(p["h"]), w > 0, h > 0, w <= 4096, h <= 4096,
               let data = (p["data"] as? String).flatMap({ Data(base64Encoded: $0) }), data.count >= w * h * 4 {
                s.patternOverlay.pattern = PatternData(id: p["id"] as? String ?? "pattern", name: p["name"] as? String ?? "Pattern", w: w, h: h, data: data)
            }
        }
        return s
    }
}
