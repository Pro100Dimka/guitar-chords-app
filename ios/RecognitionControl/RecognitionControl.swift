import AppIntents
import SwiftUI
import UIKit
import WidgetKit

@main
struct RecognitionControls: WidgetBundle {
  var body: some Widget { RecognitionControl() }
}

struct RecognitionControl: ControlWidget {
  // The gallery renders outside the extension. Include the resource bundle
  // in the named image, and keep a system glyph for missing symbol catalogs.
  private static let icon: Image = {
    let bundle = Bundle.main
    let name = "RecognitionPick"
    guard UIImage(named: name, in: bundle, compatibleWith: nil)?.isSymbolImage == true else {
      return Image(systemName: "music.mic")
    }
    return Image(name, bundle: bundle).renderingMode(.template)
  }()

  var body: some ControlWidgetConfiguration {
    StaticControlConfiguration(kind: "com.freetune.recognition.playback") {
      ControlWidgetButton(action: OpenRecognitionIntent()) {
        Label {
          Text("Recognize with microphone")
        } icon: {
          Self.icon
        }
      }
    }
    .displayName("Recognize with microphone")
    .description("Listen to a song and find its chords.")
  }
}
