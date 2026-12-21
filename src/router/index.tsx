import type { LocalLyricsError } from "../components/local-song-chords";
import { songRecognitionAvailable } from "../components/song-autofill/recognition";
// src/router/index.tsx
import { createStaticNavigation, RouteProp } from "@react-navigation/native";
import {
  createNativeStackNavigator,
  NativeStackNavigationOptions,
  NativeStackNavigationProp
} from "@react-navigation/native-stack";
import Tabs from "./tabs";
import palette from "../theme/palette";
import type { FormValues } from "@/screens/create-song-chords";
import Header from "@/components/header";
import type { PlayTabParams } from "../screens/play/use-tablature-session";

export type RootStackParamList = {
  Tabs: { screen: string; id?: string; params?: PlayTabParams };
  Song: { id: string; recordings?: boolean } | undefined;
  GuideArticle: { id: string };
  createSong:
    | {
        example?: boolean;
        draft?: Partial<FormValues>;
        notice?:
          | "AddSongLyricsNotice"
          | "AddSongChordsNotice"
          | "AddSongNoLyrics"
          | "AddSongLyricsUnavailable"
          | LocalLyricsError;
      }
    | undefined;
  recognizeSong: {
    mode: "auto" | "mic" | "playback" | "result";
    fromLibrary?: boolean;
    autoStart?: boolean;
    requestId?: string;
  };
};
export type NavigationProp = NativeStackNavigationProp<
  RootStackParamList,
  keyof RootStackParamList
>;
export type ScreenRouteProp = RouteProp<
  RootStackParamList,
  keyof RootStackParamList
>;
declare global {
  namespace ReactNavigation {
    interface RootParamList extends RootStackParamList {}
  }
}

const guideOptions: NativeStackNavigationOptions = {
  header: ({ navigation }) => (
    <Header
      titleKey="GuideTitle"
      icon="book-open-page-variant-outline"
      showBack
      onBack={() => {
        if (!navigation.isFocused()) return;
        if (navigation.canGoBack()) navigation.goBack();
        else navigation.replace("Tabs", { screen: "guide" });
      }}
      glass
    />
  ),
  contentStyle: { backgroundColor: palette.colors.transparent }
};

const RootStack = createNativeStackNavigator({
  initialRouteName: "Tabs",
  screenOptions: { animation: "none" },
  screens: {
    GuideArticle: {
      get screen(): typeof import("../screens/guide").GuideArticle {
        return require("../screens/guide").GuideArticle;
      },
      options: guideOptions
    },
    Tabs: {
      screen: Tabs,
      options: {
        animationTypeForReplace: "pop",
        headerShown: false,
        contentStyle: { backgroundColor: palette.colors.transparent }
      }
    },
    Song: {
      get screen(): typeof import("../screens/song").default {
        return require("../screens/song").default;
      },
      options: {
        animationTypeForReplace: "pop",
        headerShown: false,
        contentStyle: { backgroundColor: palette.colors.transparent }
      }
    },
    recognizeSong: {
      if: songRecognitionAvailable,
      get screen(): typeof import("../screens/recognize-song").default {
        return require("../screens/recognize-song").default;
      },
      linking: {
        path: "recognize/:mode",
        parse: { autoStart: (value: string) => value === "true" }
      },
      options: {
        header: () => (
          <Header
            titleKey="AddSongTitle"
            icon="music-note-plus"
            showBack
            glass
          />
        ),
        contentStyle: { backgroundColor: palette.colors.transparent }
      }
    },
    createSong: {
      get screen(): typeof import("../screens/create-song-chords").default {
        return require("../screens/create-song-chords").default;
      },
      options: {
        header: () => (
          <Header titleKey="NewSong" icon="music-note-plus" showBack glass />
        ),
        animationTypeForReplace: "pop",
        headerShown: true,
        contentStyle: { backgroundColor: palette.colors.transparent }
      }
    }
  }
});

export default createStaticNavigation(RootStack);
