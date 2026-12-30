// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "Toss",
    platforms: [.macOS(.v26)],
    targets: [
        .target(name: "TossCore"),
        .executableTarget(
            name: "Toss",
            dependencies: ["TossCore"],
            swiftSettings: [.defaultIsolation(MainActor.self)]
        ),
        .testTarget(name: "TossCoreTests", dependencies: ["TossCore"]),
    ]
)
