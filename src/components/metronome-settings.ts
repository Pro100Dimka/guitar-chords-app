export const MIN_METRONOME_BPM = 30;
export const MAX_METRONOME_BPM = 300;
export const meters = [
  "2/4",
  "3/4",
  "4/4",
  "5/4",
  "6/8",
  "7/8",
  "9/8",
  "12/8"
] as const;
export const divisions = [1, 2, 3, 4] as const;
type MetronomeDivision = (typeof divisions)[number];
export const sounds = ["click", "wood", "electric", "drums"] as const;
export const drumGrooves = ["original", "1", "2", "3", "4"] as const;
export type PlaybackMeter = `${number}/${2 | 4 | 8}`;

export interface MetronomeSettings {
  bpm: number;
  meter: (typeof meters)[number];
  division: MetronomeDivision;
  accentBeats?: MetronomeDivision[];
  sound: (typeof sounds)[number];
  groove: (typeof drumGrooves)[number];
  accent: boolean;
  volume: number;
  vibration: boolean;
}

export const defaultMetronome: MetronomeSettings = {
  bpm: 80,
  meter: "4/4",
  division: 1,
  sound: "click",
  groove: "original",
  accent: true,
  volume: 0.69,
  vibration: false
};

const defaultAccentBeats = [1] as const;

export function metronomeAccentBeats(
  settings: MetronomeSettings
): readonly MetronomeDivision[] {
  return settings.accentBeats ?? defaultAccentBeats;
}

export function metronomeDivision(settings: MetronomeSettings) {
  return settings.sound === "drums" || settings.accentBeats !== undefined
    ? 1
    : settings.division;
}

export function metronomeBeatMs(
  settings: Pick<MetronomeSettings, "bpm" | "sound"> & { meter: PlaybackMeter }
) {
  const quarterMs = 60_000 / settings.bpm;
  // Drum events count the denominator of the measure. BPM counts quarters.
  return settings.sound === "drums"
    ? (quarterMs * 4) / Number(settings.meter.split("/")[1])
    : quarterMs;
}

export function clampBpm(value: number) {
  return Math.min(
    MAX_METRONOME_BPM,
    Math.max(MIN_METRONOME_BPM, Math.round(value))
  );
}

export function normalizeMetronome(value: unknown): MetronomeSettings {
  const settings = (value ?? {}) as Partial<MetronomeSettings> & {
    selectedDivisions?: unknown;
  };
  const savedAccentBeats = settings.accentBeats ?? settings.selectedDivisions;
  const sound = (value as { sound?: unknown } | null)?.sound;
  return {
    bpm: Number.isFinite(settings.bpm)
      ? clampBpm(settings.bpm!)
      : defaultMetronome.bpm,
    meter:
      settings.meter && meters.includes(settings.meter)
        ? settings.meter
        : defaultMetronome.meter,
    division:
      settings.division && divisions.includes(settings.division)
        ? settings.division
        : defaultMetronome.division,
    ...(Array.isArray(savedAccentBeats)
      ? {
          accentBeats: divisions.filter((beat) =>
            savedAccentBeats.includes(beat)
          )
        }
      : {}),
    sound:
      sound === "kick"
        ? "electric"
        : settings.sound && sounds.includes(settings.sound)
          ? settings.sound
          : defaultMetronome.sound,
    accent: settings.accent !== false,
    groove:
      settings.groove && drumGrooves.includes(settings.groove)
        ? settings.groove
        : defaultMetronome.groove,
    volume: Number.isFinite(settings.volume)
      ? Math.max(0, Math.min(1, settings.volume!))
      : defaultMetronome.volume,
    vibration: settings.vibration === true
  };
}
