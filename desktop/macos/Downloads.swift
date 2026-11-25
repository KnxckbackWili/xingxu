import AppKit
import WebKit

@MainActor
final class Downloads: NSObject, WKDownloadDelegate {
    private struct Destination {
        let directory: URL
        let file: URL
        let replace: Bool
        var temporary: URL { directory.appendingPathComponent("download") }
    }
    private let manager = FileManager.default
    private var active: [ObjectIdentifier: WKDownload] = [:]
    private var destinations: [ObjectIdentifier: Destination] = [:]

    func start(_ download: WKDownload) {
        active[ObjectIdentifier(download)] = download
        download.delegate = self
    }

    func download(_ download: WKDownload, willPerformHTTPRedirection response: HTTPURLResponse,
                  newRequest request: URLRequest, decisionHandler: @escaping (WKDownload.RedirectPolicy) -> Void) {
        decisionHandler(belongsToService(request.url) ? .allow : .cancel)
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let key = ObjectIdentifier(download)
        guard belongsToService(response.url) else {
            active.removeValue(forKey: key)
            completionHandler(nil)
            return
        }
        let panel = NSSavePanel()
        panel.title = "保存行序文件"
        panel.canCreateDirectories = true
        panel.nameFieldStringValue = URL(fileURLWithPath: suggestedFilename).lastPathComponent
        panel.directoryURL = manager.urls(for: .downloadsDirectory, in: .userDomainMask).first
        panel.begin { result in
            guard result == .OK, let file = panel.url else {
                self.active.removeValue(forKey: key)
                completionHandler(nil)
                return
            }
            do {
                // WKDownload requires a nonexistent path. Preserve an existing original until all bytes arrive.
                let folder = try self.manager.url(for: .itemReplacementDirectory, in: .userDomainMask,
                                                  appropriateFor: file, create: true)
                let destination = Destination(directory: folder, file: file,
                                              replace: self.manager.fileExists(atPath: file.path))
                self.destinations[key] = destination
                completionHandler(destination.temporary)
            } catch {
                self.active.removeValue(forKey: key)
                completionHandler(nil)
                self.report(error)
            }
        }
    }

    func downloadDidFinish(_ download: WKDownload) {
        let key = ObjectIdentifier(download)
        active.removeValue(forKey: key)
        guard let destination = destinations.removeValue(forKey: key) else { return }
        defer { try? manager.removeItem(at: destination.directory) }
        do {
            if destination.replace && manager.fileExists(atPath: destination.file.path) {
                _ = try manager.replaceItemAt(destination.file, withItemAt: destination.temporary)
            } else {
                try manager.moveItem(at: destination.temporary, to: destination.file)
            }
        } catch { report(error) }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        let key = ObjectIdentifier(download)
        active.removeValue(forKey: key)
        if let destination = destinations.removeValue(forKey: key) { try? manager.removeItem(at: destination.directory) }
        let e = error as NSError
        if e.domain != NSURLErrorDomain || e.code != NSURLErrorCancelled { report(error) }
    }

    private func report(_ error: Error) {
        let alert = NSAlert()
        alert.messageText = "文件未能保存"
        alert.informativeText = error.localizedDescription
        alert.addButton(withTitle: "好")
        if let window = NSApp.mainWindow { alert.beginSheetModal(for: window) } else { alert.runModal() }
    }
}
