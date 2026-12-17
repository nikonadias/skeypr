import WidgetKit
import SwiftUI

// Skeypr home + lock-screen widget.
// Tapping anywhere deep-links into the app's quick voice-note flow
// (skeyprapp://quick-record). Static timeline; refreshes ~every 30 min.

struct SkeyprEntry: TimelineEntry {
  let date: Date
}

struct Provider: TimelineProvider {
  func placeholder(in context: Context) -> SkeyprEntry {
    SkeyprEntry(date: Date())
  }

  func getSnapshot(in context: Context, completion: @escaping (SkeyprEntry) -> Void) {
    completion(SkeyprEntry(date: Date()))
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<SkeyprEntry>) -> Void) {
    let entry = SkeyprEntry(date: Date())
    let next = Date().addingTimeInterval(30 * 60)
    completion(Timeline(entries: [entry], policy: .after(next)))
  }
}

struct SkeyprWidgetEntryView: View {
  @Environment(\.widgetFamily) var family
  var entry: Provider.Entry

  private let recordURL = URL(string: "skeyprapp://quick-record")

  var body: some View {
    switch family {
    case .accessoryInline:
      Text("Ramble").widgetURL(recordURL)
    case .accessoryCircular:
      Text("Note").font(.title2).widgetURL(recordURL)
    case .accessoryRectangular:
      VStack(alignment: .leading) {
        Text("SKEYPR").font(.caption2)
        Text("Quick voice note").font(.footnote)
      }
      .widgetURL(recordURL)
    default:
      VStack(alignment: .leading, spacing: 6) {
        Text("SKEYPR").font(.caption2).foregroundColor(.white).tracking(2)
        Spacer()
        HStack {
          Text("Quick voice note")
            .font(.footnote)
            .foregroundColor(.white)
            .padding(.vertical, 8)
            .padding(.horizontal, 10)
            .frame(maxWidth: .infinity)
            .background(Color(red: 0.03, green: 0.64, blue: 0.32))
            .cornerRadius(10)
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
      .padding(12)
      .widgetURL(recordURL)
    }
  }
}

@main
struct SkeyprWidget: Widget {
  let kind: String = "SkeyprWidget"

  var body: some WidgetConfiguration {
    StaticConfiguration(kind: kind, provider: Provider()) { entry in
      if #available(iOS 17.0, *) {
        SkeyprWidgetEntryView(entry: entry)
          .containerBackground(.black, for: .widget)
      } else {
        SkeyprWidgetEntryView(entry: entry)
          .background(Color.black)
      }
    }
    .configurationDisplayName("Skeypr")
    .description("Quick voice note for Ramble.")
    .supportedFamilies([
      .systemSmall,
      .systemMedium,
      .accessoryRectangular,
      .accessoryInline,
      .accessoryCircular,
    ])
  }
}
