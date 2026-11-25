import AppKit
import WebKit

let service = URL(string: "https://xingxu-v4.arrowwood.top:8773/")!

func belongsToService(_ url: URL?) -> Bool {
    guard let url = url else { return false }
    return url.scheme?.lowercased() == service.scheme &&
        url.host?.lowercased() == service.host && url.port == service.port &&
        url.user == nil && url.password == nil
}

@MainActor
final class BrowserWindow: NSWindowController, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate {
    let browser: WKWebView
    private unowned let app: ClientApp
    private let failure = NSStackView()
    private let failureText = NSTextField(wrappingLabelWithString: "")
    private var retryURL = service
    private var observedTitle: NSKeyValueObservation?

    init(app: ClientApp, configuration: WKWebViewConfiguration) {
        self.app = app
        browser = WKWebView(frame: .zero, configuration: configuration)
        let screen = NSScreen.main?.visibleFrame.size ?? NSSize(width: 1280, height: 800)
        let size = NSSize(width: min(1390, screen.width * 0.94), height: min(880, screen.height * 0.9))
        let window = NSWindow(contentRect: NSRect(origin: .zero, size: size),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable],
                              backing: .buffered, defer: false)
        super.init(window: window)
        window.delegate = self
        window.isReleasedWhenClosed = false
        window.title = "行序"
        window.minSize = NSSize(width: 430, height: 380)
        window.center()
        let content = NSView()
        window.contentView = content
        browser.translatesAutoresizingMaskIntoConstraints = false
        content.addSubview(browser)
        NSLayoutConstraint.activate([
            browser.leadingAnchor.constraint(equalTo: content.leadingAnchor),
            browser.trailingAnchor.constraint(equalTo: content.trailingAnchor),
            browser.topAnchor.constraint(equalTo: content.topAnchor),
            browser.bottomAnchor.constraint(equalTo: content.bottomAnchor)
        ])
        browser.navigationDelegate = self
        browser.uiDelegate = self
        browser.allowsBackForwardNavigationGestures = true
        window.initialFirstResponder = browser
        observedTitle = browser.observe(\.title, options: [.new]) { [weak self] view, _ in
            self?.window?.title = view.title.flatMap { $0.isEmpty ? nil : $0 } ?? "行序"
        }

        let retry = NSButton(title: "重新连接", target: self, action: #selector(reload))
        let title = NSTextField(labelWithString: "无法打开行序")
        title.font = .systemFont(ofSize: 22, weight: .semibold)
        failureText.textColor = .secondaryLabelColor
        failureText.alignment = .center
        failure.orientation = .vertical
        failure.alignment = .centerX
        failure.spacing = 12
        [title, failureText, retry].forEach(failure.addArrangedSubview)
        failure.translatesAutoresizingMaskIntoConstraints = false
        content.addSubview(failure)
        NSLayoutConstraint.activate([
            failure.centerXAnchor.constraint(equalTo: content.centerXAnchor),
            failure.centerYAnchor.constraint(equalTo: content.centerYAnchor),
            failure.widthAnchor.constraint(lessThanOrEqualTo: content.widthAnchor, constant: -36),
            failure.widthAnchor.constraint(lessThanOrEqualToConstant: 480)
        ])
        failure.isHidden = true
    }

    required init?(coder: NSCoder) { fatalError() }

    func load(_ url: URL) {
        retryURL = url
        browser.load(URLRequest(url: url))
    }

    @objc func reload() {
        if !failure.isHidden || browser.url == nil { load(retryURL) }
        else { browser.reload() }
    }

    func windowWillClose(_ notification: Notification) { app.remove(self) }
    func webViewDidClose(_ webView: WKWebView) { close() }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if belongsToService(action.request.url) {
            decisionHandler(action.shouldPerformDownload ? .download : .allow)
        } else if action.targetFrame?.isMainFrame == false && action.request.url?.absoluteString == "about:blank" {
            decisionHandler(.allow)
        } else {
            decisionHandler(.cancel)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        guard belongsToService(response.response.url) else { decisionHandler(.cancel); return }
        let disposition = (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition")
        let attachment = disposition?.split(separator: ";").first?.trimmingCharacters(in: .whitespaces).lowercased() == "attachment"
        decisionHandler(attachment || !response.canShowMIMEType ? .download : .allow)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard action.targetFrame == nil, belongsToService(action.request.url) else { return nil }
        return app.newWindow(configuration: configuration).browser
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard let window = window, belongsToService(frame.request.url) else { completionHandler(nil); return }
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseFiles = !parameters.allowsDirectories
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.beginSheetModal(for: window) { result in completionHandler(result == .OK ? panel.urls : nil) }
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        app.downloads.start(download)
    }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        app.downloads.start(download)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        browser.isHidden = false
        failure.isHidden = true
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if let url = webView.url, belongsToService(url) { retryURL = url }
    }

    private func showFailure(_ error: Error) {
        let failureInfo = error as NSError
        if failureInfo.domain == NSURLErrorDomain && failureInfo.code == NSURLErrorCancelled { return }
        // WebKit reports this when a navigation successfully hands an attachment to WKDownload.
        if failureInfo.domain == WKError.errorDomain && failureInfo.code == 102 { return }
        if failureInfo.domain == "WebKitErrorDomain" && failureInfo.code == 102 { return }
        if let url = failureInfo.userInfo[NSURLErrorFailingURLErrorKey] as? URL, belongsToService(url) { retryURL = url }
        browser.isHidden = true
        failureText.stringValue = failureInfo.localizedDescription
        failure.isHidden = false
        window?.title = "行序"
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { showFailure(error) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        showFailure(error)
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        showFailure(NSError(domain: "Xingxu", code: 1, userInfo: [NSLocalizedDescriptionKey: "页面已停止响应，请重新连接。"]))
    }
}

@MainActor
final class ClientApp: NSObject, NSApplicationDelegate, NSMenuItemValidation {
    let downloads = Downloads()
    private var windows: [BrowserWindow] = []
    private var active: BrowserWindow? {
        windows.first { $0.window?.isKeyWindow == true } ?? windows.first { $0.window?.isMainWindow == true } ?? windows.first
    }

    @discardableResult func newWindow(configuration: WKWebViewConfiguration) -> BrowserWindow {
        let controller = BrowserWindow(app: self, configuration: configuration)
        if let oldFrame = active?.window?.frame { controller.window?.cascadeTopLeft(from: NSPoint(x: oldFrame.minX, y: oldFrame.maxY)) }
        windows.append(controller)
        controller.showWindow(nil)
        controller.window?.makeKeyAndOrderFront(nil)
        return controller
    }

    func remove(_ window: BrowserWindow) { windows.removeAll { $0 === window } }
    @objc private func openWorkspace() {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        newWindow(configuration: configuration).load(service)
    }
    @objc private func home() { if let active = active { active.load(service) } else { openWorkspace() } }
    @objc private func back() { active?.browser.goBack() }
    @objc private func forward() { active?.browser.goForward() }
    @objc private func reload() { active?.reload() }

    func applicationDidFinishLaunching(_ notification: Notification) {
        buildMenus()
        openWorkspace()
        NSApp.activate(ignoringOtherApps: true)
    }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag {
            if let active = active { active.window?.deminiaturize(nil); active.showWindow(nil) }
            else { openWorkspace() }
        }
        return true
    }
    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        if item.action == #selector(back) { return active?.browser.canGoBack == true }
        if item.action == #selector(forward) { return active?.browser.canGoForward == true }
        if item.action == #selector(reload) { return active != nil }
        return true
    }
    private func buildMenus() {
        let main = NSMenu()
        func menu(_ title: String) -> NSMenu {
            let m = NSMenu(title: title)
            let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
            main.addItem(item)
            item.submenu = m
            return m
        }
        let app = menu("行序")
        app.addItem(withTitle: "关于行序", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(withTitle: "隐藏行序", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "退出行序", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")

        let file = menu("文件")
        file.addItem(withTitle: "新建工作台窗口", action: #selector(openWorkspace), keyEquivalent: "n").target = self
        file.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        let edit = menu("编辑")
        for (label, action, key) in [("撤销", "undo:", "z"), ("重做", "redo:", "Z"), ("剪切", "cut:", "x"),
                                     ("复制", "copy:", "c"), ("粘贴", "paste:", "v"), ("全选", "selectAll:", "a")] {
            edit.addItem(withTitle: label, action: Selector(action), keyEquivalent: key)
        }
        let navigate = menu("导航")
        for (label, action, key) in [("后退", #selector(back), "["), ("前进", #selector(forward), "]"),
                                     ("刷新", #selector(reload), "r"), ("项目总览", #selector(home), "")] {
            navigate.addItem(withTitle: label, action: action, keyEquivalent: key).target = self
        }
        let window = menu("窗口")
        window.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        window.addItem(withTitle: "缩放", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        NSApp.windowsMenu = window
        NSApp.mainMenu = main
    }
}

@main
@MainActor
struct Launcher {
    static func main() {
        let application = NSApplication.shared
        let client = ClientApp()
        application.setActivationPolicy(.regular)
        application.delegate = client
        withExtendedLifetime(client) { application.run() }
    }
}
