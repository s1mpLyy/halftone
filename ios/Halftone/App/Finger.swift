import SwiftUI
import UIKit.UIGestureRecognizerSubclass

/// Knows whether a finger is on the screen. On iOS 26 a slider glides on a little after the finger lifts, and SwiftUI doesn't say when that happens.
/// It only watches: it never recognizes anything, so it can't get in the way of other gestures.
final class Finger: UIGestureRecognizer {
    private static var isDown = false
    private static var lifted = -Double.infinity
    /// Whether a slider that moves now is gliding.
    static var justLifted: Bool { !isDown && CACurrentMediaTime() - lifted < 1 }

    override func canPrevent(_ other: UIGestureRecognizer) -> Bool { false }
    override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }
    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) { Self.isDown = true }
    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) { lift(event) }
    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) { lift(event) }
    private func lift(_ event: UIEvent) {
        if let all = event.allTouches, all.contains(where: { $0.phase != .ended && $0.phase != .cancelled }) { return }
        Self.isDown = false
        Self.lifted = CACurrentMediaTime()
        state = .failed
    }

    /// Put this behind a view to watch the window it is in.
    struct Watcher: UIViewRepresentable {
        final class Probe: UIView {
            override func didMoveToWindow() {
                super.didMoveToWindow()
                guard let window, !(window.gestureRecognizers ?? []).contains(where: { $0 is Finger }) else { return }
                let f = Finger(target: nil, action: nil)
                f.cancelsTouchesInView = false; f.delaysTouchesEnded = false
                window.addGestureRecognizer(f)
            }
        }
        func makeUIView(context: Context) -> Probe { let v = Probe(); v.isUserInteractionEnabled = false; return v }
        func updateUIView(_ v: Probe, context: Context) {}
    }
}
