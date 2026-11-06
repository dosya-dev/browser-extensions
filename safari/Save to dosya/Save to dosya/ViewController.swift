//
//  ViewController.swift
//  Save to dosya
//
//  Created by Fırat  Kaya on 7/10/2026.
//

import Cocoa
import SafariServices
import WebKit

let extensionBundleIdentifier = "dev.dosya.save-to-dosya.Extension"

class ViewController: NSViewController, WKNavigationDelegate, WKScriptMessageHandler {

    @IBOutlet var webView: WKWebView!

    override func viewDidLoad() {
        super.viewDidLoad()

        self.webView.navigationDelegate = self

        self.webView.configuration.userContentController.add(self, name: "controller")

        self.webView.loadFileURL(Bundle.main.url(forResource: "Main", withExtension: "html")!, allowingReadAccessTo: Bundle.main.resourceURL!)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        SFSafariExtensionManager.getStateOfSafariExtension(withIdentifier: extensionBundleIdentifier) { (state, error) in
            // Safari reports no state until it has seen the extension, which
            // on a fresh install can be before Safari has been opened. The
            // page then stays neutral but still names the right settings pane.
            let enabled = (error == nil ? state?.isEnabled : nil).map { "\($0)" } ?? "null"

            DispatchQueue.main.async {
                if #available(macOS 13, *) {
                    webView.evaluateJavaScript("show(\(enabled), true)")
                } else {
                    webView.evaluateJavaScript("show(\(enabled), false)")
                }
            }
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.body as? String == "open-preferences" else {
            return
        }

        openExtensionSettings(attemptsLeft: 1)
    }

    // Quit only once Safari has actually opened its settings. When Safari has
    // not registered the extension yet the call fails, so launch Safari, which
    // makes it pick up newly installed extensions, and ask again.
    private func openExtensionSettings(attemptsLeft: Int) {
        SFSafariApplication.showPreferencesForExtension(withIdentifier: extensionBundleIdentifier) { error in
            DispatchQueue.main.async {
                if error == nil {
                    NSApplication.shared.terminate(nil)
                } else if attemptsLeft > 0 {
                    self.launchSafariThenRetry(attemptsLeft: attemptsLeft - 1)
                } else {
                    self.showManualSteps()
                }
            }
        }
    }

    private func launchSafariThenRetry(attemptsLeft: Int) {
        guard let safariURL = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.apple.Safari") else {
            showManualSteps()
            return
        }

        NSWorkspace.shared.openApplication(at: safariURL, configuration: NSWorkspace.OpenConfiguration()) { _, error in
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
                if error != nil {
                    self.showManualSteps()
                } else {
                    self.openExtensionSettings(attemptsLeft: attemptsLeft)
                }
            }
        }
    }

    // Safari is open by now, so leave the user in front of it with the steps.
    private func showManualSteps() {
        webView.evaluateJavaScript("showManualSteps()")
    }

}
