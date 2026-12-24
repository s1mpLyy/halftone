import XCTest

/// A misspelled SF Symbol name shows as an empty button and nothing else complains, so check every name in the source.
final class SymbolTests: XCTestCase {
    func testEverySymbolExists() throws {
        let app = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("Halftone")
        let files = try XCTUnwrap(FileManager.default.enumerator(at: app, includingPropertiesForKeys: nil)).compactMap { $0 as? URL }.filter { $0.pathExtension == "swift" }
        XCTAssertFalse(files.isEmpty)
        let dotted = try NSRegularExpression(pattern: #""([a-z0-9]+(?:\.[a-z0-9]+)+)""#)
        let named = try NSRegularExpression(pattern: #"system(?:Image|Name): "([a-z0-9.]+)""#)
        let tools = try NSRegularExpression(pattern: #": "([a-z]+)""#)
        var names = Set<String>()
        for f in files {
            let s = try String(contentsOf: f, encoding: .utf8), all = NSRange(s.startIndex..., in: s)
            for r in [dotted, named] + (f.lastPathComponent == "ToolID.swift" ? [tools] : []) { for m in r.matches(in: s, range: all) { names.insert(String(s[Range(m.range(at: 1), in: s)!])) } }
        }
        let missing = names.filter { n in !["dev.", "export.", "1.000", "icon.png", "presets.json"].contains { n.hasPrefix($0) } && UIImage(systemName: n) == nil }
        XCTAssertEqual(missing.sorted(), [])
    }
}
