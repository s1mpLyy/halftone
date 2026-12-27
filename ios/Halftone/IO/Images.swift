import HalftoneCore
import ImageIO
import PDFKit
import UIKit
import UniformTypeIdentifiers

extension UTType {
    static let halftoneProject = UTType(exportedAs: "dev.hamzawi.halftone.project")
    static let psd = UTType("com.adobe.photoshop-image") ?? .image
}

extension Bitmap {
    /// A CGImage that shares this bitmap's memory. The bitmap must not change afterwards.
    var sharedImage: CGImage? {
        let info = Unmanaged.passRetained(self).toOpaque()
        guard let p = CGDataProvider(dataInfo: info, data: px, size: byteCount, releaseData: { info, _, _ in Unmanaged<Bitmap>.fromOpaque(info!).release() }) else { return nil }
        return CGImage(width: w, height: h, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: w * 4, space: Bitmap.colorSpace,
                       bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue), provider: p, decode: nil, shouldInterpolate: true, intent: .defaultIntent)
    }
}

/// PNG for project files.
struct PNGCodec: ImageCodec {
    func encodePNG(_ b: Bitmap) throws -> Data {
        let d = NSMutableData()
        guard let i = b.sharedImage, let o = CGImageDestinationCreateWithData(d, UTType.png.identifier as CFString, 1, nil) else { throw EditError("The image couldn’t be encoded") }
        CGImageDestinationAddImage(o, i, nil)
        guard CGImageDestinationFinalize(o) else { throw EditError("The image couldn’t be encoded") }
        return d as Data
    }
    func decode(_ d: Data) throws -> Bitmap {
        guard let s = CGImageSourceCreateWithData(d as CFData, nil), let i = CGImageSourceCreateImageAtIndex(s, 0, nil) else { throw EditError("A layer in this project is damaged") }
        return Bitmap(i)
    }
}

enum ImportedFile {
    /// Larger photos are scaled down to this when they are opened, so editing stays quick and within memory.
    static let maxPixels = 24_000_000

    /// Reads any image the system can (HEIC, JPEG, PNG, WebP, TIFF, GIF…) upright and in sRGB.
    static func bitmap(_ data: Data) throws -> (bitmap: Bitmap, note: String?) {
        guard let s = CGImageSourceCreateWithData(data as CFData, nil), CGImageSourceGetCount(s) > 0,
              let p = CGImageSourceCopyPropertiesAtIndex(s, 0, nil) as? [CFString: Any], let w = p[kCGImagePropertyPixelWidth] as? Int, let h = p[kCGImagePropertyPixelHeight] as? Int, w > 0, h > 0
        else { throw EditError("Halftone can’t read this file. It may be damaged or in a format it doesn’t know.") }
        let k = min(1, (Double(maxPixels) / (Double(w) * Double(h))).squareRoot())
        let o: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceShouldCacheImmediately: true,
                                  kCGImageSourceThumbnailMaxPixelSize: Int((Double(max(w, h)) * k).rounded(.down))]
        guard let i = CGImageSourceCreateThumbnailAtIndex(s, 0, o as CFDictionary) else { throw EditError("Halftone can’t read this image. It may be damaged.") }
        return (Bitmap(i), k < 1 ? "The image was scaled from \(w) × \(h) to \(i.width) × \(i.height) so it can be edited smoothly." : nil)
    }

    /// Opens an image, PSD or Halftone project as a document.
    static func document(_ data: Data, name: String) throws -> (doc: Doc, notes: [String]) {
        if PSD.isPSD(data) { let r = try PSD.read(data, name: name); return (r.doc, r.warnings) }
        if data.first == UInt8(ascii: "{") { let d = try Project.decode(data, codec: PNGCodec()); d.name = name; return (d, []) }
        let r = try bitmap(data), d = Doc(r.bitmap.w, r.bitmap.h, name: name), l = Layer(.raster, name: "Background", bitmap: r.bitmap)
        d.layers = [l]; d.activeId = l.id
        return (d, r.note.map { [$0] } ?? [])
    }
}

enum ExportFormat: String, CaseIterable, Identifiable {
    case png = "PNG", jpeg = "JPEG", heic = "HEIC", tiff = "TIFF", gif = "GIF", bmp = "BMP", pdf = "PDF", psd = "PSD", halftone = "Halftone"
    var id: String { rawValue }
    var type: UTType {
        switch self {
        case .png: .png; case .jpeg: .jpeg; case .heic: .heic; case .tiff: .tiff; case .gif: .gif; case .bmp: .bmp; case .pdf: .pdf; case .psd: .psd; case .halftone: .halftoneProject
        }
    }
    var ext: String {
        switch self { case .jpeg: "jpg"; case .halftone: "halftone"; default: rawValue.lowercased() }
    }
    var hasQuality: Bool { self == .jpeg || self == .heic }
    var isLayered: Bool { self == .psd || self == .halftone }
    /// Formats Photos accepts.
    var forPhotos: Bool { [.png, .jpeg, .heic, .tiff, .gif].contains(self) }
    var detail: String {
        switch self {
        case .png: "Lossless, keeps transparency"
        case .jpeg: "Small files that open everywhere"
        case .heic: "Smaller than JPEG at the same quality"
        case .tiff: "Lossless, for print"
        case .gif: "Up to 256 colors"
        case .bmp: "Uncompressed"
        case .pdf: "One page with the image"
        case .psd: "Keeps layers, masks, adjustments and effects"
        case .halftone: "Keeps everything. Also opens in Halftone on the web."
        }
    }
}

enum Exporter {
    /// Encodes a flattened image. Formats without transparency get a white background.
    static func encode(_ image: Bitmap, _ f: ExportFormat, quality: Double, scale: Double) throws -> Data {
        var b = image
        if scale != 1 { b = resized(b, max(1, Int((Double(b.w) * scale).rounded())), max(1, Int((Double(b.h) * scale).rounded()))) }
        if [.jpeg, .bmp, .heic].contains(f) {
            let under = Bitmap(b.w, b.h, fill: .white), top = b
            under.draw { c in
                guard let i = top.sharedImage else { return }
                c.translateBy(x: 0, y: CGFloat(top.h)); c.scaleBy(x: 1, y: -1)
                c.draw(i, in: CGRect(x: 0, y: 0, width: top.w, height: top.h))
            }
            b = under
        }
        guard let image = b.sharedImage else { throw EditError("The image couldn’t be exported") }
        let d = NSMutableData()
        if f == .pdf {
            var box = CGRect(x: 0, y: 0, width: b.w, height: b.h)
            guard let u = CGDataConsumer(data: d), let c = CGContext(consumer: u, mediaBox: &box, nil) else { throw EditError("The PDF couldn’t be created") }
            c.beginPDFPage(nil); c.draw(image, in: box); c.endPDFPage(); c.closePDF()
            return d as Data
        }
        guard let o = CGImageDestinationCreateWithData(d, f.type.identifier as CFString, 1, nil) else { throw EditError("This device can’t write \(f.rawValue) files") }
        CGImageDestinationAddImage(o, image, f.hasQuality ? [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary : nil)
        guard CGImageDestinationFinalize(o) else { throw EditError("The \(f.rawValue) file couldn’t be created") }
        return d as Data
    }
}
