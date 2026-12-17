import ActivityKit
import AppIntents
import SwiftUI
import UIKit
import WidgetKit

@main
struct RecognitionControls: WidgetBundle {
  var body: some Widget { RecognitionControl(); RecognitionActivity() }
}

private struct ListeningProvider: ControlValueProvider {
  var previewValue: Bool { false }

  func currentValue() async throws -> Bool {
    if let active = ListeningIndicator.active { return active }
    return Activity<RecognitionActivityAttributes>.activities.contains { activity in
      activity.activityState == .active && activity.content.state.listening &&
        (activity.content.staleDate ?? .distantPast) > Date()
    }
  }
}

struct RecognitionControl: ControlWidget {
  var body: some ControlWidgetConfiguration {
    StaticControlConfiguration(kind: RecognitionActivityAttributes.controlKind,
                               provider: ListeningProvider()) { listening in
      ControlWidgetToggle("Recognize with microphone", isOn: listening,
                          action: RecognizeSongIntent()) { isActive in
        Image("PickStreaks")
          .symbolEffect(.rotate, options: .repeat(.continuous), isActive: isActive)
        if isActive {
          Text("Listening…")
        }
      }
      .tint(.yellow)
    }
    .displayName("Recognize with microphone")
    .description("Listen to a song and find its chords.")
  }
}

struct RecognitionActivity: Widget {
  private var pick: some View {
    Image("PickStreaks").renderingMode(.template).resizable().scaledToFit()
      .symbolEffect(.pulse, options: .repeating)
  }
  private var listening: some View {
    HStack {
      pick.frame(width: 32, height: 32)
      Text("Listening…")
      Spacer()
      Button(intent: StopRecognitionIntent()) {
        Label("Stop", systemImage: "stop.fill").labelStyle(.iconOnly)
      }.buttonStyle(.bordered)
    }
  }
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: RecognitionActivityAttributes.self) { _ in
      listening.padding().foregroundStyle(.yellow).activityBackgroundTint(.black)
    } dynamicIsland: { _ in
      DynamicIsland {
        DynamicIslandExpandedRegion(.center) { listening }
      } compactLeading: {
        pick
      } compactTrailing: {
        Image(systemName: "waveform").symbolEffect(.variableColor.iterative)
      } minimal: {
        pick
      }.keylineTint(.yellow)
    }
  }
}
