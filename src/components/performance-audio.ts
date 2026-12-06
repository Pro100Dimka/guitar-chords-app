import { NativeEventEmitter, NativeModules } from "react-native";
import { audioAssetBase64 } from "./audio-asset-codec";

export interface Take {
  path: string;
  date: number;
  bytes: number;
  processing?: boolean;
  interrupted?: boolean;
}
export interface PerformanceEvent {
  state:
    | "saved"
    | "error"
    | "stopped"
    | "processing"
    | "processingFailed"
    | "playbackInterrupted"
    | "interrupted";
  uri?: string;
}
const native = NativeModules.PerformanceAudio;
const emitter = new NativeEventEmitter(native);
export const performanceAudio = {
  sampleRate: native.sampleRate,
  hasMetronomeVoice: native.hasMetronomeVoice === true,
  start: (songId: number): Promise<string> => native.startTake(String(songId)),
  stop: (): Promise<string | null> => native.stopTake(),
  list: async (songId: number): Promise<Take[]> => {
    const takes: Take[] = await native.listTakes(String(songId));
    return takes.filter((take) => take.bytes > 0 || take.processing);
  },
  play: (path: string): Promise<number> => native.playTake(path),
  stopPlayback: () => native.stopPlayback(),
  remove: (path: string): Promise<boolean> => native.deleteTake(path),
  success: () => native.playSuccess(),
  prepareGuitar: (key: string, wave: string) =>
    native.prepareGuitar?.(key, audioAssetBase64(wave)),
  preparedFingeringSupported: !!(
    native.prepareFingering && native.playPreparedGuitar
  ),
  prepareFingering: (key: string, wave: string): Promise<boolean> =>
    native.prepareFingering(key, audioAssetBase64(wave)),
  playPreparedGuitar: (key: string) => native.playPreparedGuitar?.(key),
  guitarString: (key: string, index: number) =>
    native.playGuitarString(key, index),
  prepareGuitarHaptics: () => native.prepareGuitarHaptics?.(),
  pluckGuitarString: (key: string, index: number) => {
    if (native.pluckGuitarString) native.pluckGuitarString(key, index);
    else native.playGuitarString(key, index);
  },
  dynamicGuitarString: (
    key: string,
    index: number,
    volume: number,
    haptics: number
  ) => {
    if (native.playDynamicGuitarString) {
      native.playDynamicGuitarString(key, index, volume, haptics);
    } else if (haptics > 0 && native.pluckGuitarString) {
      native.pluckGuitarString(key, index);
    } else {
      native.playGuitarString(key, index);
    }
  },
  drumGrooveLoopSupported: typeof native.startDrumGroove === "function",
  startDrumGroove: (wave: string, volume: number) =>
    native.startDrumGroove?.(wave, volume),
  updateDrumGroove: (volume: number, haptics: number) =>
    native.updateDrumGroove?.(volume, haptics),
  stopDrumGroove: () => native.stopDrumGroove?.(),
  stopGuitarString: (index: number) => native.stopGuitarString(index),
  metronome: (tempo: number, enabled: boolean, phase = 0, beats = 4) => {
    if (native.setMetronomePattern)
      return native.setMetronomePattern(tempo, enabled, phase, beats);
    return native.setMetronome(
      tempo,
      enabled,
      Number.isFinite(phase) ? phase % 1 : 0
    );
  },
  metronomeBeat: (accent: number, volume: number) => {
    if (!Number.isFinite(accent) || !Number.isFinite(volume)) return;
    native.playMetronomeBeat?.(
      Math.round(Math.max(0, Math.min(2, accent))),
      Math.max(0, Math.min(1, volume))
    );
  },
  stopMetronomeBeats: () => native.stopMetronomeBeats?.(),
  guitar: (wave: string, key?: string) =>
    key && native.prepareGuitar && native.playPreparedGuitar
      ? native.playPreparedGuitar(key)
      : native.playGuitar(wave),
  listen: (listener: (event: PerformanceEvent) => void) =>
    emitter.addListener("onPerformanceAudio", listener)
};
