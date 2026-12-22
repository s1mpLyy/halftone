import Foundation

public enum SelectionMode: String, CaseIterable, Sendable { case new, add, subtract, intersect }

public enum Select {
    /// Combines a new area with the current selection. Nil means nothing is selected.
    public static func combine(_ old: Mask?, _ add: Mask, _ mode: SelectionMode) -> Mask? {
        guard let old, mode != .new else { return mode == .subtract ? nil : add }
        let o = Mask(add.w, add.h)
        for i in 0..<(o.w * o.h) {
            let a = old.px[i], b = add.px[i]
            switch mode {
            case .add: o.px[i] = a &+ mul255(b, 255 - a)
            case .subtract: o.px[i] = mul255(a, 255 - b)
            default: o.px[i] = mul255(a, b)
            }
        }
        return o.isEmpty ? nil : o
    }
    public static func invert(_ m: Mask) -> Mask { m.inverted() }
    public static func feather(_ m: Mask, _ r: Double) -> Mask { m.copy().blurred(r) }
    public static func grow(_ m: Mask, _ r: Double) -> Mask { dilated(m, by: r) }
    public static func shrink(_ m: Mask, _ r: Double) -> Mask { dilated(m.inverted(), by: r).inverted() }
    public static func border(_ m: Mask, _ r: Double) -> Mask {
        let g = grow(m, r / 2), s = shrink(m, r / 2)
        for i in 0..<(g.w * g.h) { g.px[i] = mul255(g.px[i], 255 - s.px[i]) }
        return g
    }

    /// Pixels like the one at (sx, sy): connected ones only, or everywhere.
    public static func wand(_ b: Bitmap, x sx: Int, y sy: Int, tolerance: Double, contiguous: Bool, smooth: Bool = true) -> Mask {
        let w = b.w, h = b.h, out = Mask(w, h)
        guard b.bounds.contains(sx, sy) else { return out }
        let c = b.color(sx, sy), t = Int(tolerance)
        func match(_ i: Int) -> Bool {
            let p = b.px + i * 4, a = Int(p[3])
            if abs(a - c.a) > t { return false }
            if a == 0 { return max(c.r, c.g, c.b) <= t || c.a == 0 }
            if a == 255 { return abs(Int(p[0]) - c.r) <= t && abs(Int(p[1]) - c.g) <= t && abs(Int(p[2]) - c.b) <= t }
            return abs(unmul(p[0], a) - c.r) <= t && abs(unmul(p[1], a) - c.g) <= t && abs(unmul(p[2], a) - c.b) <= t
        }
        if !contiguous {
            parallelRows(h) { rows in for i in (rows.lowerBound * w)..<(rows.upperBound * w) where match(i) { out.px[i] = 255 } }
        } else { // scanline flood fill
            var stack = [(sx, sy)]
            while let (x0, y) = stack.popLast() {
                let row = y * w
                var x = x0
                if out.px[row + x] != 0 { continue }
                while x >= 0, out.px[row + x] == 0, match(row + x) { x -= 1 }
                x += 1
                var up = false, down = false
                while x < w, out.px[row + x] == 0, match(row + x) {
                    out.px[row + x] = 255
                    if y > 0 { let m = out.px[row - w + x] == 0 && match(row - w + x); if m, !up { stack.append((x, y - 1)) }; up = m }
                    if y < h - 1 { let m = out.px[row + w + x] == 0 && match(row + w + x); if m, !down { stack.append((x, y + 1)) }; down = m }
                    x += 1
                }
            }
        }
        return smooth ? out.blurred(0.5) : out
    }

    /// Pixels close to a colour, with a soft falloff. `fuzz` is 0...255.
    public static func colorRange(_ b: Bitmap, _ c: RGB, fuzz: Double) -> Mask {
        let out = Mask(b.w, b.h), f = max(1, fuzz)
        parallelRows(b.h) { rows in
            for i in (rows.lowerBound * b.w)..<(rows.upperBound * b.w) {
                let p = b.px + i * 4, a = Int(p[3])
                if a == 0 { continue }
                let dr: Double = Double(unmul(p[0], a) - Int(c.r))
                let dg: Double = Double(unmul(p[1], a) - Int(c.g))
                let db: Double = Double(unmul(p[2], a) - Int(c.b))
                let sum: Double = dr * dr + dg * dg + db * db
                let d: Double = (sum / 3).squareRoot(), k: Double = (f - d) / (f * 0.5)
                out.px[i] = u8(k.clamped(0, 1) * Double(a))
            }
        }
        return out
    }

    /// Edges of the half-selected contour as horizontal and vertical runs, for marching ants.
    public static func outline(_ m: Mask) -> [(Pt, Pt)] {
        guard let b = m.alphaBounds(threshold: 127) else { return [] }
        let w = m.w, h = m.h
        @inline(__always) func on(_ x: Int, _ y: Int) -> Bool { x >= 0 && y >= 0 && x < w && y < h && m.px[y * w + x] >= 128 }
        var out: [(Pt, Pt)] = []
        for y in b.y...b.maxY {
            var run = -1
            for x in b.x...b.maxX {
                let e = x < b.maxX && on(x, y - 1) != on(x, y)
                if e, run < 0 { run = x } else if !e, run >= 0 { out.append((Pt(Double(run), Double(y)), Pt(Double(x), Double(y)))); run = -1 }
            }
        }
        for x in b.x...b.maxX {
            var run = -1
            for y in b.y...b.maxY {
                let e = y < b.maxY && on(x - 1, y) != on(x, y)
                if e, run < 0 { run = y } else if !e, run >= 0 { out.append((Pt(Double(x), Double(run)), Pt(Double(x), Double(y)))); run = -1 }
            }
        }
        return out
    }
}
