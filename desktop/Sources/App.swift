import AppKit
import SwiftUI

private typealias ViewState<Value> = SwiftUI.State<Value>

@main
struct YubanConsoleApp: App {
    var body: some Scene {
        Window("宇伴", id: "console") {
            ConsoleWindow()
                .frame(minWidth: 680, minHeight: 520)
        }
        .defaultSize(width: 1150, height: 780)
        .windowToolbarStyle(.unified(showsTitle: true))
        .windowResizability(.contentMinSize)
    }
}

private struct ConsoleWindow: View {
    private enum ConnectionState {
        case needsAddress
        case checking
        case connected(ConsoleDestination, ConsoleTransport)
        case failed(String)
    }

    @AppStorage("cloudConsoleOrigin") private var savedOrigin = ""
    @ViewState private var connection = ConnectionState.checking
    @ViewState private var connectionAttempt = UUID()
    @ViewState private var overrideRoute: ConsoleNetworkRoute?
    @ViewState private var showsConnection = false
    @ViewState private var openedPage = false

    private var connectionAddress: String {
        if !savedOrigin.isEmpty { return savedOrigin }
        return ConsoleDestination.bundled?.origin.absoluteString ?? ""
    }

    private var currentRoute: ConsoleNetworkRoute {
        if case .connected(_, let transport) = connection { return transport.route }
        return overrideRoute ?? .configured
    }

    private var routeSummary: String? {
        guard case .connected(_, let transport) = connection else { return nil }
        if let ms = transport.elapsedMS {
            return "自动选择了\(transport.route.label) · 连接检查 \(ms) 毫秒"
        }
        return "当前线路 · \(transport.route.label)"
    }

    private var temporaryNetworkTitle: String? {
        guard #available(macOS 14, *), let destination = ConsoleDestination(connectionAddress),
              ConsoleNetworkRoute.configured.directAddress(for: destination) != nil else { return nil }
        return "这次用" + currentRoute.other.label
    }

    var body: some View {
        let attempt = connectionAttempt
        Group {
            switch connection {
            case .needsAddress:
                connectionNotice("连接云端管理台", "填写部署者提供的宇伴 HTTPS 地址，即可登录或注册。", systemImage: "cloud") {
                    Button("填写云端地址") { showsConnection = true }
                        .keyboardShortcut(.defaultAction)
                }
            case .checking:
                VStack(spacing: 12) {
                    ProgressView()
                    Text("正在连接管理台…").foregroundStyle(.secondary)
                    temporaryNetworkButton()
                }
            case .connected(let destination, let transport):
                ConsoleWebView(destination: destination, transport: transport, didOpenPage: {
                    if attempt == connectionAttempt { openedPage = true }
                }, retryInitialLoad: transport.verification == nil ? nil : {
                    if attempt == connectionAttempt, !openedPage {
                        reconnect(using: transport.route.other)
                    }
                }) { message in
                    if attempt == connectionAttempt {
                        connection = .failed(message)
                    }
                }
                .id(attempt)
                .overlay {
                    if !openedPage {
                        VStack(spacing: 12) {
                            ProgressView("正在打开宇伴…")
                            temporaryNetworkButton()
                        }
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(Color(nsColor: .windowBackgroundColor))
                    }
                }
            case .failed(let message):
                connectionNotice("无法打开管理台", message, systemImage: "cloud.slash") {
                    Button("修改云端地址") { showsConnection = true }
                    temporaryNetworkButton()
                    Button("重试") { reconnect(using: nil) }
                        .keyboardShortcut(.defaultAction)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(nsColor: .windowBackgroundColor))
        .task(id: attempt) { await openCloud(attempt: attempt) }
        .toolbar {
            if #unavailable(macOS 27.0), case .connected(let destination, _) = connection {
                ToolbarItem(placement: .primaryAction) {
                    Link("在浏览器授权天气", destination: destination.origin)
                        .help("在浏览器登录同一宇伴账号，打开「陪伴插件 → 当地天气」分享此设备的大致地区。")
                }
            }
            ToolbarItem(placement: .primaryAction) {
                Button {
                    showsConnection = true
                } label: {
                    Label("云端连接", systemImage: "cloud")
                }
                .help("设置云端管理台地址")
                .keyboardShortcut("k", modifiers: [.command, .shift])
            }
        }
        .sheet(isPresented: $showsConnection) {
            ConnectionSheet(address: connectionAddress, savedDestination: ConsoleDestination(connectionAddress),
                            routeSummary: routeSummary,
                            temporaryNetworkTitle: temporaryNetworkTitle,
                            switchNetwork: switchNetwork) { destination in
                savedOrigin = destination.origin.absoluteString
                showsConnection = false
                reconnect(using: nil)
            }
        }
    }

    @ViewBuilder
    private func temporaryNetworkButton() -> some View {
        if let title = temporaryNetworkTitle { Button(title, action: switchNetwork) }
    }

    private func switchNetwork() {
        showsConnection = false
        reconnect(using: currentRoute.other)
    }

    private func reconnect(using route: ConsoleNetworkRoute?) {
        overrideRoute = route
        openedPage = false
        connection = .checking
        connectionAttempt = UUID()
    }

    @MainActor
    private func openCloud(attempt: UUID) async {
        guard attempt == connectionAttempt else { return }
        let address = connectionAddress
        let route = overrideRoute
        guard let destination = ConsoleDestination(address) else {
            connection = address.isEmpty
                ? .needsAddress
                : .failed("已保存的地址无效。请重新填写宇伴管理台的 HTTPS 根地址。")
            return
        }
        connection = .checking
        openedPage = false
        do {
            let transport = try await ConsoleTransport.connect(to: destination, override: route)
            if !Task.isCancelled, connectionAttempt == attempt { connection = .connected(destination, transport) }
        } catch {
            guard !Task.isCancelled, connectionAttempt == attempt else { return }
            if route == nil, ConsoleDirectSettings.load(for: destination)?.mode == .automatic {
                connection = .failed((error as? ConsoleProbeError)?.localizedDescription
                                     ?? "两条线路都未能连接管理台。请检查网络后重试。")
            } else {
                connection = .failed(destination.connectionFailure(error, route: route ?? .configured))
            }
        }
    }

    private func connectionNotice<Actions: View>(_ title: String, _ message: String, systemImage: String,
                                                   @ViewBuilder actions: () -> Actions) -> some View {
        VStack(spacing: 12) {
            Image(systemName: systemImage)
                .font(.system(size: 32, weight: .light))
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
            Text(title).font(.title2.weight(.semibold))
            Text(message)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 370)
            HStack(content: actions).padding(.top, 4)
        }
        .padding(22)
    }
}

private struct ConnectionSheet: View {
    @Environment(\.dismiss) private var dismiss
    @FocusState private var addressFocused: Bool
    @ViewState var address: String
    let savedDestination: ConsoleDestination?
    let routeSummary: String?
    let temporaryNetworkTitle: String?
    let switchNetwork: () -> Void
    let connect: (ConsoleDestination) -> Void
    @ViewState private var copyMessage: String?
    @ViewState private var directAddress = ""
    @ViewState private var mode = ConsoleDirectSettings.Mode.automatic
    @ViewState private var showDirectSettings = false

    private var destination: ConsoleDestination? { ConsoleDestination(address) }
    private var ipv4: String { directAddress.trimmingCharacters(in: .whitespacesAndNewlines) }

    private var canSave: Bool {
        guard destination != nil else { return false }
        if #available(macOS 14, *), !ipv4.isEmpty { return ExactRelay.isUsableOriginIPv4(ipv4) }
        return true
    }

    private func save() {
        guard let destination, canSave else { return }
        ConsoleDirectSettings.save(ipv4, for: destination, mode: mode)
        connect(destination)
    }

    private func loadDirectSettings(for destination: ConsoleDestination?) {
        let settings = destination.flatMap { ConsoleDirectSettings.load(for: $0) }
        directAddress = settings?.ipv4 ?? ""
        mode = settings?.mode ?? .automatic
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Label("云端连接", systemImage: "cloud")
                .font(.title2.weight(.semibold))
            VStack(alignment: .leading, spacing: 6) {
                Text("管理台地址").font(.headline)
                TextField("https://yuban.example.com", text: $address)
                    .textFieldStyle(.roundedBorder)
                    .focused($addressFocused)
                    .accessibilityLabel("云端管理台 HTTPS 地址")
                    .onSubmit { save() }
                Text("填写宇伴管理台的 HTTPS 根地址。")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            if #available(macOS 14, *), let destination, destination.origin.port == nil {
                if destination == savedDestination, let routeSummary {
                    Label(routeSummary, systemImage: "network").foregroundStyle(.secondary)
                }
                DisclosureGroup("此 Mac 的线路设置", isExpanded: $showDirectSettings) {
                    VStack(alignment: .leading, spacing: 6) {
                        TextField("服务器 IPv4 地址", text: $directAddress)
                            .textFieldStyle(.roundedBorder)
                            .onSubmit { save() }
                        Picker("连接方式", selection: $mode) {
                            Text("自动选择").tag(ConsoleDirectSettings.Mode.automatic)
                            Text("仅系统网络").tag(ConsoleDirectSettings.Mode.system)
                            Text("仅直连").tag(ConsoleDirectSettings.Mode.direct)
                        }
                        .pickerStyle(.segmented)
                        .disabled(ipv4.isEmpty)
                        Text(ipv4.isEmpty ? "未填地址时使用系统网络。填写当前管理台的 IPv4 地址后可以开启直连。"
                             : "自动选择会在打开时比较系统网络和直连，只用先通过检查的线路登录。直连仅用于此管理台，走本机 Wi-Fi 或有线网络。")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        if !canSave { Text("请输入有效的服务器 IPv4 地址。").font(.caption).foregroundStyle(.red) }
                    }
                    .padding(.top, 6)
                }
            }

            if let savedDestination, destination == savedDestination {
                VStack(alignment: .leading, spacing: 6) {
                    if let title = temporaryNetworkTitle {
                        Button(title, action: switchNetwork)
                        Text("切换线路后需重新登录。已保存的直连地址会保留。")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    Button("复制旧版管理口令") { copyLegacyPassword(for: savedDestination.origin) }
                    Text(copyMessage ?? "只有认领原有管理台时才需要旧版口令。")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }

            HStack {
                Spacer()
                Button("取消") { dismiss() }
                    .keyboardShortcut(.cancelAction)
                Button("保存并连接") { save() }
                    .keyboardShortcut(.defaultAction)
                    .disabled(!canSave)
            }
            .padding(.top, 4)
        }
        .padding(26)
        .frame(width: 492)
        .onAppear {
            loadDirectSettings(for: destination)
            addressFocused = true
        }
        .onChange(of: destination) { newValue in
            loadDirectSettings(for: newValue)
        }
    }

    private func copyLegacyPassword(for origin: URL) {
        guard let password = ConsoleKeychain.password(for: origin) else {
            copyMessage = "这台 Mac 没有保存此地址的旧版管理口令。"
            return
        }
        let pasteboard = NSPasteboard.general
        pasteboard.prepareForNewContents(with: .currentHostOnly)
        guard pasteboard.setString(password, forType: .string) else {
            copyMessage = "复制失败，请重试。"
            return
        }
        copyMessage = "已复制到本机剪贴板，请在一分钟内粘贴。"
        let changeCount = pasteboard.changeCount
        DispatchQueue.main.asyncAfter(deadline: .now() + 60) {
            if pasteboard.changeCount == changeCount { pasteboard.clearContents() }
        }
    }
}
