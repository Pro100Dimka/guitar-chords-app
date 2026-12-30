import { finishPendingRecordingDeletions } from "./components/library-files";
import React, {
  FC,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import {
  ActivityIndicator,
  AccessibilityInfo,
  Animated,
  AppState,
  ImageBackground,
  Image,
  Platform,
  Pressable,
  StyleSheet,
  useAnimatedValue,
  useWindowDimensions,
  View
} from "react-native";
import Text from "./components/styled-text";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import {
  SafeAreaProvider,
  useSafeAreaInsets
} from "react-native-safe-area-context";
import { SystemBars } from "react-native-edge-to-edge";
import Router, { type RootStackParamList } from "./router";
import {
  pendingAnalysis,
  type PendingAnalysis
} from "./components/modal-analysis";
import { LocalSongChords } from "./screens/library/local-song-chords";
import { Sheet } from "./screens/song/tools";
import {
  pageBackground,
  pageBackgroundImageStyle
} from "./components/page-background";
import palette from "./theme/palette";
import { initLanguage, t } from "./locales";
import { initDatabase } from "./components/database";
import SplashScreen from "react-native-splash-screen";
import {
  ParamListBase,
  useNavigationContainerRef
} from "@react-navigation/native";
import { TunerReadyContext } from "./components/startup";
import { createRecognitionLinking } from "./components/song-autofill/links";
import {
  flushPreferences,
  loadPreferences,
  usePreferences
} from "./components/preferences";

const linking =
  Platform.OS === "android" || Platform.OS === "ios"
    ? createRecognitionLinking()
    : undefined;

function LaunchBrand({
  onLoad
}: {
  onLoad: (key: "mark" | "wordmark") => void;
}) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const scale = Math.max(
    0.1,
    Math.min(
      1,
      (width - insets.left - insets.right - 48) / 224,
      (height - insets.top - insets.bottom - 48) / 224
    )
  );
  // Match the native splash using visible pixel bounds, excluding alpha padding.
  const images = [
    {
      key: "mark" as const,
      source: require("../assets/images/splash-pick.webp"),
      sourceWidth: 1254,
      sourceHeight: 1254,
      x: 0,
      y: 12,
      cropWidth: 1230,
      height: 148.3,
      gap: 0
    },
    {
      key: "wordmark" as const,
      source: require("../assets/images/splash-wordmark.webp"),
      sourceWidth: 840,
      sourceHeight: 240,
      x: 137,
      y: 59,
      cropWidth: 565,
      height: 31.2,
      gap: 24
    }
  ];
  return (
    <View
      style={[
        styles.launchBrand,
        {
          transform: [
            {
              translateX: (510 - 941 / 2) * Math.max(width / 941, height / 1672)
            }
          ]
        }
      ]}
    >
      {images.map((item) => {
        const imageScale = (152 * scale) / item.cropWidth;
        return (
          <View
            key={item.key}
            style={[
              styles.brandCrop,
              {
                width: 152 * scale,
                height: item.height * scale,
                marginTop: item.gap * scale
              }
            ]}
          >
            <Image
              source={item.source}
              style={[
                styles.brandImage,
                {
                  width: item.sourceWidth * imageScale,
                  height: item.sourceHeight * imageScale,
                  left: -item.x * imageScale,
                  top: -item.y * imageScale
                }
              ]}
              resizeMode="stretch"
              onLoadEnd={() => onLoad(item.key)}
            />
          </View>
        );
      })}
    </View>
  );
}

const App: FC = () => {
  const saveError = usePreferences((state) => state.saveError);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const navigation = useNavigationContainerRef<ParamListBase>();
  const [waitForTuner, setWaitForTuner] = useState(false);
  const [tunerReady, setTunerReady] = useState(false);
  const markTunerReady = useCallback(() => setTunerReady(true), []);
  const [resume, setResume] = useState<PendingAnalysis>();
  const [recovered, setRecovered] =
    useState<RootStackParamList["createSong"]>();
  const [navigationReady, setNavigationReady] = useState(false);
  const [launching, setLaunching] = useState(true);
  const [launchExpired, setLaunchExpired] = useState(false);
  const [artReady, setArtReady] = useState(false);
  // MainActivity already holds the full native splash until hide(), with
  // its own exit fade. Don't decode a second copy underneath that window.
  const nativeSplash = Platform.OS === "android";
  const pendingArt = useRef({
    background: true,
    dawn: !nativeSplash,
    mark: !nativeSplash,
    wordmark: !nativeSplash
  });
  const markArtReady = useCallback((key: keyof typeof pendingArt.current) => {
    const pending = pendingArt.current;
    if (!pending[key]) return;
    pending[key] = false;
    if (!Object.values(pending).some(Boolean)) setArtReady(true);
  }, []);
  const canReveal =
    launchExpired ||
    (artReady &&
      (failed || (ready && navigationReady && (!waitForTuner || tunerReady))));
  const launchOpacity = useAnimatedValue(1);
  const reduceLaunchMotion = useRef(true);
  useEffect(() => {
    if (nativeSplash) return;
    void AccessibilityInfo.isReduceMotionEnabled().then(
      (reduce) => {
        reduceLaunchMotion.current = reduce;
      },
      () => {}
    );
  }, [nativeSplash]);
  useEffect(() => {
    let active = true;
    const init = async () => {
      try {
        await initDatabase();
        // The settings reads are independent after migrations. Let both settle
        // before exposing Retry so a new attempt cannot overlap the previous one.
        const startup = await Promise.allSettled([
          initLanguage(),
          loadPreferences()
        ]);
        const failure = startup.find((result) => result.status === "rejected");
        if (failure?.status === "rejected") throw failure.reason;
        void finishPendingRecordingDeletions().catch((error) =>
          console.error("Recording cleanup pending:", error)
        );
        if (active) setReady(true);
      } catch (error) {
        console.error("Application initialization failed:", error);
        if (active) setFailed(true);
      }
    };
    void init();
    return () => {
      active = false;
    };
  }, [attempt]);
  useEffect(() => {
    // Never persist the empty startup store over unread or damaged data.
    if (!ready) return;
    let active = AppState.currentState === "active";
    let backgroundSave: Promise<void> | undefined;
    const subscription = AppState.addEventListener("change", (state) => {
      active = state === "active";
      if (!active) {
        const save = flushPreferences();
        if (backgroundSave === save) return;
        backgroundSave = save;
        void save.then(() => {
          if (backgroundSave !== save) return;
          backgroundSave = undefined;
          if (active && usePreferences.getState().saveError)
            void flushPreferences();
        });
      } else if (!backgroundSave && usePreferences.getState().saveError) {
        void flushPreferences();
      }
    });
    return () => {
      backgroundSave = undefined;
      subscription.remove();
    };
  }, [ready]);
  useEffect(() => {
    if (!launching) return;
    // Let the in-app loading state appear even if initialization stalls.
    const timeout = setTimeout(() => setLaunchExpired(true), 10000);
    return () => clearTimeout(timeout);
  }, [launching]);
  useEffect(() => {
    if (!launching || !canReveal) return;
    let active = true;
    let animation: Animated.CompositeAnimation | undefined;
    const frame = requestAnimationFrame(() => {
      if (nativeSplash) {
        SplashScreen.hide();
        setLaunching(false);
        return;
      }
      animation = Animated.timing(launchOpacity, {
        toValue: 0,
        duration: reduceLaunchMotion.current ? 0 : 150,
        useNativeDriver: true
      });
      animation.start(({ finished }) => {
        if (finished && active) setLaunching(false);
      });
    });
    return () => {
      active = false;
      cancelAnimationFrame(frame);
      animation?.stop();
    };
  }, [canReveal, launching, launchOpacity, nativeSplash]);

  // Keep Play Billing off the first Android frame. Still mount on every
  // successful launch so pending purchases recover without opening Settings.
  const startSupport = ready && (Platform.OS !== "android" || !launching);
  const support = useMemo(() => {
    if (!startSupport) return null;
    const Support: typeof import("./components/support").default =
      require("./components/support").default;
    return <Support />;
  }, [startSupport]);

  // Keep splash progress and dismissal local to the overlay.
  const main = useMemo(
    () =>
      ready && (
        <>
          <Router
            ref={navigation}
            onReady={() => {
              setWaitForTuner(
                navigation.current?.getCurrentRoute()?.name === "tuner"
              );
              setNavigationReady(true);
              void pendingAnalysis().then(setResume);
            }}
            fallback={<View style={styles.flex} />}
            linking={linking}
          />
        </>
      ),
    [navigation, ready]
  );

  return (
    <SafeAreaProvider>
      <SystemBars style="light" />
      <GestureHandlerRootView style={styles.flex}>
        <TunerReadyContext.Provider value={markTunerReady}>
          <ImageBackground
            source={pageBackground}
            style={[styles.flex, styles.background]}
            imageStyle={pageBackgroundImageStyle}
            resizeMode="stretch"
            onLoadEnd={() => markArtReady("background")}
          >
            <View style={styles.overlay} />
            {failed && (
              <View style={styles.status}>
                <Text style={styles.statusText}>{t("ErrorStartingApp")}</Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    setFailed(false);
                    setAttempt((value) => value + 1);
                  }}
                >
                  <Text style={styles.statusText}>{t("Retry")}</Text>
                </Pressable>
              </View>
            )}
            {!ready && !failed && (
              <ActivityIndicator
                style={styles.status}
                color={palette.colors.white}
              />
            )}
            {support}
            {main}
            {!launching && (resume || recovered) && (
              <Sheet
                visible={!!resume}
                compact
                title={t("LocalChordsTitle")}
                onClose={() => setResume(undefined)}
                onDismiss={() => {
                  if (recovered) navigation.navigate("createSong", recovered);
                  setRecovered(undefined);
                }}
              >
                {resume && (
                  <LocalSongChords
                    resume={resume}
                    onEdit={(draft, notice) => {
                      setResume(undefined);
                      if (Platform.OS === "ios")
                        setRecovered({ draft, notice });
                      else navigation.navigate("createSong", { draft, notice });
                    }}
                  />
                )}
              </Sheet>
            )}
            {ready && saveError && (
              <Pressable
                onPress={() => flushPreferences(true)}
                style={styles.saveError}
              >
                <Text style={styles.statusText}>
                  {t("PreferencesSaveError")}
                </Text>
              </Pressable>
            )}
          </ImageBackground>
          {!nativeSplash && launching && (
            <Animated.View style={[styles.launch, { opacity: launchOpacity }]}>
              <ImageBackground
                source={require("../assets/images/screen-background/splash-premium.webp")}
                style={styles.launchArt}
                resizeMode="cover"
                onLoadEnd={() => markArtReady("dawn")}
              >
                <View style={styles.launchShade} />
                <LaunchBrand onLoad={markArtReady} />
              </ImageBackground>
            </Animated.View>
          )}
        </TunerReadyContext.Provider>
      </GestureHandlerRootView>
    </SafeAreaProvider>
  );
};

const styles = StyleSheet.create({
  brandCrop: { overflow: "hidden" },
  brandImage: { position: "absolute" },
  background: { overflow: "hidden" },
  launch: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: palette.splash.background
  },
  launchArt: { flex: 1, alignItems: "center", justifyContent: "center" },
  launchShade: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: palette.splash.shade
  },
  launchBrand: {
    flex: 1,
    alignSelf: "stretch",
    alignItems: "center",
    justifyContent: "center"
  },
  saveError: { backgroundColor: palette.chromatic.panel },
  status: { flex: 1, alignItems: "center", justifyContent: "center", gap: 16 },
  statusText: { color: palette.colors.white, textAlign: "center", padding: 16 },
  flex: { flex: 1 },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: palette.colors.transparent
  }
});

export default App;
