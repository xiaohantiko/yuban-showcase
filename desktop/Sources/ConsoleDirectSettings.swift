import Foundation
import WebKit

enum ConsoleNetworkRoute {
    case configured
    case system

    func directAddress(for destination: ConsoleDestination, defaults: UserDefaults = .standard) -> String? {
        guard self == .configured, let settings = ConsoleDirectSettings.load(for: destination, defaults: defaults),
              settings.enabled else { return nil }
        return settings.ipv4
    }
}

struct ConsoleDirectSettings {
    private static let key = "consoleDirectRoute"
    let ipv4: String
    let enabled: Bool

    static func load(for destination: ConsoleDestination, defaults: UserDefaults = .standard) -> Self? {
        guard destination.origin.port == nil, let host = destination.origin.host,
              let rule = defaults.dictionary(forKey: key),
              rule["host"] as? String == host, let address = rule["ipv4"] as? String else { return nil }
        return Self(ipv4: address, enabled: rule["enabled"] as? Bool ?? true)
    }

    static func save(_ address: String, for destination: ConsoleDestination,
                     enabled: Bool = true, defaults: UserDefaults = .standard) {
        guard destination.origin.port == nil, let host = destination.origin.host else { return }
        if address.isEmpty {
            if load(for: destination, defaults: defaults) != nil { defaults.removeObject(forKey: key) }
        } else if #available(macOS 14, *), ExactRelay.isUsableOriginIPv4(address) {
            defaults.set(["host": host, "ipv4": address, "enabled": enabled], forKey: key)
        }
    }
}

struct ConsoleTransport {
    let route: ConsoleNetworkRoute
    var configureSession: @Sendable (URLSessionConfiguration) -> Void = { _ in }
    var configureWebStore: @MainActor @Sendable (WKWebsiteDataStore) -> Void = { _ in }

    static func prepare(for destination: ConsoleDestination, route: ConsoleNetworkRoute) async throws -> ConsoleTransport {
        guard #available(macOS 14, *), let host = destination.origin.host,
              let address = route.directAddress(for: destination) else { return ConsoleTransport(route: route) }
        let relay = try await ExactRelay.start(host: host, originIPv4: address)
        return ConsoleTransport(
            route: route,
            configureSession: { $0.proxyConfigurations = [relay.proxyConfiguration] },
            configureWebStore: { $0.proxyConfigurations = [relay.proxyConfiguration] }
        )
    }
}
