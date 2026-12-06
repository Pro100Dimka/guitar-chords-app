// src/screens/index.ts
import type { ComponentType } from "react";

interface ScreenConfig {
  getComponent: () => ComponentType;
  icon: any; // keyof typeofMaterialCommunityIcons
  title?: string;
}

export interface Screens {
  [key: string]: ScreenConfig;
}

const screens: Screens = {
  tuner: { getComponent: () => require("./tuner").default, icon: "waveform" },
  play: {
    getComponent: () => require("./play").default,
    icon: "guitar-acoustic",
    title: "PlayGuitar"
  },
  library: {
    getComponent: () => require("./library").default,
    icon: "music-clef-treble"
  },
  settings: {
    getComponent: () => require("./settings").default,
    icon: "music-rest-quarter"
  },
  guide: {
    getComponent: () => require("./guide").default,
    icon: "book-open-page-variant-outline",
    title: "GuideTitle"
  }
};

export default screens;
