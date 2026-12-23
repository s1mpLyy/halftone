/// Turns places on a slider (0...1) into values and back. A short stretch around zero all means exactly zero, so it is easy to hit.
/// The rest of the track is squeezed to make room for it, so no other value is lost.
/// When zero is an end of the track it is easy to hit already, and the middle of the track stays the middle value.
public struct SliderTrack: Sendable {
    /// How far zero reaches to each side, as a part of the track.
    static let reach = 0.03
    let range: ClosedRange<Double>
    let curved: Bool
    /// Where zero is, if it is between the ends, and how far it reaches to the left and right.
    private let zero: Double?, left: Double, right: Double

    /// `curved` spends more of the track on small values.
    public init(_ range: ClosedRange<Double>, curved: Bool = false) {
        self.range = range; self.curved = curved
        let t = -range.lowerBound / (range.upperBound - range.lowerBound)
        let z = range.lowerBound < 0 && range.upperBound > 0 ? (curved ? t.squareRoot() : t) : nil
        zero = z
        left = min(Self.reach, (z ?? 0) / 2); right = min(Self.reach, (1 - (z ?? 0)) / 2)
    }

    public func value(at place: Double) -> Double {
        var t = place.clamped(0, 1)
        if let z = zero {
            if t >= z - left, t <= z + right { return 0 }
            t = t < z ? t * z / (z - left) : 1 - (1 - t) * (1 - z) / (1 - z - right)
        }
        return range.lowerBound + (curved ? t * t : t) * (range.upperBound - range.lowerBound)
    }

    public func place(of value: Double) -> Double {
        let part = ((value - range.lowerBound) / (range.upperBound - range.lowerBound)).clamped(0, 1)
        let t = curved ? part.squareRoot() : part
        guard let z = zero else { return t }
        if value == 0 { return z }
        return t < z ? t * (z - left) / z : 1 - (1 - t) * (1 - z - right) / (1 - z)
    }
}
