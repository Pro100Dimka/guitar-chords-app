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
export const sounds = ["click", "wood", "electric", "drums"] as const;
export const drumGrooves = ["original", "1", "2", "3", "4"] as const;

export interface MetronomeSettings {
  bpm: number;
  meter: (typeof meters)[number];
  division: (typeof divisions)[number];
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

export function metronomeDivision(settings: MetronomeSettings) {
  return settings.sound === "drums" ? 1 : settings.division;
}

export function clampBpm(value: number) {
  return Math.min(
    MAX_METRONOME_BPM,
    Math.max(MIN_METRONOME_BPM, Math.round(value))
  );
}

export function normalizeMetronome(value: unknown): MetronomeSettings {
  const settings = (value ?? {}) as Partial<MetronomeSettings>;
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
