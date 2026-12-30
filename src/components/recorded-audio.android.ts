import { NativeModules } from "react-native";

// Keep the recordings outside the compressed Hermes bundle on Android.
export async function readRecording(
  chord: string
): Promise<typeof import("../../assets/guitar-recordings/Am.json")> {
  const json = await NativeModules.PerformanceAudio.readChordRecording(chord);
  return JSON.parse(json);
}
