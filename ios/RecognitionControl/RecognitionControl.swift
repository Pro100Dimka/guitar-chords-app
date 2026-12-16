import AppIntents
import SwiftUI
import WidgetKit

@main
struct RecognitionControls: WidgetBundle {
  var body: some Widget { RecognitionControl() }
}

struct RecognitionControl: ControlWidget {
  var body: some ControlWidgetConfiguration {
    StaticControlConfiguration(kind: "com.freetune.recognition.playback") {
      ControlWidgetButton(action: OpenRecognitionIntent()) {
        Label("Recognize with microphone", image: "RecognitionPick")
      }
    }
    .displayName("Recognize with microphone")
    .description("Listen to a song and find its chords.")
  }
}
