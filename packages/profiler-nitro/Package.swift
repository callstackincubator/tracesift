// swift-tools-version: 6.4

import Foundation
import PackageDescription

let name = "TracesiftProfiler"
let generated = "nitrogen/generated"
let publicHeaders = "\(generated)/apple/c++/include"
let sources = [
  "cpp", "ios", "\(generated)/shared/c++", "\(generated)/apple/c++",
  "\(generated)/apple/\(name)Autolinking.cpp",
]

// Bare-host integration, laid out like nitro-mmkv. NitroUI links this package next to its own
// (../nitro-core and ../nitro-hermes are the framework packages it links beside every module).
let package = Package(
  name: name,
  platforms: [.iOS(.v16), .macOS(.v13)],
  products: [.library(name: name, targets: [name])],
  dependencies: [
    .package(path: "../nitro-core"),
    .package(path: "../nitro-hermes"),
  ],
  targets: [
    .target(
      name: name,
      dependencies: [
        .product(name: "NitroModules", package: "nitro-core"),
        // <hermes/hermes.h>: the sampling profiler lives behind IHermesRootAPI.
        .product(name: "Hermes", package: "nitro-hermes"),
      ],
      path: ".",
      exclude: excludes(keeping: sources) + ["\(publicHeaders)/module.modulemap"],
      sources: sources,
      publicHeadersPath: publicHeaders,
      cxxSettings: [
        .define("DEBUG", .when(configuration: .debug)),
        .define("NDEBUG", .when(configuration: .release)),
        .disableWarning("nullability-extension"),
        .headerSearchPath("cpp/include"),
        .headerSearchPath("\(generated)/shared/c++/include"),
        // ios/ is Objective-C++.
        .unsafeFlags(["-x", "objective-c++"]),
      ]
    ),
  ],
  cxxLanguageStandard: .cxx20
)

func excludes(keeping sources: [String]) -> [String] {
  var parents: Set<String> = [""]
  for source in sources {
    var components = source.split(separator: "/").dropLast()
    while !components.isEmpty {
      parents.insert(components.joined(separator: "/"))
      components = components.dropLast()
    }
  }
  let root = URL(fileURLWithPath: Context.packageDirectory)
  return parents.sorted().flatMap { parent in
    let entries =
      (try? FileManager.default.contentsOfDirectory(
        atPath: root.appendingPathComponent(parent).path)) ?? []
    return entries.sorted().compactMap { entry in
      let entryPath = parent.isEmpty ? entry : "\(parent)/\(entry)"
      return entry.hasPrefix(".") || sources.contains(entryPath) || parents.contains(entryPath)
        ? nil : entryPath
    }
  }
}
