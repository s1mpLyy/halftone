import HalftoneCore
import SwiftUI

struct ProjectFile: Identifiable, Hashable {
    let url: URL
    let date: Date
    var id: URL { url }
    var name: String { url.deletingPathExtension().lastPathComponent }
}

/// The projects in the app's Documents folder, which also shows up in the Files app.
@MainActor @Observable final class Library {
    private(set) var projects: [ProjectFile] = []
    private let fm = FileManager.default
    private var folder: URL { fm.urls(for: .documentDirectory, in: .userDomainMask)[0] }
    private var thumbs: URL { fm.urls(for: .cachesDirectory, in: .userDomainMask)[0].appending(path: "Thumbnails") }

    init() {
        if ProcessInfo.processInfo.arguments.contains("-empty-library") { for u in files { try? fm.removeItem(at: u) } }
        try? fm.createDirectory(at: thumbs, withIntermediateDirectories: true)
        reload()
    }

    private var files: [URL] {
        ((try? fm.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []).filter { $0.pathExtension == "halftone" }
    }
    func reload() {
        projects = files.map { ProjectFile(url: $0, date: (try? $0.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? .distantPast) }.sorted { $0.date > $1.date }
    }

    /// A file name in the library that isn't taken yet.
    func freeURL(_ name: String) -> URL {
        let clean = String(name.components(separatedBy: CharacterSet(charactersIn: "/:\\").union(.controlCharacters)).joined(separator: "-").prefix(80)).trimmingCharacters(in: .whitespaces)
        let base = clean.isEmpty || clean.hasPrefix(".") ? "Untitled" : clean
        var u = folder.appending(path: base + ".halftone"), n = 2
        while fm.fileExists(atPath: u.path) { u = folder.appending(path: "\(base) \(n).halftone"); n += 1 }
        return u
    }

    func thumbURL(_ project: URL) -> URL { thumbs.appending(path: project.deletingPathExtension().lastPathComponent + ".png") }

    func rename(_ p: ProjectFile, to name: String) throws {
        if name == p.name || name.trimmingCharacters(in: .whitespaces).isEmpty { return }
        let to = freeURL(name)
        try fm.moveItem(at: p.url, to: to)
        try? fm.moveItem(at: thumbURL(p.url), to: thumbURL(to))
        reload()
    }
    func duplicate(_ p: ProjectFile) throws {
        let to = freeURL(p.name + " copy")
        try fm.copyItem(at: p.url, to: to)
        try? fm.copyItem(at: thumbURL(p.url), to: thumbURL(to))
        reload()
    }
    func delete(_ p: ProjectFile) throws {
        try fm.removeItem(at: p.url)
        try? fm.removeItem(at: thumbURL(p.url))
        reload()
    }
}
