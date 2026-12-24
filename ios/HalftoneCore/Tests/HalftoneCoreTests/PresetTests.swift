import XCTest
@testable import HalftoneCore

final class PresetTests: XCTestCase {
    private let all = PresetGroup.builtIn.flatMap(\.presets)
    /// A photo with many tones, and a half-transparent layer on it.
    private func sample() -> Doc {
        let d = Doc(120, 90, name: "Test"), a = Bitmap(120, 90)
        for y in 0..<90 { for x in 0..<120 { let p = a.at(x, y); p[0] = UInt8(x * 2); p[1] = UInt8(y * 2); p[2] = UInt8(x * y % 256); p[3] = 255 } }
        let b = Bitmap(30, 20)
        b.fill(RGB(200, 40, 60), alpha: 0.8)
        d.layers = [Layer(.raster, name: "Background", bitmap: a), Layer(.raster, name: "Dot", bitmap: b, x: 40, y: 30)]
        d.activeId = d.layers[1].id
        return d
    }
    private func same(_ a: Bitmap, _ b: Bitmap) -> Bool { a.w == b.w && a.h == b.h && memcmp(a.px, b.px, a.byteCount) == 0 }

    func testBuiltInPresets() throws {
        XCTAssertEqual(PresetGroup.builtIn.count, 6)
        XCTAssertGreaterThanOrEqual(all.count, 30)
        XCTAssertEqual(Set(all.map(\.id)).count, all.count); XCTAssertEqual(Set(all.map(\.name)).count, all.count)
        let photo = sample().composite()
        for p in all {
            for a in p.steps.map(\.adjust) { for d in a.type.params { XCTAssertTrue((d.min...d.max).contains(a[d.key]), "\(p.name) \(d.label)") } }
            XCTAssertTrue(same(p.applied(to: photo, amount: 0), photo), "\(p.name) at 0% changes nothing")
            XCTAssertFalse(same(p.applied(to: photo), photo), p.name)
            // brighter stays brighter at full strength
            for a in p.steps.map({ $0.scaled(2).adjust }) { for c in a.curves.values { let t = curveLut(c); XCTAssertEqual(t, t.sorted(), p.name) } }
        }
        XCTAssertEqual(try PresetGroup.decode(PresetGroup.encode(PresetGroup.builtIn)), PresetGroup.builtIn)
    }

    func testUsingPresets() throws {
        let d = sample(), plain = d.composite(), before = d.capture(), active = d.activeId
        let a = all[0], b = all.last!
        d.use(a)
        XCTAssertTrue(same(d.composite(), a.applied(to: plain)), "layers and thumbnails agree")
        XCTAssertTrue(same(d.compositeWithoutPreset(), plain))
        let kept = d.presetLayers.map(\.id)
        d.use(a, amount: 0.5)
        XCTAssertEqual(d.presetLayers.map(\.id), kept); XCTAssertEqual(d.presetMark, PresetMark(id: a.id, amount: 0.5))
        d.use(b)
        XCTAssertEqual(d.layers.count, 2 + b.steps.count, "a preset replaces the last one"); XCTAssertEqual(d.activeId, active)
        d.commit("Preset", since: before)
        // it can be changed after the project is opened again
        let e = try Project.decode(Project.encode(Project.snapshot(d), codec: RawCodec()), codec: RawCodec())
        XCTAssertEqual(e.presetMark, PresetMark(id: b.id, amount: 1)); XCTAssertTrue(same(e.composite(), d.composite()))
        e.use(nil)
        XCTAssertTrue(same(e.composite(), plain)); XCTAssertNil(e.presetMark)
        d.history.undo()
        XCTAssertTrue(same(d.composite(), plain)); XCTAssertNil(d.presetMark)
        d.history.redo()
        XCTAssertEqual(d.presetMark?.id, b.id)
    }

    func testSelectionLimitsPresets() {
        let d = sample(), plain = d.composite()
        let left = Mask(120, 90)
        left.paste(Mask(60, 90, fill: 255), 0, 0)
        d.select(left, "Select")
        d.use(all[0]); d.select(nil, "Deselect"); d.use(all.last!) // the next preset keeps to the same area
        let out = d.composite(), outside = IntRect(x: 60, y: 0, w: 60, h: 90)
        XCTAssertTrue(same(out.crop(outside), plain.crop(outside))); XCTAssertFalse(same(out, plain))
    }

    func testSavingSettings() {
        let d = sample()
        let l = Layer(.adjustment, name: "Exposure"); l.adjust = Adjustment(.exposure, ["exposure": 0.7]); l.opacity = 0.6
        let clipped = Layer(.adjustment, name: "Clipped"); clipped.adjust = Adjustment(.invert); clipped.clip = true
        d.layers.insert(l, at: 1); d.layers.append(clipped)
        XCTAssertEqual(d.presetSources.map(\.id), [l.id])
        let look = d.composite(), p = d.makePreset("Mine", from: d.presetSources)
        XCTAssertEqual(d.presetMark, PresetMark(id: p.id, amount: 1))
        d.use(p)
        XCTAssertTrue(same(d.composite(), look), "choosing it again doesn't add it twice")
        d.use(p, amount: 0)
        XCTAssertFalse(same(d.composite(), look))
    }
}
