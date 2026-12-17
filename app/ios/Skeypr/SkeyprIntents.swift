import AppIntents
import UIKit

/// "Hey Siri, add to Skeypr." Siri asks what, and the Add sheet opens with the
/// words and runs them through the Skeypr agent, the same path a shared text
/// takes (skeyprapp://add?text=…). Eli, 2026-10-31: "allow siri to be able to
/// add events to our calendar."
struct AddToSkeyprIntent: AppIntent {
    static var title: LocalizedStringResource = "Add to Skeypr"
    static var description = IntentDescription("Put an event, reminder, task, person or note on your Skeypr calendar, in your own words.")
    static var openAppWhenRun: Bool = true

    @Parameter(title: "What", requestValueDialog: "What should I add to Skeypr?")
    var text: String

    @MainActor
    func perform() async throws -> some IntentResult {
        let encoded = text.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        if let url = URL(string: "skeyprapp://add?text=\(encoded)") {
            await UIApplication.shared.open(url)
        }
        return .result()
    }
}

struct SkeyprShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: AddToSkeyprIntent(),
            phrases: [
                "Add to \(.applicationName)",
                "Add something to \(.applicationName)",
                "Tell \(.applicationName)",
                "New event in \(.applicationName)",
            ],
            shortTitle: "Add to Skeypr",
            systemImageName: "calendar.badge.plus"
        )
    }
}
