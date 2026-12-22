import SwiftUI

@main
struct HalftoneApp: App {
    @State private var library = Library()

    init() { AppTips.start() }

    var body: some Scene {
        WindowGroup {
            HomeView()
                .environment(library)
                .tint(.brand)
        }
        .commands { EditorCommands() }
    }
}
