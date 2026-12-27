import XCTest
@testable import HalftoneCore

/// A repeatable random source.
struct Seeded: RandomNumberGenerator {
    var s: UInt64
    mutating func next() -> UInt64 { s ^= s << 13; s ^= s >> 7; s ^= s << 17; return s }
}

final class EngineTests: XCTestCase {
    /// A picture with tones and a hole, a transparent layer with a dot, and an adjustment.
    func sample(_ w: Int = 120, _ h: Int = 90) -> Doc {
        let d = Doc(w, h, name: "Test"), a = Bitmap(w, h), b = Bitmap(30, 20)
        for y in 0..<h { for x in 0..<w { let p = a.at(x, y); p[0] = UInt8(x * 255 / w); p[1] = UInt8(y * 255 / h); p[2] = UInt8((x * y) % 256); p[3] = 255 } }
        b.fill(RGB(200, 40, 60), alpha: 0.8)
        d.layers = [Layer(.raster, name: "Background", bitmap: a), Layer(.raster, name: "Dot", bitmap: b, x: 40, y: 30)]
        d.activeId = d.layers[1].id
        return d
    }
    func same(_ a: Bitmap, _ b: Bitmap) -> Bool { a.w == b.w && a.h == b.h && memcmp(a.px, b.px, a.byteCount) == 0 }
    func rect(_ d: Doc, _ r: IntRect) -> Mask { let m = Mask(d.w, d.h); m.paste(Mask(r.w, r.h, fill: 255), r.x, r.y); return m }

    /// Sliders stop at zero, and still reach both ends and everything else.
    func testSlidersSnapToZero() {
        for (range, curved) in [(-100.0...100, false), (-200...300, false), (-0.5...0.5, false), (0...100, false), (0...500, true), (1...200, true), (0.1...9.99, false)] {
            let t = SliderTrack(range, curved: curved)
            XCTAssertEqual(t.value(at: 0), range.lowerBound); XCTAssertEqual(t.value(at: 1), range.upperBound)
            var last = -Double.infinity
            for i in 0...1000 { let v = t.value(at: Double(i) / 1000); XCTAssertGreaterThanOrEqual(v, last); last = v }
            for i in 0...1000 {
                let v = range.lowerBound + (range.upperBound - range.lowerBound) * Double(i) / 1000
                XCTAssertEqual(t.value(at: t.place(of: v)), v, accuracy: 1e-9, "\(range)")
            }
            guard range.lowerBound < 0 else { continue }
            let zero = t.place(of: 0)
            for d in [-0.029, -0.01, 0, 0.01, 0.029] { XCTAssertEqual(t.value(at: zero + d), 0, "\(range) \(d)") }
            XCTAssertGreaterThan(t.value(at: zero + 0.04), 0)
        }
        XCTAssertEqual(SliderTrack(-100...100).place(of: 0), 0.5)
        XCTAssertEqual(SliderTrack(0...1).value(at: 0.5), 0.5)
    }

    /// Every command must be undone and redone exactly.
    func testCommandsUndoExactly() throws {
        let sel = IntRect(x: 20, y: 20, w: 50, h: 40)
        let steps: [(String, (Doc) throws -> Void)] = [
            ("resize image", { try $0.resizeImage(60, 45) }), ("resize canvas", { try $0.resizeCanvas(200, 100) }), ("crop", { try $0.crop(IntRect(x: 10, y: 10, w: 50, h: 40)) }),
            ("rotate 90", { try $0.rotate(90) }), ("rotate 12", { try $0.rotate(12) }), ("flip", { try $0.flip(horizontal: true) }), ("straighten", { try $0.straighten(3) }),
            ("crop to selection", { try $0.cropToSelection() }), ("new layer", { $0.newLayer() }), ("group", { $0.groupActive() }), ("adjustment", { $0.newAdjustmentLayer(.levels) }),
            ("duplicate", { $0.duplicateActive() }), ("delete", { $0.deleteActive() }), ("via copy", { try $0.layerViaCopy(cut: false) }), ("via cut", { try $0.layerViaCopy(cut: true) }),
            ("arrange", { $0.arrange(.back) }), ("mask", { $0.addMask() }), ("merge down", { try $0.mergeDown() }), ("merge visible", { $0.mergeVisible() }), ("flatten", { $0.flatten() }),
            ("fill", { $0.fill(RGB(1, 2, 3), opacity: 0.5) }), ("clear", { $0.clearPixels() }), ("bucket", { $0.bucket(x: 50, y: 40, RGB(0, 255, 0), tolerance: 32, contiguous: true, allLayers: false, opacity: 1) }),
            ("stroke", { try $0.strokeSelection(.black, width: 3, position: .center) }), ("filter", { $0.applyToPixels("Blur", filtered($0.active!.bitmap!, .gaussianBlur, ["radius": 2])) }),
            ("invert selection", { $0.select(Select.invert($0.selection!), "Inverse") }), ("shift", { d in d.transact("Move") { d.shift(d.active!, 5, 7) } }),
            ("transform", { d in let t = try TransformSession(d); t.box.angle = 30; t.box.w *= 1.4; t.commit() }),
            ("perspective", { d in let t = try TransformSession(d); t.setMode(.perspective); t.quad[0].x -= 10; t.commit() }),
            ("warp", { d in let t = try TransformSession(d); t.setMode(.warp); t.warp[5].y += 8; t.commit() }),
        ]
        for (name, run) in steps {
            let d = sample()
            d.select(rect(d, sel), "Select")
            let before = d.composite(), size = (d.w, d.h)
            try run(d)
            let after = d.composite()
            XCTAssertTrue(d.history.canUndo, name)
            while d.history.canUndo, d.history.undoLabel != "Select" { d.history.undo() }
            XCTAssertEqual(d.w, size.0, name); XCTAssertEqual(d.h, size.1, name)
            XCTAssertTrue(same(d.composite(), before), "\(name): undo")
            while d.history.canRedo { d.history.redo() }
            XCTAssertTrue(same(d.composite(), after), "\(name): redo")
        }
    }

    /// Parts of the picture drawn one at a time must equal the picture drawn at once.
    func testRegionsMatchFullRender() {
        let d = sample(600, 500)
        d.newAdjustmentLayer(.hueSaturation)
        d.transact("Styles") { d.layers[1].styles = { var s = LayerStyles(); s.dropShadow.enabled = true; s.stroke.enabled = true; return s }(); d.layers[2].adjust!.values["hue"] = 70 }
        let full = d.composite(), out = Bitmap(d.w, d.h, fill: RGB(9, 99, 199))
        for y in stride(from: 0, to: d.h, by: 97) { for x in stride(from: 0, to: d.w, by: 97) { d.render(into: out, region: IntRect(x: x, y: y, w: 97, h: 97)) } }
        XCTAssertTrue(same(full, out))
    }

    func testBrushes() {
        func stroke(_ s: BufferStroke) { for i in 0...10 { _ = s.add(StrokePoint(30 + Double(i) * 5, 40)) } }
        var set = BrushSettings(size: 12, hardness: 1)
        set.pressure = false
        let d = sample()
        let before = d.composite()
        var s = BufferStroke(doc: d, layer: d.active!, target: .pixels, settings: set, paint: .color(RGB(0, 0, 255)), op: .paint)
        stroke(s)
        let live = d.composite(.init(live: s.live))
        s.commit(d, "Brush")
        XCTAssertLessThanOrEqual(difference(live, d.composite()).max, 1, "the stroke must not change when it is finished")
        XCTAssertEqual(d.composite().color(50, 40).b, 255)
        d.history.undo()
        XCTAssertTrue(same(d.composite(), before))

        s = BufferStroke(doc: d, layer: d.active!, target: .pixels, settings: set, paint: .color(.black), op: .erase)
        stroke(s); s.commit(d, "Eraser")
        XCTAssertEqual(d.active!.bitmap!.color(50 - d.active!.x, 40 - d.active!.y).a, 0)
        d.history.undo()
        XCTAssertTrue(same(d.composite(), before))

        d.select(rect(d, IntRect(x: 0, y: 0, w: 50, h: 90)), "Select")
        s = BufferStroke(doc: d, layer: d.active!, target: .pixels, settings: set, paint: .color(RGB(0, 0, 255)), op: .paint)
        stroke(s); s.commit(d, "Brush")
        XCTAssertEqual(d.composite().color(40, 40).b, 255)
        XCTAssertTrue(d.composite().color(60, 40) == before.color(60, 40), "paint stays inside the selection")
    }

    func testDirectBrushes() {
        for e in [DirectStroke.Effect.dodge(.midtones), .burn(.midtones), .blur, .sharpen, .smudge] {
            let d = sample()
            d.activeId = d.layers[0].id
            let before = d.composite()
            guard let s = DirectStroke(doc: d, layer: d.active!, effect: e, settings: BrushSettings(size: 20), strength: 0.6) else { return XCTFail() }
            for i in 0..<10 { _ = s.add(StrokePoint(20 + Double(i) * 6, 60)) }
            s.commit("Tool")
            XCTAssertFalse(same(d.composite(), before), "\(e)")
            d.history.undo()
            XCTAssertTrue(same(d.composite(), before), "\(e)")
        }
    }

    /// The spot healing brush removes a dark blemish from a smooth area.
    func testSpotHeal() {
        let d = Doc(100, 100), b = Bitmap(100, 100, fill: RGB(180, 150, 120))
        b.paste(Bitmap(8, 8, fill: .black), 46, 46)
        d.layers = [Layer(.raster, name: "Photo", bitmap: b)]; d.activeId = d.layers[0].id
        let s = BufferStroke(doc: d, layer: d.active!, target: .pixels, settings: BrushSettings(size: 18, hardness: 1), paint: .color(.black), op: .paint)
        _ = s.add(StrokePoint(50, 50)); _ = s.add(StrokePoint(51, 50))
        s.commitHeal(d, "Spot Healing", spot: true)
        let c = d.composite().color(50, 50)
        XCTAssertLessThan(abs(c.r - 180) + abs(c.g - 150) + abs(c.b - 120), 12)
    }

    func testSelections() {
        let d = sample(), m = rect(d, IntRect(x: 20, y: 20, w: 20, h: 20))
        XCTAssertEqual(Select.grow(m, 4).alphaBounds(threshold: 127), IntRect(x: 16, y: 16, w: 28, h: 28))
        XCTAssertEqual(Select.shrink(m, 4).alphaBounds(threshold: 127), IntRect(x: 24, y: 24, w: 12, h: 12))
        XCTAssertEqual(Select.combine(m, rect(d, IntRect(x: 30, y: 30, w: 20, h: 20)), .intersect)?.alphaBounds(), IntRect(x: 30, y: 30, w: 10, h: 10))
        XCTAssertNil(Select.combine(m, rect(d, IntRect(x: 0, y: 0, w: 90, h: 90)), .subtract))
        XCTAssertEqual(Select.outline(m).count, 4)
        let b = Bitmap(40, 40, fill: .white); b.paste(Bitmap(10, 10, fill: .black), 5, 5); b.paste(Bitmap(10, 10, fill: .black), 25, 25)
        XCTAssertEqual(Select.wand(b, x: 8, y: 8, tolerance: 10, contiguous: true, smooth: false).alphaBounds(), IntRect(x: 5, y: 5, w: 10, h: 10))
        XCTAssertEqual(Select.wand(b, x: 8, y: 8, tolerance: 10, contiguous: false, smooth: false).alphaBounds(), IntRect(x: 5, y: 5, w: 30, h: 30))
    }

    func testLiquify() {
        let b = sample().layers[0].bitmap!, f = LiquifyField(imageW: b.w, imageH: b.h)
        XCTAssertTrue(same(f.apply(to: b), b))
        f.stamp(.push, x: 60, y: 45, dx: 10, dy: 0, size: 40, strength: 1)
        XCTAssertFalse(f.isIdentity); XCTAssertFalse(same(f.apply(to: b), b))
    }

    func testHistoryLimits() {
        let d = sample()
        for _ in 0..<100 { d.newLayer() }
        XCTAssertEqual(d.history.labels.count, History.maxSteps)
    }

    /// Random edits: undoing everything gives back the start, redoing gives back the end.
    func testRandomEdits() throws {
        for seed in 1...12 {
            var r = Seeded(s: UInt64(seed) &* 0x9E37_79B9_7F4A_7C15)
            let d = sample(), start = d.composite()
            for _ in 0..<40 {
                if let l = d.all.randomElement(using: &r) { d.activeId = l.id; d.editMask = l.mask != nil && Bool.random(using: &r) }
                let box = IntRect(x: .random(in: 0..<d.w, using: &r), y: .random(in: 0..<d.h, using: &r), w: .random(in: 1...60, using: &r), h: .random(in: 1...60, using: &r))
                switch Int.random(in: 0..<18, using: &r) {
                case 0: d.select(rect(d, box), "Select")
                case 1: d.select(nil, "Deselect")
                case 2: d.fill(RGB(.random(in: 0...255, using: &r), 90, 40), opacity: 0.7)
                case 3: d.addMask(hideAll: Bool.random(using: &r))
                case 4: d.newLayer()
                case 5: d.groupActive()
                case 6: d.newAdjustmentLayer(AdjustType.allCases.randomElement(using: &r)!)
                case 7: d.duplicateActive()
                case 8: d.arrange(.back)
                case 9: try? d.mergeDown()
                case 10: try? d.rotate(90)
                case 11: d.clearPixels()
                case 12 where d.paintProblem() == nil:
                    let s = BufferStroke(doc: d, layer: d.active!, target: d.target, settings: BrushSettings(size: 14), paint: .color(.white), op: Bool.random(using: &r) ? .paint : .erase)
                    for i in 0..<8 { _ = s.add(StrokePoint(Double(box.x + i * 6), Double(box.y + i * 3))) }
                    s.commit(d, "Brush")
                case 13: if let l = d.active { d.set("Blend", l, \.blend, BlendMode.allCases.randomElement(using: &r)!); d.set("Clip", l, \.clip, Bool.random(using: &r)) }
                case 14: if let l = d.active, l.kind != .adjustment { var s = LayerStyles(); s.dropShadow.enabled = true; s.bevel.enabled = true; d.set("Styles", l, \.styles, s) }
                case 15: d.ungroup()
                case 16: try? d.layerViaCopy(cut: true)
                default: if d.layers.count > 2 { d.deleteActive() }
                }
            }
            let end = d.composite(), n = d.history.index
            d.history.jump(to: 0)
            if n < History.maxSteps { XCTAssertTrue(same(d.composite(), start), "seed \(seed): undo") }
            d.history.jump(to: n)
            XCTAssertTrue(same(d.composite(), end), "seed \(seed): redo")
            // both file formats keep what they are given
            let p = try Project.decode(Project.encode(Project.snapshot(d), codec: RawCodec()), codec: RawCodec())
            XCTAssertLessThanOrEqual(difference(p.composite(), end).max, 1, "seed \(seed): project")
        }
    }

    func testPSDRoundTrip() throws {
        let d = sample()
        d.guidesV = [33.5]
        d.addMask(); d.active!.mask!.paste(Mask(10, 10), 45, 35)
        d.groupActive()
        for t in AdjustType.allCases where t != .blackWhite { let l = Layer(.adjustment, name: t.label); l.adjust = Adjustment(t); d.layers.append(l) }
        for l in d.layers { switch l.adjust?.type { case .curves: l.adjust!.curves["r"] = [CurvePoint(0, 10), CurvePoint(120, 90), CurvePoint(255, 250)]; case .hueSaturation: l.adjust!.values["hue"] = -40; default: break } }
        var s = LayerStyles()
        s.dropShadow.enabled = true; s.innerShadow.enabled = true; s.stroke.enabled = true; s.stroke.position = .center; s.outerGlow.enabled = true; s.innerGlow.enabled = true
        s.bevel.enabled = true; s.colorOverlay.enabled = true; s.satin.enabled = true; s.gradientOverlay.enabled = true; s.gradientOverlay.style = .diamond
        s.gradientOverlay.stops = [GradientStop(0, "#ff0000"), GradientStop(0.25, "#00ff00", 0.5), GradientStop(1, "#0000ff")]
        d.find(d.layers[1].children[0].id)!.styles = s
        d.layers[1].blend = .luminosity; d.layers[1].name = "Ünïcode ☀️"; d.layers[2].visible = false; d.layers[3].opacity = 0.4
        let f = PSD.write(d)
        XCTAssertEqual(f.warnings, [])
        let r = try PSD.read(f.data, name: "x")
        XCTAssertEqual(r.warnings, [])
        XCTAssertEqual(r.doc.guidesV, [33.5])
        XCTAssertEqual(r.doc.all.count, d.all.count)
        for (a, b) in zip(r.doc.all, d.all) { assertSame(a, b) }
        XCTAssertLessThanOrEqual(difference(r.doc.composite(), d.composite()).mean, 0.5)
        if let out = ProcessInfo.processInfo.environment["PSD_OUT"] { try f.data.write(to: URL(fileURLWithPath: out)) }
        // damaged files must give an error, not crash
        var g = Seeded(s: 7)
        for _ in 0..<300 {
            var bad = f.data
            for _ in 0..<4 { bad[Int.random(in: 4..<bad.count, using: &g)] = .random(in: 0...255, using: &g) }
            _ = try? PSD.read(bad, name: "bad")
            _ = try? PSD.read(f.data.prefix(.random(in: 0..<f.data.count, using: &g)), name: "short")
        }
    }

    func testBadProjects() {
        for s in ["", "{}", "[]", #"{"format":"halftone","w":-1,"h":5,"layers":[]}"#, #"{"format":"halftone","w":1e12,"h":5,"layers":[]}"#] {
            XCTAssertThrowsError(try Project.decode(Data(s.utf8), codec: RawCodec()), s)
        }
        XCTAssertThrowsError(try Doc(10, 10).resizeImage(100_000, 10))
    }
}
