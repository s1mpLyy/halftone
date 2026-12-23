// swift-tools-version:5.9
import PackageDescription

// The editing engine behind the iOS app: documents, layers, compositing, tools and file formats.
// Plain Swift, so everything except vector drawing and image codecs also builds and tests on Linux.
let package = Package(
    name: "HalftoneCore",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [.library(name: "HalftoneCore", targets: ["HalftoneCore"])],
    targets: [
        // Pixel loops are far too slow without the optimizer, so Debug builds use it here too.
        .target(name: "HalftoneCore", resources: [.process("Resources")], swiftSettings: [.unsafeFlags(["-O"], .when(configuration: .debug))]),
        .testTarget(name: "HalftoneCoreTests", dependencies: ["HalftoneCore"], resources: [.copy("Fixtures")]),
    ]
)
