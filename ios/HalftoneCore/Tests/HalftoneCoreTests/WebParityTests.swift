import XCTest
@testable import HalftoneCore

/// Images as width, height and raw RGBA, so the tests also run where there is no PNG decoder.
struct RawCodec: ImageCodec {
    func encodePNG(_ b: Bitmap) throws -> Data {
        Data([UInt8(b.w >> 8), UInt8(b.w & 255), UInt8(b.h >> 8), UInt8(b.h & 255)] + straight(b))
    }
    func decode(_ d: Data) throws -> Bitmap {
        let a = [UInt8](d)
        guard a.count > 4 else { throw EditError("bad image") }
        return bitmap(Array(a[4...]), Int(a[0]) << 8 | Int(a[1]), Int(a[2]) << 8 | Int(a[3]))
    }
}
func straight(_ b: Bitmap) -> [UInt8] {
    let c = b.copy()
    unpremultiply(b.px, c.px, b.w * b.h)
    return Array(UnsafeBufferPointer(start: c.px, count: c.byteCount))
}
func bitmap(_ a: [UInt8], _ w: Int, _ h: Int) -> Bitmap {
    let b = Bitmap(w, h)
    a.withUnsafeBufferPointer { b.px.update(from: $0.baseAddress!, count: b.byteCount) }
    premultiply(b.px, w * h)
    return b
}
/// The largest and the average difference between two images, compared premultiplied so invisible colours don't count.
func difference(_ a: Bitmap, _ b: Bitmap) -> (max: Int, mean: Double) {
    guard a.w == b.w, a.h == b.h else { return (999, 999) }
    var m = 0, s = 0
    for i in 0..<a.byteCount { let d = abs(Int(a.px[i]) - Int(b.px[i])); m = max(m, d); s += d }
    return (m, Double(s) / Double(a.byteCount))
}

/// The engine must give the same pictures as the web editor. The reference results come from scripts/ios-fixtures.mjs.
final class WebParityTests: XCTestCase {
    static let web: [String: Any] = try! JSONSerialization.jsonObject(with: fixture("web.json")) as! [String: Any]
    static func fixture(_ n: String) -> Data { try! Data(contentsOf: Bundle.module.url(forResource: "Fixtures/" + n, withExtension: nil)!) }
    var w: Int { Self.web["w"] as! Int }
    var h: Int { Self.web["h"] as! Int }
    func image(_ s: Any?) -> Bitmap { bitmap([UInt8](Data(base64Encoded: s as! String)!), w, h) }
    func check(_ name: String, _ a: Bitmap, _ b: Bitmap, max: Int, mean: Double) {
        let d = difference(a, b)
        if ProcessInfo.processInfo.environment["VERBOSE"] != nil { print("\(name): max \(d.max), mean \(d.mean)") }
        XCTAssertLessThanOrEqual(d.max, max, name)
        XCTAssertLessThanOrEqual(d.mean, mean, name)
    }

    func testFilters() {
        let src = image(Self.web["picture"])
        for f in Self.web["filters"] as! [[String: Any]] {
            let t = FilterType(rawValue: f["type"] as! String)!
            check(t.rawValue, filtered(src, t, (f["params"] as! [String: NSNumber]).mapValues(\.doubleValue)), image(f["out"]), max: t == .unsharp ? 12 : 4, mean: 0.5)
        }
    }

    /// Where the engine differs on purpose, or a rounding step of one becomes a visible jump on a few edge pixels.
    static let looser: [String: (max: Int, mean: Double)] = [
        "adjust threshold": (255, 0.2), "adjust posterize": (64, 0.2), "adjust hueSaturation": (40, 0.2), // half-transparent pixels right at a step
        "clip and group": (64, 0.5), // the web editor fades the soft edge of a layer twice under a clipped adjustment
        // outlines are measured from the edge here, and stamped in circles there, which makes them a little bolder
        "style stroke": (130, 2), "style outerGlow": (40, 1.5), "style innerGlow": (20, 0.5), "style dropShadow": (32, 0.5), "psd": (60, 2),
    ]

    func testDocuments() throws {
        for c in Self.web["cases"] as! [[String: Any]] {
            let name = c["name"] as! String
            let doc = try Project.decode(JSONSerialization.data(withJSONObject: c["project"]!), codec: RawCodec())
            check(name, doc.composite(), image(c["out"]), max: Self.looser[name]?.max ?? 5, mean: Self.looser[name]?.mean ?? 0.5)
        }
    }

    func testPSDFromWeb() throws {
        let r = try PSD.read(Self.fixture("web.psd"), name: "web")
        XCTAssertEqual(r.warnings, [])
        XCTAssertEqual(r.doc.guidesV, [20, 40]); XCTAssertEqual(r.doc.guidesH, [12])
        XCTAssertEqual(r.doc.layers.last?.name, "Grüppe")
        // it must hold the same document as the project file made from the same layers
        let project = (Self.web["cases"] as! [[String: Any]]).last!["project"]!
        let want = try Project.decode(JSONSerialization.data(withJSONObject: project), codec: RawCodec())
        XCTAssertEqual(r.doc.all.count, want.all.count)
        for (a, b) in zip(r.doc.all, want.all) { assertSame(a, b) }
        check("psd", r.doc.composite(), want.composite(), max: 4, mean: 0.5)
    }
}

/// Checks that two layers have the same settings, within what a PSD can store.
func assertSame(_ a: Layer, _ b: Layer, file: StaticString = #filePath, line: UInt = #line) {
    XCTAssertEqual(a.name, b.name, file: file, line: line)
    XCTAssertEqual(a.kind, b.kind, a.name, file: file, line: line)
    XCTAssertEqual(a.blend, b.blend, a.name, file: file, line: line)
    XCTAssertEqual(a.opacity, b.opacity, accuracy: 0.003, a.name, file: file, line: line)
    XCTAssertEqual(a.visible, b.visible, a.name, file: file, line: line)
    XCTAssertEqual(a.clip, b.clip, a.name, file: file, line: line)
    XCTAssertEqual(a.mask != nil, b.mask != nil, a.name, file: file, line: line)
    XCTAssertEqual(a.adjust?.type, b.adjust?.type, a.name, file: file, line: line)
    XCTAssertEqual(a.adjust?.curves, b.adjust?.curves, a.name, file: file, line: line)
    for p in a.adjust?.type.params ?? [] { XCTAssertEqual(a.adjust![p.key], b.adjust![p.key], accuracy: 0.02, "\(a.name) \(p.key)", file: file, line: line) }
    XCTAssertEqual(a.styles, b.styles, a.name, file: file, line: line)
}
