import Foundation
import WebKit

enum ConsoleNetworkRoute: Sendable {
    case configured
    case system

    var label: String { self == .system ? "系统网络" : "直连" }
    var other: Self { self == .system ? .configured : .system }

    func directAddress(for destination: ConsoleDestination, defaults: UserDefaults = .standard) -> String? {
        guard self == .configured, let settings = ConsoleDirectSettings.load(for: destination, defaults: defaults),
              settings.mode != .system else { return nil }
        return settings.ipv4
    }
}

struct ConsoleDirectSettings {
    enum Mode { case automatic, direct, system }

    private static let key = "consoleDirectRoute"
    let ipv4: String
    let mode: Mode

    static func load(for destination: ConsoleDestination, defaults: UserDefaults = .standard) -> Self? {
        guard #available(macOS 14, *), destination.origin.port == nil, let host = destination.origin.host,
              let rule = defaults.dictionary(forKey: key),
              rule["host"] as? String == host, let address = rule["ipv4"] as? String,
              ExactRelay.isUsableOriginIPv4(address) else { return nil }
        // Preserve older users' explicit route until they opt in to comparing both paths.
        let enabled = rule["enabled"] as? Bool ?? true
        let automatic = rule["automatic"] as? Bool ?? false
        return Self(ipv4: address, mode: enabled ? (automatic ? .automatic : .direct) : .system)
    }

    static func save(_ address: String, for destination: ConsoleDestination,
                     mode: Mode = .automatic, defaults: UserDefaults = .standard) {
        guard destination.origin.port == nil, let host = destination.origin.host else { return }
        if address.isEmpty {
            if load(for: destination, defaults: defaults) != nil { defaults.removeObject(forKey: key) }
        } else if #available(macOS 14, *), ExactRelay.isUsableOriginIPv4(address) {
            defaults.set(["host": host, "ipv4": address, "enabled": mode != .system,
                          "automatic": mode == .automatic], forKey: key)
        }
    }
}

struct ConsoleTransport: Sendable {
    let route: ConsoleNetworkRoute
    var configureSession: @Sendable (URLSessionConfiguration) -> Void = { _ in }
    var configureWebStore: @MainActor @Sendable (WKWebsiteDataStore) -> Void = { _ in }
    var verification: ConsoleProbe.Verification?
    var elapsedMS: Int?

    static func prepare(for destination: ConsoleDestination, route: ConsoleNetworkRoute) async throws -> ConsoleTransport {
        guard #available(macOS 14, *), let host = destination.origin.host,
              let address = route.directAddress(for: destination) else { return ConsoleTransport(route: .system) }
        let relay = try await ExactRelay.start(host: host, originIPv4: address)
        return ConsoleTransport(
            route: route,
            configureSession: { $0.proxyConfigurations = [relay.proxyConfiguration] },
            configureWebStore: { $0.proxyConfigurations = [relay.proxyConfiguration] }
        )
    }

    static func connect(to destination: ConsoleDestination, override: ConsoleNetworkRoute?) async throws -> Self {
        let mode = ConsoleDirectSettings.load(for: destination)?.mode ?? .system
        if let override { return try await prepare(for: destination, route: override) }
        guard mode == .automatic else {
            return try await prepare(for: destination, route: mode == .direct ? .configured : .system)
        }
        return try await fastest { route in
            var transport = try await prepare(for: destination, route: route)
            try Task.checkCancellation()
            transport.verification = try await ConsoleProbe.verify(destination, transport: transport)
            return transport
        }
    }

    // Only an anonymous GET races. A successful transport owns its relay and
    // the verified account mode; WebKit makes exactly one login navigation.
    static func fastest(timeout: Duration = .seconds(8),
                        check: @escaping @Sendable (ConsoleNetworkRoute) async throws -> Self) async throws -> Self {
        let start = ContinuousClock.now
        return try await withThrowingTaskGroup(of: Result<Self, Error>.self) { group in
            defer { group.cancelAll() }
            for route in [ConsoleNetworkRoute.system, .configured] {
                group.addTask {
                    do {
                        try Task.checkCancellation()
                        let result = try await check(route)
                        return .success(result)
                    } catch { return .failure(error) }
                }
            }
            group.addTask {
                try await Task.sleep(for: timeout)
                throw URLError(.timedOut)
            }
            var reason: Error = URLError(.cannotConnectToHost)
            for _ in 0..<2 {
                guard let result = try await group.next() else { break }
                try Task.checkCancellation()
                switch result {
                case .success(var winner):
                    let elapsed = start.duration(to: .now).components
                    winner.elapsedMS = Int(elapsed.seconds * 1000 + elapsed.attoseconds / 1_000_000_000_000_000)
                    return winner
                case .failure(let error):
                    if !(reason is ConsoleProbeError) { reason = error }
                }
            }
            throw reason
        }
    }
}
