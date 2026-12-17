import UIKit
import UniformTypeIdentifiers

// Skeypr Share Extension.
// Accepts shared text / URLs (e.g. from Mail or Messages), then opens the host app
// via skeyprapp://add?text=… so the on-device classifier can extract events. The app
// is the only thing that ever sees the content — nothing is sent anywhere here.
@objc(ShareViewController)
class ShareViewController: UIViewController {
  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    handleShare()
  }

  private func handleShare() {
    guard
      let item = extensionContext?.inputItems.first as? NSExtensionItem,
      let providers = item.attachments
    else {
      complete()
      return
    }

    let textType = UTType.plainText.identifier
    let urlType = UTType.url.identifier

    for provider in providers {
      if provider.hasItemConformingToTypeIdentifier(textType) {
        provider.loadItem(forTypeIdentifier: textType, options: nil) { data, _ in
          self.openHost(with: (data as? String) ?? "")
        }
        return
      } else if provider.hasItemConformingToTypeIdentifier(urlType) {
        provider.loadItem(forTypeIdentifier: urlType, options: nil) { data, _ in
          self.openHost(with: (data as? URL)?.absoluteString ?? "")
        }
        return
      }
    }
    complete()
  }

  private func openHost(with text: String) {
    let encoded = text.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? ""
    if let url = URL(string: "skeyprapp://add?text=\(encoded)") {
      DispatchQueue.main.async { self.openURL(url) }
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { self.complete() }
  }

  // Walk the responder chain to reach UIApplication.openURL from an extension.
  @objc private func openURL(_ url: URL) {
    var responder: UIResponder? = self
    while let r = responder {
      if let app = r as? UIApplication {
        app.perform(#selector(openURL(_:)), with: url)
        return
      }
      responder = r.next
    }
  }

  private func complete() {
    extensionContext?.completeRequest(returningItems: [], completionHandler: nil)
  }
}
