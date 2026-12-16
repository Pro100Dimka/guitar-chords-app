import ActivityKit
import AppIntents
import SwiftUI
import UIKit
import WidgetKit

@main
struct RecognitionControls: WidgetBundle {
  var body: some Widget { RecognitionControl(); RecognitionActivity() }
}

struct RecognitionControl: ControlWidget {
  var body: some ControlWidgetConfiguration {
    StaticControlConfiguration(kind: "com.freetune.recognition.playback") {
      ControlWidgetButton(action: RecognizeSongIntent()) {
        Label("Recognize with microphone", image: "RecognitionPick")
      }
    }
    .displayName("Recognize with microphone")
    .description("Listen to a song and find its chords.")
  }
}

struct RecognitionActivity: Widget {
  private var pick: some View {
    Image("RecognitionPick").renderingMode(.template).resizable().scaledToFit()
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
