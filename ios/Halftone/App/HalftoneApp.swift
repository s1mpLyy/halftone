import SwiftUI

@main
struct HalftoneApp: App {
    @State private var library = Library()

    var body: some Scene {
        WindowGroup {
            HomeView()
                .environment(library)
                .tint(.brand)
        }
        .commands { EditorCommands() }
    }
}
