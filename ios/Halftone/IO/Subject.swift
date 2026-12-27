import HalftoneCore
import Vision

/// Finds the subject of a picture with the system's on-device model.
enum Subject {
    /// The subject as a mask the size of `b`, or nil if there is none. With `box`, only things inside it count.
    static func mask(_ b: Bitmap, box: IntRect? = nil) async throws -> Mask? {
        try await Task.detached(priority: .userInitiated) {
            // composite over white, as the model expects an opaque picture
            guard let image = (box.map { b.crop($0) } ?? b).cgImage else { return nil }
            let r = VNGenerateForegroundInstanceMaskRequest(), h = VNImageRequestHandler(cgImage: image)
            do { try h.perform([r]) } catch { throw EditError("Subject selection isn’t available on this device") }
            guard let o = r.results?.first, !o.allInstances.isEmpty else { return nil }
            let p = try o.generateScaledMaskForImage(forInstances: o.allInstances, from: h)
            CVPixelBufferLockBaseAddress(p, .readOnly)
            defer { CVPixelBufferUnlockBaseAddress(p, .readOnly) }
            guard let base = CVPixelBufferGetBaseAddress(p) else { return nil }
            let w = CVPixelBufferGetWidth(p), hh = CVPixelBufferGetHeight(p), row = CVPixelBufferGetBytesPerRow(p)
            let floats = CVPixelBufferGetPixelFormatType(p) == kCVPixelFormatType_OneComponent32Float
            let m = Mask(w, hh)
            for y in 0..<hh {
                let s = base + y * row, d = m.at(0, y)
                for x in 0..<w { d[x] = floats ? u8(Double(s.assumingMemoryBound(to: Float.self)[x]) * 255) : s.assumingMemoryBound(to: UInt8.self)[x] }
            }
            if m.isEmpty { return nil }
            guard let box else { return m }
            let out = Mask(b.w, b.h)
            out.paste(m, box.x, box.y)
            return out
        }.value
    }
}
