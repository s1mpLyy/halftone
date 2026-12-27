import Foundation
#if canImport(Compression)
import Compression
#endif

/// Photoshop documents: layers, groups, masks, blend modes, adjustment layers and layer effects.
/// Written from Adobe's published file format specification.
public enum PSD {
    public struct Result { public let doc: Doc; public let warnings: [String] }

    // MARK: - reading

    private struct Reader {
        let d: Data
        var p: Int, end: Int
        init(_ d: Data) { self.d = d.startIndex == 0 ? d : Data(d); p = 0; end = d.count }
        var left: Int { end - p }
        mutating func need(_ n: Int) throws { if n < 0 || n > left { throw EditError("This PSD file is damaged or cut short") } }
        mutating func u8() throws -> Int { try need(1); defer { p += 1 }; return Int(d[p]) }
        mutating func u16() throws -> Int { try need(2); defer { p += 2 }; return Int(d[p]) << 8 | Int(d[p + 1]) }
        mutating func i16() throws -> Int { Int(Int16(truncatingIfNeeded: try u16())) }
        mutating func u32() throws -> Int { let a = try u16(); return a << 16 | (try u16()) }
        mutating func i32() throws -> Int { Int(Int32(truncatingIfNeeded: try u32())) }
        mutating func f32() throws -> Double { sane(Double(Float(bitPattern: UInt32(try u32())))) }
        mutating func f64() throws -> Double { let a = UInt64(try u32()); return sane(Double(bitPattern: a << 32 | UInt64(try u32()))) }
        /// Damaged files can hold numbers that no later step could work with.
        private func sane(_ v: Double) -> Double { v.isFinite ? v.clamped(-1e6, 1e6) : 0 }
        /// A number of things that each take at least one byte.
        mutating func count() throws -> Int { let n = try u32(); try need(n); return n }
        mutating func data(_ n: Int) throws -> Data { try need(n); defer { p += n }; return d.subdata(in: p..<(p + n)) }
        mutating func tag() throws -> String { String(decoding: try data(4), as: Unicode.ASCII.self) }
        mutating func skip(_ n: Int) throws { try need(n); p += n }
        /// A reader for the next `n` bytes, which are skipped here.
        mutating func block(_ n: Int) throws -> Reader { try need(n); var r = self; r.end = p + n; p += n; return r }
        mutating func unicode() throws -> String {
            let n = try u32(); try need(n * 2)
            var u: [UInt16] = []
            for _ in 0..<n { u.append(UInt16(try u16())) }
            while u.last == 0 { u.removeLast() }
            return String(decoding: u, as: UTF16.self)
        }
    }

    private struct Record {
        var rect = IntRect(x: 0, y: 0, w: 0, h: 0), channels: [(id: Int, size: Int)] = [], blend = "norm", opacity = 255, clip = false, flags = 0
        var maskRect: IntRect?, maskDefault = 0, maskOff = false, name = "", blocks: [String: Reader] = [:]
        var planes: [Int: [UInt8]] = [:]
    }

    private static let blends: [(String, BlendMode)] = [
        ("norm", .normal), ("dark", .darken), ("mul ", .multiply), ("idiv", .colorBurn), ("lite", .lighten), ("scrn", .screen), ("div ", .colorDodge), ("lddg", .add), ("over", .overlay),
        ("sLit", .softLight), ("hLit", .hardLight), ("diff", .difference), ("smud", .exclusion), ("hue ", .hue), ("sat ", .saturation), ("colr", .color), ("lum ", .luminosity),
    ]

    public static func isPSD(_ d: Data) -> Bool { d.prefix(4).elementsEqual("8BPS".utf8) }

    public static func read(_ data: Data, name: String) throws -> Result {
        var r = Reader(data), warnings: [String] = []
        func warn(_ s: String) { if !warnings.contains(s) { warnings.append(s) } }
        guard isPSD(data) else { throw EditError("This isn’t a PSD file") }
        try r.skip(4)
        guard try r.u16() == 1 else { throw EditError("Large document files (PSB) can’t be opened yet") }
        try r.skip(6)
        let channels = try r.u16(), h = try r.u32(), w = try r.u32(), depth = try r.u16(), mode = try r.u16()
        guard depth == 8 || depth == 16 else { throw EditError("Only 8-bit and 16-bit PSD files can be opened") }
        guard mode == 3 || mode == 1 else { throw EditError("Only RGB and grayscale PSD files can be opened") }
        if let p = Doc.sizeProblem(w, h) { throw EditError(p) }
        if depth == 16 { warn("16-bit colour was converted to 8-bit") }
        let gray = mode == 1, bytes = depth / 8
        try r.skip(try r.u32())
        let doc = Doc(w, h, name: name)
        var light = 120.0
        var res = try r.block(try r.u32())
        while res.left >= 12 {
            guard try res.tag() == "8BIM" else { break }
            let id = try res.u16(), n = try res.u8()
            try res.skip(n + (n + 1) % 2)
            let size = try res.u32()
            var b = try res.block(size)
            if size % 2 == 1, res.left > 0 { try res.skip(1) }
            if id == 1037, size >= 4 { light = Double(try b.i32()) }
            if id == 1032, size >= 16 {
                try b.skip(12)
                for _ in 0..<min(try b.u32(), b.left / 5) {
                    let at = Double(try b.i32()) / 32
                    if try b.u8() == 1 { doc.guidesH.append(at) } else { doc.guidesV.append(at) }
                }
            }
        }

        var info = try r.block(try r.u32())
        var records: [Record] = []
        if info.left >= 4 {
            var li = try info.block(try info.u32())
            if li.left < 2, info.left >= 4 { // 16-bit files keep their layers in a tagged block instead
                try info.skip(min(info.left, try info.u32()))
                while info.left >= 12 {
                    _ = try info.tag()
                    let key = try info.tag(), n = try info.u32()
                    let b = try info.block(min(n, info.left))
                    if key == "Lr16" { li = b }
                    if n % 4 != 0 { try info.skip(min(info.left, 4 - n % 4)) }
                }
            }
            if li.left >= 2 { records = try readLayers(&li, bytes) }
        }

        var stack: [[Layer]] = [[]]
        for rec in records {
            var section = 0, sectionBlend = rec.blend
            if var b = rec.blocks["lsct"] ?? rec.blocks["lsdk"] { section = try b.u32(); if b.left >= 8 { try b.skip(4); sectionBlend = try b.tag() } }
            if section == 3 { stack.append([]); continue }
            let l: Layer
            if section == 1 || section == 2 {
                l = Layer(.group, name: rec.name)
                l.props.expanded = section == 1
                if stack.count > 1 { l.children = stack.removeLast() }
            } else if let a = try adjustment(rec) { l = Layer(.adjustment, name: rec.name); l.props.adjust = a } else {
                if let k = ["blwh", "mixr", "phfl", "grdm", "selc", "clrL"].first(where: { rec.blocks[$0] != nil }) { _ = k; warn("“\(rec.name)” is a kind of adjustment Halftone doesn’t have, so it was left out"); continue }
                l = Layer(.raster, name: rec.name, bitmap: bitmap(rec, gray) ?? Bitmap(1, 1), x: rec.rect.x, y: rec.rect.y)
                if ["SoCo", "GdFl", "PtFl", "vmsk", "vsms"].contains(where: { rec.blocks[$0] != nil }) {
                    if rec.rect.isEmpty { warn("“\(rec.name)” is a fill or shape without pixels in the file and appears empty") } else { warn("Shape and fill layers were opened as pixels") }
                }
                if var b = rec.blocks["TySh"], let t = try? text(&b, warn) { l.props.kind = .text; l.props.text = t }
            }
            let key = section == 0 ? rec.blend : sectionBlend
            if let m = blends.first(where: { $0.0 == key }) { l.props.blend = m.1 } else if key != "pass" { warn("Some blend modes aren’t supported and are shown as Normal") }
            l.props.opacity = Double(rec.opacity) / 255; l.props.visible = rec.flags & 2 == 0; l.props.clip = rec.clip; l.props.lockAlpha = rec.flags & 1 != 0
            if let mr = rec.maskRect {
                let m = Mask(w, h, fill: UInt8(rec.maskDefault))
                if let p = rec.planes[-2], !mr.isEmpty { let s = Mask(mr.w, mr.h); p.withUnsafeBufferPointer { _ = memcpy(s.px, $0.baseAddress!, min($0.count, mr.w * mr.h)) }; m.paste(s, mr.x, mr.y) }
                l.props.mask = m; l.props.maskEnabled = !rec.maskOff
            }
            if var b = rec.blocks["lfx2"] ?? rec.blocks["lmfx"], l.kind != .adjustment {
                do { try b.skip(4); l.props.styles = styles(try versioned(&b), light, warn) } catch { warn("The effects of “\(rec.name)” couldn’t be read") }
            }
            stack[stack.count - 1].append(l)
        }
        doc.layers = stack.flatMap { $0 }
        if doc.layers.isEmpty {
            // no layers: use the flattened image
            let kind = try r.u16(), n = min(channels, gray ? 2 : 4)
            var planes: [[UInt8]] = []
            if kind == 1 {
                let counts = try (0..<(h * channels)).map { _ in try r.u16() }
                for c in 0..<n { planes.append(try unpackRows(&r, Array(counts[(c * h)..<((c + 1) * h)]), w * bytes)) }
            } else if kind == 0 { for _ in 0..<n { planes.append([UInt8](try r.data(w * h * bytes))) } } else { throw EditError("This PSD’s compression isn’t supported") }
            planes = planes.map { narrow($0, bytes) }
            var rec = Record()
            rec.rect = doc.bounds
            for (i, p) in planes.enumerated() { rec.planes[i == (gray ? 1 : 3) ? -1 : i] = p }
            doc.layers = [Layer(.raster, name: "Background", bitmap: bitmap(rec, gray))]
        }
        doc.activeId = doc.layers.last!.id
        return Result(doc: doc, warnings: warnings)
    }

    private static func readLayers(_ r: inout Reader, _ bytes: Int) throws -> [Record] {
        var out: [Record] = []
        for _ in 0..<abs(try r.i16()) {
            var l = Record()
            func rect(_ r: inout Reader) throws -> IntRect { let t = try r.i32(), lf = try r.i32(), b = try r.i32(), rt = try r.i32(); return IntRect(x: lf, y: t, w: max(0, rt - lf), h: max(0, b - t)) }
            l.rect = try rect(&r)
            func check(_ r: IntRect) throws { if r.w > 60000 || r.h > 60000 || r.area > 200_000_000 { throw EditError("This PSD has a layer that is too large") } }
            try check(l.rect)
            for _ in 0..<(try r.u16()) { l.channels.append((try r.i16(), try r.u32())) }
            guard try r.tag() == "8BIM" else { throw EditError("This PSD file is damaged") }
            l.blend = try r.tag(); l.opacity = try r.u8(); l.clip = try r.u8() != 0; l.flags = try r.u8(); try r.skip(1)
            var x = try r.block(try r.u32())
            var m = try x.block(try x.u32())
            if m.left >= 18 { l.maskRect = try rect(&m); try check(l.maskRect!); l.maskDefault = try m.u8(); l.maskOff = try m.u8() & 2 != 0 }
            try x.skip(try x.u32())
            let n = try x.u8()
            l.name = String(data: try x.data(n), encoding: .macOSRoman) ?? "Layer"
            try x.skip(min(x.left, (4 - (n + 1) % 4) % 4))
            while x.left >= 12 {
                let sig = try x.tag()
                guard sig == "8BIM" || sig == "8B64" else { break }
                let key = try x.tag(), size = try x.u32()
                l.blocks[key] = try x.block(size)
                if size % 2 == 1, x.left > 0 { try x.skip(1) }
            }
            if var b = l.blocks["luni"], let s = try? b.unicode() { l.name = s }
            out.append(l)
        }
        for i in out.indices {
            for c in out[i].channels {
                var b = try r.block(c.size)
                let box = c.id == -2 ? out[i].maskRect ?? IntRect(x: 0, y: 0, w: 0, h: 0) : out[i].rect
                if box.isEmpty || c.id < -2 || c.id > 2 || b.left < 2 { continue }
                let kind = try b.u16(), row = box.w * bytes
                let raw: [UInt8]
                switch kind {
                case 0: raw = [UInt8](try b.data(row * box.h))
                case 1: let counts = try (0..<box.h).map { _ in try b.u16() }; raw = try unpackRows(&b, counts, row)
                default:
                    var v = try inflate(try b.data(b.left), row * box.h)
                    if kind == 3 { // each value is stored as the difference from the one to its left
                        for y in 0..<box.h {
                            let o = y * row
                            if bytes == 1 { for x in stride(from: 1, to: box.w, by: 1) { v[o + x] = v[o + x] &+ v[o + x - 1] } } else {
                                var last = 0
                                for x in 0..<box.w { last = (last + Int(v[o + x * 2]) << 8 + Int(v[o + x * 2 + 1])) & 0xFFFF; v[o + x * 2] = UInt8(last >> 8); v[o + x * 2 + 1] = UInt8(last & 255) }
                            }
                        }
                    }
                    raw = v
                }
                out[i].planes[c.id] = narrow(raw, bytes)
            }
        }
        return out
    }

    private static func narrow(_ p: [UInt8], _ bytes: Int) -> [UInt8] { bytes == 1 ? p : stride(from: 0, to: p.count, by: 2).map { p[$0] } }

    private static func inflate(_ d: Data, _ size: Int) throws -> [UInt8] {
        #if canImport(Compression)
        guard d.count > 2 else { throw EditError("This PSD file is damaged") }
        var out = [UInt8](repeating: 0, count: size)
        // the framework wants raw deflate, without the two-byte zlib header
        let n = d.withUnsafeBytes { compression_decode_buffer(&out, size, $0.baseAddress!.assumingMemoryBound(to: UInt8.self) + 2, d.count - 2, nil, COMPRESSION_ZLIB) }
        if n != size { throw EditError("This PSD file is damaged") }
        return out
        #else
        throw EditError("ZIP-compressed PSD layers aren’t supported on this platform")
        #endif
    }

    /// PackBits.
    private static func unpackRows(_ r: inout Reader, _ counts: [Int], _ row: Int) throws -> [UInt8] {
        var out = [UInt8](repeating: 0, count: row * counts.count)
        for (y, n) in counts.enumerated() {
            let b = try r.data(n)
            b.withUnsafeBytes { (s: UnsafeRawBufferPointer) in
                var i = 0, o = y * row
                let end = o + row
                while i < n, o < end {
                    let c = Int(Int8(bitPattern: s[i])); i += 1
                    if c >= 0 { for _ in 0...c where i < n && o < end { out[o] = s[i]; o += 1; i += 1 } } else if c > -128, i < n { let v = s[i]; i += 1; for _ in 0..<(1 - c) where o < end { out[o] = v; o += 1 } }
                }
            }
        }
        return out
    }

    private static func bitmap(_ r: Record, _ gray: Bool) -> Bitmap? {
        let n = r.rect.area
        guard n > 0, let c0 = r.planes[0], c0.count >= n else { return nil }
        let c1 = gray ? c0 : r.planes[1] ?? c0, c2 = gray ? c0 : r.planes[2] ?? c0, a = r.planes[-1]
        guard c1.count >= n, c2.count >= n, (a?.count ?? n) >= n else { return nil }
        let b = Bitmap(r.rect.w, r.rect.h)
        for i in 0..<n { let p = b.px + i * 4; p[0] = c0[i]; p[1] = c1[i]; p[2] = c2[i]; p[3] = a?[i] ?? 255 }
        premultiply(b.px, n)
        return b
    }

    private static func adjustment(_ r: Record) throws -> Adjustment? {
        guard var a = try rawAdjustment(r) else { return nil }
        for p in a.type.params { a.values[p.key] = a[p.key].clamped(p.min, p.max) }
        return a
    }
    private static func rawAdjustment(_ r: Record) throws -> Adjustment? {
        if var b = r.blocks["CgEd"], let d = try? versioned(&b), let v = d["Brgh"] as? Double { return Adjustment(.brightnessContrast, ["brightness": v, "contrast": d["Cntr"] as? Double ?? 0]) }
        if var b = r.blocks["brit"] { return Adjustment(.brightnessContrast, ["brightness": Double(try b.i16()), "contrast": Double(try b.i16())]) }
        if var b = r.blocks["levl"] {
            try b.skip(2)
            let v = try (0..<5).map { _ in Double(try b.u16()) }
            return Adjustment(.levels, ["inBlack": v[0], "inWhite": v[1], "outBlack": v[2], "outWhite": v[3], "gamma": v[4] / 100])
        }
        if var b = r.blocks["curv"] {
            var a = Adjustment(.curves)
            if try b.u8() != 0 { return a }
            let version = try b.u16(), mask = try b.u32()
            for i in 0..<4 where version == 1 ? mask >> i & 1 == 1 : i < mask {
                let pts = try (0..<(try b.u16())).map { _ in let y = Double(try b.u16()); return CurvePoint(Double(try b.u16()), y) }
                if pts.count > 1 { a.curves[Adjustment.channels[i]] = pts }
            }
            return a
        }
        if var b = r.blocks["expA"] { try b.skip(2); return Adjustment(.exposure, ["exposure": try b.f32(), "offset": try b.f32(), "gamma": try b.f32()]) }
        if var b = r.blocks["vibA"] { let d = try versioned(&b); return Adjustment(.vibrance, ["vibrance": d["vibrance"] as? Double ?? 0, "saturation": d["Strt"] as? Double ?? 0]) }
        if var b = r.blocks["hue2"] {
            try b.skip(2)
            let on = try b.u8() != 0
            try b.skip(1)
            let v = try (0..<6).map { _ in Double(try b.i16()) }
            if on, v[0] != 0 || v[1] != 0 || v[2] != 0 {
                let hue = v[0] < 0 ? v[0] + 360 : v[0]
                return Adjustment(.hueSaturation, ["hue": hue - 180, "saturation": ((v[1] / 100 - 0.25) / 0.75 * 100).rounded().clamped(-100, 100), "lightness": v[2], "colorize": 1])
            }
            return Adjustment(.hueSaturation, ["hue": v[3], "saturation": v[4], "lightness": v[5], "colorize": on ? 1 : 0])
        }
        if var b = r.blocks["blnc"] {
            var v: [String: Double] = [:]
            for t in ["s", "m", "h"] { for c in ["CR", "MG", "YB"] { v[t + c] = Double(try b.i16()) } }
            return Adjustment(.colorBalance, v)
        }
        if r.blocks["nvrt"] != nil { return Adjustment(.invert) }
        if var b = r.blocks["post"] { return Adjustment(.posterize, ["levels": Double(try b.u16())]) }
        if var b = r.blocks["thrs"] { return Adjustment(.threshold, ["level": Double(try b.u16())]) }
        return nil
    }

    // MARK: descriptors

    private static func versioned(_ r: inout Reader) throws -> [String: Any] { try r.skip(4); return try descriptor(&r, 0) }
    private static func key(_ r: inout Reader) throws -> String { let n = try r.u32(); return n == 0 ? try r.tag() : String(decoding: try r.data(n), as: UTF8.self) }
    private static func descriptor(_ r: inout Reader, _ depth: Int) throws -> [String: Any] {
        if depth > 40 { throw EditError("This PSD file is damaged") }
        _ = try r.unicode(); _ = try key(&r)
        var out: [String: Any] = [:]
        for _ in 0..<(try r.count()) { let k = try key(&r); out[k] = try value(&r, try r.tag(), depth) }
        return out
    }
    private static func value(_ r: inout Reader, _ type: String, _ depth: Int) throws -> Any {
        switch type {
        case "Objc", "GlbO": return try descriptor(&r, depth + 1)
        case "VlLs": return try (0..<(try r.count())).map { _ in try value(&r, try r.tag(), depth + 1) } as [Any]
        case "doub": return try r.f64()
        case "UntF": try r.skip(4); return try r.f64()
        case "TEXT": return try r.unicode()
        case "enum": _ = try key(&r); return try key(&r)
        case "long": return Double(try r.i32())
        case "comp": try r.skip(4); return Double(try r.u32())
        case "bool": return try r.u8() != 0
        case "tdta", "alis": return try r.data(try r.u32())
        case "type", "GlbC": _ = try r.unicode(); return try key(&r)
        default: throw EditError("Unknown value in PSD")
        }
    }

    private static func styles(_ d: [String: Any], _ light: Double, _ warn: (String) -> Void) -> LayerStyles? {
        var s = LayerStyles(), any = false
        let all = d["masterFXSwitch"] as? Bool ?? true, scale = (d["Scl "] as? Double ?? 100) / 100
        func sec(_ k: String, _ multi: String = "", _ f: ([String: Any], Bool) -> Void) {
            let list = d[multi] as? [Any]
            guard let e = (list?.first ?? d[k]) as? [String: Any] else { return }
            if (list?.count ?? 0) > 1 { warn("Only the first of several identical effects on a layer is kept") }
            any = true; f(e, all && (e["enab"] as? Bool ?? true))
        }
        func col(_ e: [String: Any], _ k: String = "Clr ", _ def: String = "#000000") -> String {
            guard let c = e[k] as? [String: Any], let r = c["Rd  "] as? Double, let g = c["Grn "] as? Double, let b = c["Bl  "] as? Double else { return def }
            return RGB(u8(r), u8(g), u8(b)).hex
        }
        func pct(_ e: [String: Any], _ k: String, _ def: Double) -> Double { (((e[k] as? Double ?? def * 100) * 10).rounded() / 1000).clamped(0, 1) }
        func px(_ e: [String: Any], _ k: String, _ def: Double) -> Double { (e[k] as? Double).map { ($0 * scale).clamped(0, 1000) } ?? def }
        func angle(_ e: [String: Any]) -> Double { e["uglg"] as? Bool ?? false ? light : e["lagl"] as? Double ?? light }
        func shadow(_ v: inout LayerStyles.Shadow, _ e: [String: Any], _ on: Bool) { v.enabled = on; v.color = col(e); v.opacity = pct(e, "Opct", 0.75); v.angle = angle(e); v.distance = px(e, "Dstn", 5); v.size = px(e, "blur", 5) }
        func glow(_ v: inout LayerStyles.Glow, _ e: [String: Any], _ on: Bool) { v.enabled = on; v.color = col(e, "Clr ", "#ffffbe"); v.opacity = pct(e, "Opct", 0.75); v.size = px(e, "blur", 5) }
        sec("DrSh", "dropShadowMulti") { shadow(&s.dropShadow, $0, $1) }
        sec("IrSh", "innerShadowMulti") { shadow(&s.innerShadow, $0, $1) }
        sec("OrGl") { glow(&s.outerGlow, $0, $1) }
        sec("IrGl") { glow(&s.innerGlow, $0, $1) }
        sec("FrFX", "frameFXMulti") { e, on in
            s.stroke.enabled = on; s.stroke.color = col(e); s.stroke.opacity = pct(e, "Opct", 1); s.stroke.size = px(e, "Sz  ", 3)
            s.stroke.position = ["InsF": .inside, "CtrF": .center][e["Styl"] as? String ?? ""] ?? .outside
        }
        sec("SoFi", "solidFillMulti") { e, on in s.colorOverlay.enabled = on; s.colorOverlay.color = col(e); s.colorOverlay.opacity = pct(e, "Opct", 1) }
        sec("ebbl") { e, on in
            s.bevel.enabled = on; s.bevel.size = px(e, "blur", 5); s.bevel.depth = (e["srgR"] as? Double ?? 100).clamped(0, 1000); s.bevel.angle = angle(e)
            s.bevel.highlight = col(e, "hglC", "#ffffff"); s.bevel.shadow = col(e, "sdwC"); s.bevel.opacity = pct(e, "hglO", 0.75)
        }
        sec("ChFX") { e, on in
            s.satin.enabled = on; s.satin.color = col(e); s.satin.opacity = pct(e, "Opct", 0.5); s.satin.angle = e["lagl"] as? Double ?? 19
            s.satin.distance = px(e, "Dstn", 11); s.satin.size = px(e, "blur", 14); s.satin.invert = e["Invr"] as? Bool ?? false
        }
        sec("GrFl", "gradientFillMulti") { e, on in
            var scale = e["Scl "] as? Double ?? 100
            if scale > 1000 { scale /= 100 } // the web editor writes 100% as 10000%
            scale = scale.clamped(1, 1000)
            s.gradientOverlay.enabled = on; s.gradientOverlay.opacity = pct(e, "Opct", 1); s.gradientOverlay.angle = e["Angl"] as? Double ?? 90
            s.gradientOverlay.scale = scale; s.gradientOverlay.reverse = e["Rvrs"] as? Bool ?? false
            s.gradientOverlay.style = ["Rdl ": .radial, "Angl": .angle, "Rflc": .reflected, "Dmnd": .diamond][e["Type"] as? String ?? ""] ?? .linear
            guard let g = e["Grad"] as? [String: Any], let cs = g["Clrs"] as? [[String: Any]], !cs.isEmpty else { warn("Noise gradients are shown as black to white"); return }
            func at(_ d: [String: Any]) -> Double { ((d["Lctn"] as? Double ?? 0) / 4096 * 1000).rounded().clamped(0, 1000) / 1000 }
            let colors = cs.map { (at($0), RGB(hex: col($0))) }.sorted { $0.0 < $1.0 }
            let ops = (g["Trns"] as? [[String: Any]] ?? []).map { (at($0), pct($0, "Opct", 1)) }.sorted { $0.0 < $1.0 }
            // colours and opacities have separate stops; merge them into one list
            func mix<T>(_ l: [(Double, T)], _ t: Double, _ f: (T, T, Double) -> T) -> T {
                guard let i = l.firstIndex(where: { $0.0 >= t }) else { return l.last!.1 }
                if i == 0 { return l[0].1 }
                let a = l[i - 1], b = l[i]
                return f(a.1, b.1, (t - a.0) / max(1e-9, b.0 - a.0))
            }
            s.gradientOverlay.stops = Set(colors.map(\.0) + ops.map(\.0)).sorted().map { t in
                func ch(_ a: UInt8, _ b: UInt8, _ f: Double) -> UInt8 { u8(Double(a) + (Double(b) - Double(a)) * f) }
                let c = mix(colors, t) { RGB(ch($0.r, $1.r, $2), ch($0.g, $1.g, $2), ch($0.b, $1.b, $2)) }
                return GradientStop(t, c.hex, ops.isEmpty ? 1 : mix(ops, t) { $0 + ($1 - $0) * $2 })
            }
        }
        if d["patternFill"] != nil { warn("Pattern overlays in PSD files aren’t kept yet") }
        return any ? s : nil
    }

    /// Text settings of a type layer. Mixed styles use the first one.
    private static func text(_ r: inout Reader, _ warn: (String) -> Void) throws -> TextData? {
        try r.skip(2)
        let m = try (0..<6).map { _ in try r.f64() }
        try r.skip(2)
        let d = try versioned(&r)
        guard let string = d["Txt "] as? String, let raw = d["EngineData"] as? Data, d["Ornt"] as? String != "Vrtc" else { return nil }
        // Rotated or skewed text can't be redrawn by Halftone, so it stays as pixels.
        if abs(m[1]) > 1e-3 || abs(m[2]) > 1e-3 { warn("Rotated text was opened as pixels"); return nil }
        let e = String(data: raw, encoding: .isoLatin1) ?? ""
        let run = e.range(of: "/StyleRun").flatMap { a in e.range(of: "/RunArray", range: a.upperBound..<e.endIndex) }.map { String(e[$0.upperBound...]) } ?? e
        func find(_ k: String, _ s: String) -> String? {
            guard let a = s.range(of: "/\(k) ") else { return nil }
            return String(s[a.upperBound...].prefix { !$0.isNewline && $0 != "/" }).trimmingCharacters(in: .whitespaces)
        }
        var t = TextData()
        t.text = string.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
        let size = find("FontSize", run).flatMap(Double.init) ?? 12
        t.size = (size * abs(m[3]) * 1000).rounded() / 1000
        if let v = run.range(of: "/FillColor").flatMap({ find("Values", String(run[$0.upperBound...].prefix(200))) }) {
            let c = v.trimmingCharacters(in: CharacterSet(charactersIn: "[] ")).split(separator: " ").compactMap { Double($0) }
            if c.count == 4 { t.color = RGB(u8(c[1] * 255), u8(c[2] * 255), u8(c[3] * 255)).hex }
        }
        t.letterSpacing = (find("Tracking", run).flatMap(Double.init) ?? 0) / 1000 * t.size
        if find("AutoLeading", run) == "false", let l = find("Leading", run).flatMap(Double.init), size > 0 { t.lineHeight = l / size }
        t.align = [1: .right, 2: .center][find("Justification", e).flatMap(Int.init) ?? 0] ?? .left
        if let f = e.range(of: "/FontSet") {
            let names = fontNames(raw.suffix(from: raw.index(raw.startIndex, offsetBy: e.distance(from: e.startIndex, to: f.lowerBound))))
            let i = find("Font", run).flatMap(Int.init) ?? 0
            if names.indices.contains(i) { (t.font, t.bold, t.italic) = family(names[i]) }
        }
        if find("FauxBold", run) == "true" { t.bold = true }
        if find("FauxItalic", run) == "true" { t.italic = true }
        t.x = m[4]; t.y = m[5] - t.baseline
        return t
    }
    /// Every `/Name (…)` string; they are UTF-16 with a byte order mark, with ( ) \ escaped.
    private static func fontNames(_ d: Data) -> [String] {
        let b = [UInt8](d), key = Array("/Name (".utf8)
        var out: [String] = [], i = 0
        while i + key.count < b.count {
            if !b[i..<(i + key.count)].elementsEqual(key) { i += 1; continue }
            i += key.count
            var s: [UInt8] = []
            while i < b.count, b[i] != 41 { if b[i] == 92 { i += 1; if i >= b.count { break } }; s.append(b[i]); i += 1 }
            out.append(String(bytes: s, encoding: s.starts(with: [0xFE, 0xFF]) ? .utf16 : .utf8) ?? "")
        }
        return out
    }
    /// "OpenSans-BoldItalic" to ("Open Sans", true, true).
    static func family(_ ps: String) -> (String, Bool, Bool) {
        let parts = ps.split(separator: "-", maxSplits: 1).map(String.init), style = parts.count > 1 ? parts[1].lowercased() : ""
        var f = parts.first ?? "Helvetica Neue"
        for s in ["PSMT", "MT", "PS"] where f.hasSuffix(s) && f.count > s.count { f.removeLast(s.count); break }
        f = f.replacingOccurrences(of: "([a-z])([A-Z])", with: "$1 $2", options: .regularExpression)
        return (f, ["bold", "black", "heavy", "demi"].contains { style.contains($0) }, style.contains("italic") || style.contains("oblique"))
    }

    // MARK: - writing

    private struct Writer {
        var d = Data()
        mutating func u8(_ v: Int) { d.append(UInt8(truncatingIfNeeded: v)) }
        mutating func u16(_ v: Int) { u8(v >> 8); u8(v) }
        mutating func u32(_ v: Int) { u16(v >> 16); u16(v) }
        mutating func f32(_ v: Double) { u32(Int(Float(v).bitPattern)) }
        mutating func f64(_ v: Double) { let b = v.bitPattern; u32(Int(b >> 32)); u32(Int(b & 0xFFFF_FFFF)) }
        mutating func tag(_ s: String) { d.append(contentsOf: s.utf8) }
        mutating func unicode(_ s: String) { let u = Array(s.utf16) + [0]; u32(u.count); u.forEach { u16(Int($0)) } }
        /// A length, then the content padded to a multiple of `pad`.
        mutating func sized(pad: Int = 1, _ f: (inout Writer) -> Void) {
            var w = Writer()
            f(&w)
            while w.d.count % pad != 0 { w.u8(0) }
            u32(w.d.count); d.append(w.d)
        }
        mutating func block(_ key: String, _ f: (inout Writer) -> Void) { tag("8BIM"); tag(key); sized(pad: 4, f) }
    }

    private indirect enum Value { case obj(String, [(String, Value)]), list([Value]), num(Double), unit(String, Double), text(String), choice(String, String), int(Int), bool(Bool) }

    private static func write(_ w: inout Writer, key k: String) { if k.utf8.count == 4 { w.u32(0) } else { w.u32(k.utf8.count) }; w.tag(k) }
    private static func write(_ w: inout Writer, _ cls: String, _ items: [(String, Value)]) {
        w.unicode(""); write(&w, key: cls); w.u32(items.count)
        for (k, v) in items { write(&w, key: k); write(&w, v) }
    }
    private static func write(_ w: inout Writer, _ v: Value) {
        switch v {
        case .obj(let c, let i): w.tag("Objc"); write(&w, c, i)
        case .list(let l): w.tag("VlLs"); w.u32(l.count); l.forEach { write(&w, $0) }
        case .num(let n): w.tag("doub"); w.f64(n)
        case .unit(let u, let n): w.tag("UntF"); w.tag(u); w.f64(n)
        case .text(let s): w.tag("TEXT"); w.unicode(s)
        case .choice(let t, let s): w.tag("enum"); write(&w, key: t); write(&w, key: s)
        case .int(let n): w.tag("long"); w.u32(n)
        case .bool(let b): w.tag("bool"); w.u8(b ? 1 : 0)
        }
    }

    private struct Entry { var layer: Layer?, name = "", section = 0, rect = IntRect(x: 0, y: 0, w: 0, h: 0), channels: [(Int, Data)] = [] }

    /// Writes a layered PSD. Text and shapes are written as pixels.
    public static func write(_ doc: Doc) -> (data: Data, warnings: [String]) {
        var warnings: [String] = []
        func warn(_ s: String) { if !warnings.contains(s) { warnings.append(s) } }
        var entries: [Entry] = []
        func add(_ list: [Layer]) {
            for l in list {
                if l.isGroup { entries.append(Entry(name: "</Layer group>", section: 3)); add(l.children) }
                var e = Entry(layer: l, name: l.name, section: l.isGroup ? (l.expanded ? 1 : 2) : 0)
                if l.kind == .adjustment, l.adjust?.type == .blackWhite { warn("“\(l.name)”: Black & White adjustment layers can’t be saved to PSD yet"); continue }
                if l.isVector { warn("Text and shapes are saved as pixels in PSD files") }
                var b: Bitmap?
                if let f = l.props.bitmap?.alphaBounds(), !l.isGroup { b = l.props.bitmap!.crop(f); e.rect = f.offset(l.x, l.y) }
                e.channels = [-1, 0, 1, 2].map { c in (c, b.map { pack(w: $0.w, h: $0.h, plane($0, c)) } ?? Data([0, 0])) }
                if let m = l.props.mask { e.channels.append((-2, pack(w: m.w, h: m.h, Array(UnsafeBufferPointer(start: m.px, count: m.w * m.h))))) }
                if l.props.styles?.patternOverlay.enabled ?? false { warn("Pattern overlays aren’t saved to PSD files yet") }
                entries.append(e)
            }
        }
        add(doc.layers)

        var w = Writer()
        w.tag("8BPS"); w.u16(1); w.d.append(Data(count: 6)); w.u16(4); w.u32(doc.h); w.u32(doc.w); w.u16(8); w.u16(3)
        w.u32(0)
        w.sized { w in
            func resource(_ id: Int, _ f: (inout Writer) -> Void) { w.tag("8BIM"); w.u16(id); w.u16(0); w.sized(pad: 2, f) }
            resource(1037) { $0.u32(120) }
            if !doc.guidesH.isEmpty || !doc.guidesV.isEmpty {
                resource(1032) { w in
                    w.u32(1); w.u32(576); w.u32(576); w.u32(doc.guidesH.count + doc.guidesV.count)
                    for g in doc.guidesH { w.u32(Int((g * 32).rounded())); w.u8(1) }
                    for g in doc.guidesV { w.u32(Int((g * 32).rounded())); w.u8(0) }
                }
            }
        }
        w.sized { w in
            w.sized(pad: 4) { w in
                w.u16(-entries.count) // negative: the merged image's fourth channel is transparency
                for e in entries { record(&w, e, doc) }
                for e in entries { for c in e.channels { w.d.append(c.1) } }
            }
            w.u32(0)
        }
        // merged image
        let m = doc.composite()
        w.u16(1)
        let rows = [0, 1, 2, -1].map { packRows(w: m.w, h: m.h, plane(m, $0)) }
        for r in rows { r.counts.forEach { w.u16($0) } }
        for r in rows { w.d.append(r.data) }
        return (w.d, warnings)
    }

    private static func record(_ w: inout Writer, _ e: Entry, _ doc: Doc) {
        let l = e.layer
        w.u32(e.rect.y); w.u32(e.rect.x); w.u32(e.rect.maxY); w.u32(e.rect.maxX)
        w.u16(e.channels.count)
        for c in e.channels { w.u16(c.0); w.u32(c.1.count) }
        let blend = blends.first { $0.1 == l?.blend ?? .normal }!.0
        w.tag("8BIM"); w.tag(blend); w.u8(Int(u8((l?.opacity ?? 1) * 255))); w.u8(l?.clip ?? false ? 1 : 0)
        w.u8((l?.lockAlpha ?? false ? 1 : 0) | (l?.visible ?? true ? 0 : 2) | 8); w.u8(0)
        w.sized(pad: 2) { w in
            w.sized { w in
                guard let m = l?.mask else { return }
                w.u32(0); w.u32(0); w.u32(m.h); w.u32(m.w); w.u8(0); w.u8(l!.maskEnabled ? 0 : 2); w.u16(0)
            }
            w.u32(0)
            let ascii = e.name.unicodeScalars.map { $0.isASCII ? UInt8($0.value) : 63 }.prefix(255)
            w.u8(ascii.count); w.d.append(contentsOf: ascii)
            for _ in 0..<((4 - (ascii.count + 1) % 4) % 4) { w.u8(0) }
            w.block("luni") { $0.unicode(e.name) }
            if e.section != 0 { w.block("lsct") { w in w.u32(e.section); if e.section != 3 { w.tag("8BIM"); w.tag(blend) } } }
            if let a = l?.adjust { adjustment(&w, a) }
            if let s = l?.styles { effects(&w, s) }
        }
    }

    private static func adjustment(_ w: inout Writer, _ a: Adjustment) {
        func i(_ k: String) -> Int { Int(a[k].rounded()) }
        switch a.type {
        case .brightnessContrast: w.block("brit") { w in w.u16(i("brightness")); w.u16(i("contrast")); w.u16(127); w.u16(0) }
        case .levels:
            w.block("levl") { w in
                func plain(_ w: inout Writer) { for v in [0, 255, 0, 255, 100] { w.u16(v) } }
                w.u16(2)
                for v in [i("inBlack"), i("inWhite"), i("outBlack"), i("outWhite"), Int((a["gamma"] * 100).rounded())] { w.u16(v) }
                for _ in 1..<29 { plain(&w) }
                w.tag("Lvls"); w.u16(3); w.u16(62)
                for _ in 29..<62 { plain(&w) }
            }
        case .curves:
            w.block("curv") { w in
                let c = Adjustment.channels.map { a.curves[$0] ?? Adjustment.identity }
                func pts(_ w: inout Writer, _ p: [CurvePoint]) { w.u16(p.count); for q in p { w.u16(Int(q.y.rounded())); w.u16(Int(q.x.rounded())) } }
                w.u8(0); w.u16(1); w.u32(15); c.forEach { pts(&w, $0) }
                w.tag("Crv "); w.u16(4); w.u32(4)
                for (n, p) in c.enumerated() { w.u16(n); pts(&w, p) }
            }
        case .exposure: w.block("expA") { w in w.u16(1); w.f32(a["exposure"]); w.f32(a["offset"]); w.f32(a["gamma"]) }
        case .vibrance: w.block("vibA") { w in w.u32(16); write(&w, "null", [("vibrance", .int(i("vibrance"))), ("Strt", .int(i("saturation")))]) }
        case .hueSaturation:
            w.block("hue2") { w in
                let on = a["colorize"] >= 0.5, hue = i("hue") + 180
                w.u16(2); w.u8(on ? 1 : 0); w.u8(0)
                w.u16(on ? (hue > 180 ? hue - 360 : hue) : 0); w.u16(on ? Int((25 + a["saturation"] * 0.75).rounded().clamped(0, 100)) : 25); w.u16(on ? i("lightness") : 0)
                w.u16(i("hue")); w.u16(i("saturation")); w.u16(i("lightness"))
                // the six colour ranges, unchanged
                for r in [[315, 345, 15, 45], [15, 45, 75, 105], [75, 105, 135, 165], [135, 165, 195, 225], [195, 225, 255, 285], [255, 285, 315, 345]] { r.forEach { w.u16($0) }; for _ in 0..<3 { w.u16(0) } }
            }
        case .colorBalance: w.block("blnc") { w in for t in ["s", "m", "h"] { for c in ["CR", "MG", "YB"] { w.u16(i(t + c)) } }; w.u8(1); w.u8(0) }
        case .invert: w.block("nvrt") { _ in }
        case .posterize: w.block("post") { w in w.u16(i("levels")); w.u16(0) }
        case .threshold: w.block("thrs") { w in w.u16(i("level")); w.u16(0) }
        case .blackWhite: break
        }
    }

    private static func effects(_ w: inout Writer, _ s: LayerStyles) {
        func col(_ hex: String) -> Value { let c = RGB(hex: hex); return .obj("RGBC", [("Rd  ", .num(Double(c.r))), ("Grn ", .num(Double(c.g))), ("Bl  ", .num(Double(c.b)))]) }
        func px(_ v: Double) -> Value { .unit("#Pxl", v) }
        func pc(_ v: Double) -> Value { .unit("#Prc", v * 100) }
        let normal = Value.choice("BlnM", "Nrml"), zero = px(0)
        let contour = Value.obj("ShpC", [("Nm  ", .text("Linear")), ("Crv ", .list([.obj("CrPt", [("Hrzn", .num(0)), ("Vrtc", .num(0))]), .obj("CrPt", [("Hrzn", .num(255)), ("Vrtc", .num(255))])]))])
        func base(_ on: Bool) -> [(String, Value)] { [("enab", .bool(on)), ("present", .bool(true)), ("showInDialog", .bool(true))] }
        func shadow(_ v: LayerStyles.Shadow, _ c: String) -> Value {
            .obj(c, base(v.enabled) + [("Md  ", normal), ("Clr ", col(v.color)), ("Opct", pc(v.opacity)), ("uglg", .bool(false)), ("lagl", .unit("#Ang", v.angle)), ("Dstn", px(v.distance)), ("Ckmt", zero),
                                       ("blur", px(v.size)), ("Nose", pc(0)), ("AntA", .bool(false)), ("TrnS", contour)] + (c == "DrSh" ? [("layerConceals", .bool(true))] : []))
        }
        func glow(_ v: LayerStyles.Glow, _ c: String) -> Value {
            .obj(c, base(v.enabled) + [("Md  ", normal), ("Clr ", col(v.color)), ("Opct", pc(v.opacity)), ("GlwT", .choice("BETE", "SfBL")), ("Ckmt", zero), ("blur", px(v.size)), ("Nose", pc(0)), ("ShdN", pc(0)),
                                       ("AntA", .bool(false))] + (c == "IrGl" ? [("glwS", .choice("IGSr", "SrcE"))] : []) + [("TrnS", contour), ("Inpr", pc(0.5))])
        }
        // only effects that differ from their switched-off defaults are worth writing
        let off = LayerStyles()
        var fx: [(String, Value)] = [("Scl ", pc(1)), ("masterFXSwitch", .bool(true))]
        if s.dropShadow != off.dropShadow { fx.append(("DrSh", shadow(s.dropShadow, "DrSh"))) }
        if s.innerShadow != off.innerShadow { fx.append(("IrSh", shadow(s.innerShadow, "IrSh"))) }
        if s.outerGlow != off.outerGlow { fx.append(("OrGl", glow(s.outerGlow, "OrGl"))) }
        if s.innerGlow != off.innerGlow { fx.append(("IrGl", glow(s.innerGlow, "IrGl"))) }
        if s.bevel != off.bevel {
            let b = s.bevel
            let light: [(String, Value)] = [("hglM", normal), ("hglC", col(b.highlight)), ("hglO", pc(b.opacity)), ("sdwM", normal), ("sdwC", col(b.shadow)), ("sdwO", pc(b.opacity))]
            let form: [(String, Value)] = [("bvlT", .choice("bvlT", "SfBL")), ("bvlS", .choice("BESl", "InrB")), ("uglg", .bool(false)), ("lagl", .unit("#Ang", b.angle)), ("Lald", .unit("#Ang", 30)), ("srgR", .unit("#Prc", b.depth)),
                                           ("blur", px(b.size)), ("bvlD", .choice("BESs", "In  ")), ("TrnS", contour), ("antialiasGloss", .bool(false)), ("Sftn", zero), ("useShape", .bool(false)), ("useTexture", .bool(false))]
            fx.append(("ebbl", .obj("ebbl", base(b.enabled) + light + form)))
        }
        if s.colorOverlay != off.colorOverlay { fx.append(("SoFi", .obj("SoFi", base(s.colorOverlay.enabled) + [("Md  ", normal), ("Opct", pc(s.colorOverlay.opacity)), ("Clr ", col(s.colorOverlay.color))]))) }
        if s.gradientOverlay != off.gradientOverlay {
            let g = s.gradientOverlay, type = [GradientStyle.linear: "Lnr ", .radial: "Rdl ", .angle: "Angl", .reflected: "Rflc", .diamond: "Dmnd"][g.style]!
            let stops = g.stops.sorted { $0.pos < $1.pos }
            func at(_ p: Double) -> [(String, Value)] { [("Lctn", .int(Int((p * 4096).rounded()))), ("Mdpn", .int(50))] }
            let grad = Value.obj("Grdn", [("Nm  ", .text("Custom")), ("GrdF", .choice("GrdF", "CstS")), ("Intr", .num(4096)),
                                          ("Clrs", .list(stops.map { .obj("Clrt", [("Clr ", col($0.color)), ("Type", .choice("Clry", "UsrS"))] + at($0.pos)) })),
                                          ("Trns", .list(stops.map { .obj("TrnS", [("Opct", pc($0.opacity))] + at($0.pos)) }))])
            fx.append(("GrFl", .obj("GrFl", base(g.enabled) + [("Md  ", normal), ("Opct", pc(g.opacity)), ("Grad", grad), ("Angl", .unit("#Ang", g.angle)), ("Type", .choice("GrdT", type)), ("Rvrs", .bool(g.reverse)),
                                                               ("Dthr", .bool(false)), ("Algn", .bool(true)), ("Scl ", .unit("#Prc", g.scale)), ("Ofst", .obj("Pnt ", [("Hrzn", pc(0)), ("Vrtc", pc(0))]))])))
        }
        if s.satin != off.satin {
            let t = s.satin
            fx.append(("ChFX", .obj("ChFX", base(t.enabled) + [("Md  ", normal), ("Clr ", col(t.color)), ("AntA", .bool(false)), ("Invr", .bool(t.invert)), ("Opct", pc(t.opacity)), ("lagl", .unit("#Ang", t.angle)),
                                                               ("Dstn", px(t.distance)), ("blur", px(t.size)), ("MpgS", contour)])))
        }
        if s.stroke != off.stroke {
            let k = s.stroke, pos = [LayerStyles.Stroke.Position.outside: "OutF", .inside: "InsF", .center: "CtrF"][k.position]!
            fx.append(("FrFX", .obj("FrFX", base(k.enabled) + [("Styl", .choice("FStl", pos)), ("PntT", .choice("FrFl", "SClr")), ("Md  ", normal), ("Opct", pc(k.opacity)), ("Sz  ", px(k.size)), ("Clr ", col(k.color)), ("overprint", .bool(false))])))
        }
        if fx.count > 2 { w.block("lfx2") { w in w.u32(0); w.u32(16); write(&w, "null", fx) } }
    }

    /// One straight-alpha channel: 0...2 for colour, -1 for alpha.
    private static func plane(_ b: Bitmap, _ c: Int) -> [UInt8] {
        [UInt8](unsafeUninitializedCapacity: b.w * b.h) { out, n in
            for i in 0..<(b.w * b.h) {
                let p = b.px + i * 4
                out[i] = c < 0 ? p[3] : p[3] == 255 ? p[c] : p[3] == 0 ? 0 : UInt8(unmul(p[c], Int(p[3])))
            }
            n = b.w * b.h
        }
    }
    private static func pack(w: Int, h: Int, _ p: [UInt8]) -> Data {
        let r = packRows(w: w, h: h, p)
        var o = Writer()
        o.u16(1); r.counts.forEach { o.u16($0) }; o.d.append(r.data)
        return o.d
    }
    private static func packRows(w: Int, h: Int, _ p: [UInt8]) -> (counts: [Int], data: Data) {
        var counts: [Int] = [], out: [UInt8] = []
        out.reserveCapacity(p.count / 2)
        p.withUnsafeBufferPointer { p in
            for y in 0..<h {
                let start = out.count, end = (y + 1) * w
                var i = y * w
                while i < end {
                    var run = 1
                    while i + run < end, run < 128, p[i + run] == p[i] { run += 1 }
                    if run > 2 { out.append(UInt8(257 - run)); out.append(p[i]); i += run; continue }
                    var j = i
                    // literal bytes up to the next run of three
                    while j < end, j - i < 128, !(j + 2 < end && p[j] == p[j + 1] && p[j] == p[j + 2]) { j += 1 }
                    out.append(UInt8(j - i - 1)); out.append(contentsOf: p[i..<j]); i = j
                }
                counts.append(out.count - start)
            }
        }
        return (counts, Data(out))
    }
}
