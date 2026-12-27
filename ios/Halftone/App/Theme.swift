import HalftoneCore
import SwiftUI

extension Color {
    /// Halftone orange, a little darker in light mode so it stays readable (in the asset catalog).
    static let brand = Color("AccentColor")
    /// For sentences people should read. The system's secondary colour is only 3.4:1 on white, and 4.5:1 is the minimum for small text.
    static let explanation = Color.primary.opacity(0.68)
    init(_ c: RGB) { self.init(.sRGB, red: Double(c.r) / 255, green: Double(c.g) / 255, blue: Double(c.b) / 255) }
}

extension RGB {
    init(_ c: Color) {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        UIColor(c).getRed(&r, green: &g, blue: &b, alpha: &a)
        self.init(u8(Double(r) * 255), u8(Double(g) * 255), u8(Double(b) * 255))
    }
}

extension View {
    /// The system's Liquid Glass, or a material on versions that don't have it.
    @ViewBuilder func glass(in shape: some Shape, interactive: Bool = false) -> some View {
        if #available(iOS 26.0, *) {
            glassEffect(interactive ? .regular.interactive() : .regular, in: shape)
        } else {
            background(.regularMaterial, in: shape)
                .overlay(shape.stroke(.white.opacity(0.12), lineWidth: 0.5))
        }
    }

    @ViewBuilder func glassButton(prominent: Bool = false) -> some View {
        if #available(iOS 26.0, *) {
            if prominent { buttonStyle(.glassProminent) } else { buttonStyle(.glass) }
        } else {
            if prominent { buttonStyle(.borderedProminent) } else { buttonStyle(.bordered) }
        }
    }
}

/// Lets neighbouring glass shapes blend and share one backdrop.
struct GlassGroup<Content: View>: View {
    var spacing: CGFloat = 10
    @ViewBuilder var content: Content
    var body: some View {
        if #available(iOS 26.0, *) { GlassEffectContainer(spacing: spacing) { content } } else { content }
    }
}

/// A gap between two groups of toolbar buttons.
struct ToolbarGap: ToolbarContent {
    var placement: ToolbarItemPlacement
    var body: some ToolbarContent {
        if #available(iOS 26.0, *) { ToolbarSpacer(.fixed, placement: placement) }
    }
}

/// A labelled slider with its value, which can be tapped to type an exact number. The thumb snaps to zero.
struct ValueSlider: View {
    let label: String
    @Binding var value: Double
    var range: ClosedRange<Double>
    var step = 1.0
    var unit = ""
    /// Shows 0...1 as 0...100%.
    var percent = false
    /// Spends more of the track on small values, for sizes.
    var curved = false
    /// Typing a value also offers to go back to this one.
    var reset: Double?
    var onEditing: (Bool) -> Void = { _ in }
    @State private var typing = false
    @State private var typed = ""
    /// Counts the times the thumb snapped to zero, for a tap you can feel.
    @State private var snaps = 0

    private var shown: String {
        let v = percent ? value * 100 : value, s = percent ? step * 100 : step
        return v.formatted(.number.precision(.fractionLength(s >= 1 ? 0 : s >= 0.1 ? 1 : 2)).grouping(.never)) + (percent ? "%" : unit.isEmpty ? "" : unit == "°" || unit == "%" ? unit : " " + unit)
    }
    private var position: Binding<Double> {
        let track = SliderTrack(range, curved: curved)
        return Binding(
            get: { track.place(of: value) },
            set: { t in
                if value == 0, Finger.justLifted { return } // let go at zero, so don't glide away from it
                let v = snapped(track.value(at: t))
                if v == 0, value != 0, range.lowerBound < 0 { snaps += 1 } // at the end of a track there is nothing to feel for
                value = v
            })
    }
    /// Adding 0 turns -0 into 0, which would be shown as "-0".
    private func snapped(_ v: Double) -> Double { ((v / step).rounded() * step).clamped(range.lowerBound, range.upperBound) + 0 }

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            // the row is a full-size touch target without taking more room; the slider wins where they overlap
            Button { typed = shown.filter { "-.,0123456789".contains($0) }; typing = true } label: {
                HStack { Text(label).lineLimit(label.contains(" ") ? 2 : 1).minimumScaleFactor(0.6); Spacer(minLength: 4); Text(shown).monospacedDigit() }
                    .font(.footnote).padding(.vertical, 14).contentShape(.rect)
            }
            .buttonStyle(.plain).padding(.vertical, -14)
            .accessibilityLabel("Type \(label)")
            Slider(value: position, in: 0...1) { Text(label) } onEditingChanged: { onEditing($0) }
                .accessibilityValue(shown)
                .sensoryFeedback(.selection, trigger: snaps)
                .background(Finger.Watcher())
        }
        .alert(label, isPresented: $typing) {
            TextField(label, text: $typed).keyboardType(.numbersAndPunctuation)
            Button("Cancel", role: .cancel) {}
            if let reset { Button("Reset") { onEditing(true); value = reset; onEditing(false) } }
            Button("OK") {
                guard let v = Double(typed.replacingOccurrences(of: ",", with: ".")) else { return }
                onEditing(true); value = snapped(percent ? v / 100 : v); onEditing(false)
            }
        }
    }
}

/// A colour well that works on the engine's colours.
struct ColorField: View {
    let label: String
    @Binding var color: RGB
    var body: some View {
        ColorPicker(label, selection: Binding(get: { Color(color) }, set: { color = RGB($0) }), supportsOpacity: false)
    }
}
struct HexField: View {
    let label: String
    @Binding var hex: String
    var body: some View { ColorField(label: label, color: Binding(get: { RGB(hex: hex) }, set: { hex = $0.hex })) }
}
