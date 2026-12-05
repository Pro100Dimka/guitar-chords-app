import React, { useEffect, useRef, useState } from "react";
import {
  Animated,
  BackHandler,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions
} from "react-native";
import { useIsFocused, useNavigation } from "@react-navigation/native";
import type { BottomTabNavigationProp } from "@react-navigation/bottom-tabs";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTranslation } from "react-i18next";
import Icon from "react-native-vector-icons/MaterialCommunityIcons";
import Svg, { Defs, RadialGradient, Rect, Stop } from "react-native-svg";
import Text from "../../components/styled-text";
import { usePreferences } from "../../components/preferences";
import {
  clampBpm,
  divisions,
  meters,
  sounds,
  MIN_METRONOME_BPM,
  MAX_METRONOME_BPM,
  type MetronomeSettings
} from "../../components/metronome-settings";
import { metronomeNow, useMetronome } from "./use-metronome";

const ink = "#F3E1AC";
const gold = "#FFC35A";
const colors = {
  background: "#240D08",
  dark: "#181408",
  menu: "#241A11",
  menuEdge: "#846A3B",
  outline: "#5A472E",
  panel: "#12110C",
  shadow: "#00000045",
  subdivision: "#866E3B",
  volumeThumb: "#F7E8B3",
  volumeTrack: "#716047"
};
type Menu = "meter" | "sound";
const soundLabel = {
  click: "MetronomeClick",
  wood: "MetronomeWood",
  electric: "MetronomeElectric"
} as const;

export default function Metronome() {
  const { t } = useTranslation();
  const navigation =
    useNavigation<BottomTabNavigationProp<{ play: undefined }>>();
  const focused = useIsFocused();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const settings = usePreferences((state) => state.metronome);
  const { running, setRunning, pulse, beats, swing } = useMetronome(settings);
  const root = useRef<View>(null);
  const anchors = useRef<Partial<Record<Menu, View | null>>>({});
  const [menu, setMenu] = useState<{
    key: Menu;
    top: number;
    right: number;
  } | null>(null);
  const [dragging, setDragging] = useState(false);
  const volumeTrack = useRef({ width: 0, origin: 0 });
  const taps = useRef<number[]>([]);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [artSize, setArtSize] = useState({ width: 0, height: 0 });
  const contentWidth = Math.min(
    445,
    viewport.width || width - insets.left - insets.right
  );
  const artScale = Math.min(artSize.width / 529, artSize.height / 625);
  const artHeight = 625 * artScale;

  useEffect(() => {
    if (!focused) return;
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      if (menu) setMenu(null);
      else {
        setRunning(false);
        navigation.navigate("play");
      }
      return true;
    });
    return () => back.remove();
  }, [focused, menu, navigation, setRunning]);
  useEffect(() => setMenu(null), [width, height, focused]);

  function change(patch: Partial<MetronomeSettings>) {
    const store = usePreferences.getState();
    store.update({ metronome: { ...store.metronome, ...patch } });
  }

  function tapTempo() {
    const now = metronomeNow();
    const previous = taps.current.at(-1);
    if (previous !== undefined && now - previous < 110) return;
    if (previous === undefined || now - previous > 2200) taps.current = [now];
    else taps.current = [...taps.current.slice(-4), now];
    if (taps.current.length > 1) {
      const average = (now - taps.current[0]) / (taps.current.length - 1);
      change({ bpm: clampBpm(60_000 / average) });
    }
  }

  function changeVolume(pageX: number) {
    const { width: trackWidth, origin } = volumeTrack.current;
    if (trackWidth > 0) {
      change({
        volume:
          Math.round(
            100 * Math.min(1, Math.max(0, (pageX - origin) / trackWidth))
          ) / 100
      });
    }
  }

  function dropdown<K extends Menu>(
    key: K,
    caption: string,
    label: (option: MetronomeSettings[K]) => string
  ) {
    const open = menu?.key === key;
    return (
      <View style={key === "meter" ? styles.meterAnchor : styles.soundAnchor}>
        <Pressable
          ref={(view) => {
            anchors.current[key] = view;
          }}
          accessibilityRole="button"
          accessibilityLabel={caption}
          accessibilityValue={{ text: label(settings[key]) }}
          accessibilityState={{ expanded: open }}
          onPress={() => {
            const container = root.current;
            if (open) setMenu(null);
            else if (container)
              anchors.current[key]?.measureLayout(container, (x, y, w, h) => {
                const roomBelow = viewport.height - y - h;
                const menuHeight =
                  (key === "sound" ? sounds.length : 4) * 36 + 10;
                setMenu({
                  key,
                  right: Math.max(
                    8,
                    viewport.width -
                      x -
                      Math.max(w, key === "meter" ? 172 : 125)
                  ),
                  top:
                    roomBelow >= menuHeight + 3
                      ? y + h + 3
                      : Math.max(insets.top, y - menuHeight - 3)
                });
              });
          }}
          style={[styles.outlined, styles.dropdownButton]}
        >
          <Text
            style={styles.settingText}
            numberOfLines={1}
            adjustsFontSizeToFit
          >
            {label(settings[key])}
          </Text>
          <Icon
            name={open ? "chevron-up" : "chevron-down"}
            size={17}
            color={ink}
          />
        </Pressable>
      </View>
    );
  }
  function options<K extends Menu>(
    key: K,
    values: readonly MetronomeSettings[K][],
    label: (option: MetronomeSettings[K]) => string
  ) {
    return values.map((option) => (
      <Pressable
        key={option}
        accessibilityRole="button"
        accessibilityState={{ selected: settings[key] === option }}
        style={[
          styles.option,
          settings[key] === option && styles.selectedOption
        ]}
        onPress={() => {
          change({ [key]: option });
          setMenu(null);
        }}
      >
        <Text
          style={[styles.settingText, settings[key] === option && styles.dark]}
        >
          {label(option)}
        </Text>
      </Pressable>
    ));
  }

  return (
    <View
      ref={root}
      collapsable={false}
      style={styles.root}
      onLayout={({ nativeEvent: { layout } }) =>
        setViewport({ width: layout.width, height: layout.height })
      }
    >
      <Svg
        style={StyleSheet.absoluteFill}
        width="100%"
        height="100%"
        pointerEvents="none"
      >
        <Defs>
          <RadialGradient id="metronome-bg" cx="49%" cy="35%" rx="85%" ry="85%">
            <Stop offset="0" stopColor="#3B180F" />
            <Stop offset="55%" stopColor="#240D08" />
            <Stop offset="1" stopColor="#0C0806" />
          </RadialGradient>
        </Defs>
        <Rect width="100%" height="100%" fill="url(#metronome-bg)" />
      </Svg>
      <ScrollView
        contentContainerStyle={[
          styles.scrollContent,
          {
            paddingTop: insets.top + 4
          }
        ]}
        scrollEnabled={!dragging}
        bounces={false}
        showsVerticalScrollIndicator={false}
      >
        <View style={[styles.content, { width: contentWidth }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("guitar")}
            onPress={() => {
              setRunning(false);
              navigation.navigate("play");
            }}
            style={[styles.panel, styles.header]}
          >
            <Icon name="chevron-left" size={22} color={ink} />
            <Text style={styles.headerLabel}>{t("guitar")}</Text>
          </Pressable>
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={styles.art}
            onLayout={({ nativeEvent: { layout } }) => {
              setArtSize((size) =>
                size.width === layout.width && size.height === layout.height
                  ? size
                  : { width: layout.width, height: layout.height }
              );
            }}
          >
            <View style={{ width: 529 * artScale, height: artHeight }}>
              <View
                style={[
                  styles.shadow,
                  {
                    left: 15 * artScale,
                    right: 15 * artScale,
                    bottom: 2 * artScale,
                    height: 17 * artScale
                  }
                ]}
              />
              <Image
                source={require("../../../assets/metronome/cabinet.png")}
                style={styles.cabinet}
              />
              <Animated.Image
                source={require("../../../assets/metronome/pendulum.png")}
                style={[
                  styles.pendulum,
                  {
                    left: 269 * artScale,
                    top: 107 * artScale,
                    width: 120 * artScale,
                    height: 393 * artScale,
                    transformOrigin: [10 * artScale, 390 * artScale, 0],
                    transform: [
                      {
                        rotate: swing.interpolate({
                          inputRange: [0, 1],
                          outputRange: ["0deg", "-28deg"]
                        })
                      }
                    ]
                  }
                ]}
              />
            </View>
          </View>
          <View style={[styles.panel, styles.controls]}>
            <View style={styles.tempoRow}>
              <View style={[styles.outlined, styles.tempoGroup]}>
                {([-1, 1] as const).map((direction) => {
                  const disabled =
                    direction < 0
                      ? settings.bpm <= MIN_METRONOME_BPM
                      : settings.bpm >= MAX_METRONOME_BPM;
                  return (
                    <React.Fragment key={direction}>
                      {direction === 1 && (
                        <View style={styles.tempoValue}>
                          <Text
                            style={styles.bpm}
                            testID="metronome-bpm"
                            numberOfLines={1}
                            adjustsFontSizeToFit
                          >
                            {settings.bpm}
                          </Text>
                          <Text style={styles.unit}>BPM</Text>
                        </View>
                      )}
                      <Pressable
                        accessibilityRole="button"
                        disabled={disabled}
                        accessibilityLabel={t(
                          direction < 0 ? "MetronomeSlower" : "MetronomeFaster"
                        )}
                        onPress={() => {
                          taps.current = [];
                          const bpm = usePreferences.getState().metronome.bpm;
                          change({ bpm: clampBpm(bpm + direction) });
                        }}
                        style={[
                          styles.tempoButton,
                          disabled && styles.disabled
                        ]}
                      >
                        <Icon
                          name={direction < 0 ? "minus" : "plus"}
                          color={ink}
                          size={23}
                        />
                      </Pressable>
                    </React.Fragment>
                  );
                })}
              </View>
              <Pressable
                style={[styles.outlined, styles.transportButton]}
                accessibilityRole="button"
                accessibilityLabel={t("MetronomeTap")}
                onPress={tapTempo}
              >
                <Icon name="gesture-tap" size={30} color={ink} />
              </Pressable>
              <Pressable
                style={[styles.transportButton, styles.start]}
                accessibilityRole="button"
                accessibilityLabel={t(
                  running ? "MetronomeStop" : "MetronomeStart"
                )}
                testID="metronome-start"
                onPress={() => setRunning((value) => !value)}
              >
                <Icon
                  name={running ? "stop" : "play"}
                  size={34}
                  color={colors.dark}
                />
              </Pressable>
            </View>

            <View style={styles.controlRow}>
              {dropdown("meter", t("MetronomeMeter"), String)}
              <View
                style={[styles.beats, beats > 4 && styles.denseBeats]}
                accessibilityLabel={settings.meter}
              >
                {Array.from({ length: beats }, (_, beat) => {
                  const selected =
                    Math.floor(pulse / settings.division) === beat;
                  const subdivision = pulse % settings.division;
                  return (
                    <View
                      key={beat}
                      style={[
                        styles.beat,
                        beats > 4 && styles.denseBeat,
                        beats <= 4 && contentWidth < 365 && styles.compactBeat,
                        selected && styles.selectedBeat,
                        selected && subdivision !== 0 && styles.subBeat
                      ]}
                    >
                      <Text
                        style={[
                          styles.beatLabel,
                          beats > 4 && styles.denseBeatLabel,
                          selected && subdivision === 0 && styles.dark
                        ]}
                      >
                        {beat + 1}
                      </Text>
                    </View>
                  );
                })}
              </View>
              <Pressable
                accessibilityRole="switch"
                accessibilityLabel={t("MetronomeAccent")}
                accessibilityState={{ checked: settings.accent }}
                style={[styles.outlined, styles.accent]}
                onPress={() => change({ accent: !settings.accent })}
              >
                <Text
                  style={styles.settingText}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                >
                  {t("MetronomeAccentShort")}
                </Text>
                <Icon
                  name={settings.accent ? "check" : "minus"}
                  size={19}
                  color={settings.accent ? ink : colors.outline}
                />
              </Pressable>
            </View>

            <View style={styles.controlRow}>
              <Text
                style={[styles.settingText, styles.divisionLabel]}
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                {t("MetronomeDivision")}
              </Text>
              <View
                style={[styles.outlined, styles.segments]}
                accessibilityRole="radiogroup"
                accessibilityLabel={t("MetronomeDivision")}
              >
                {divisions.map((division, index) => {
                  const selected = settings.division === division;
                  return (
                    <Pressable
                      key={division}
                      accessibilityRole="radio"
                      accessibilityState={{ checked: selected }}
                      accessibilityLabel={`${t("MetronomeDivision")}, ${division}`}
                      style={[
                        styles.segment,
                        index > 0 && styles.segmentBorder,
                        selected && styles.activeSegment
                      ]}
                      onPress={() => change({ division })}
                    >
                      <Text
                        style={[styles.segmentText, selected && styles.dark]}
                      >
                        {division}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={styles.controlRow}>
              {dropdown("sound", t("MetronomeSound"), (sound) =>
                t(soundLabel[sound])
              )}
              <View style={styles.volumeGroup}>
                <Icon
                  name={settings.volume ? "volume-high" : "volume-off"}
                  size={24}
                  color={ink}
                />
                <View
                  style={styles.volume}
                  accessible
                  accessibilityRole="adjustable"
                  accessibilityLabel={t("MetronomeVolume")}
                  accessibilityValue={{
                    min: 0,
                    max: 100,
                    now: Math.round(settings.volume * 100)
                  }}
                  accessibilityActions={[
                    { name: "increment" },
                    { name: "decrement" }
                  ]}
                  onAccessibilityAction={({ nativeEvent }) =>
                    change({
                      volume: Math.min(
                        1,
                        Math.max(
                          0,
                          settings.volume +
                            (nativeEvent.actionName === "increment"
                              ? 0.05
                              : -0.05)
                        )
                      )
                    })
                  }
                  onLayout={({ nativeEvent }) => {
                    volumeTrack.current.width = nativeEvent.layout.width;
                  }}
                  onStartShouldSetResponder={() => true}
                  onResponderGrant={({ nativeEvent }) => {
                    volumeTrack.current.origin =
                      nativeEvent.pageX - nativeEvent.locationX;
                    setDragging(true);
                    changeVolume(nativeEvent.pageX);
                  }}
                  onResponderMove={({ nativeEvent }) =>
                    changeVolume(nativeEvent.pageX)
                  }
                  onResponderRelease={() => setDragging(false)}
                  onResponderTerminate={() => setDragging(false)}
                >
                  <View style={styles.rail} pointerEvents="none">
                    <View
                      style={[
                        styles.fill,
                        { width: `${settings.volume * 100}%` }
                      ]}
                    />
                    <View
                      style={[
                        styles.knob,
                        { left: `${settings.volume * 100}%` }
                      ]}
                    />
                  </View>
                </View>
              </View>
              <Pressable
                accessibilityRole="switch"
                accessibilityLabel={t("MetronomeVibration")}
                accessibilityState={{ checked: settings.vibration }}
                onPress={() => change({ vibration: !settings.vibration })}
                style={[
                  styles.outlined,
                  styles.vibration,
                  settings.vibration && styles.activeVibration
                ]}
              >
                <Icon
                  name={settings.vibration ? "vibrate" : "vibrate-off"}
                  size={27}
                  color={settings.vibration ? colors.dark : ink}
                />
              </Pressable>
            </View>
          </View>
        </View>
      </ScrollView>
      {menu && (
        <View style={StyleSheet.absoluteFill} accessibilityViewIsModal>
          <Pressable
            style={StyleSheet.absoluteFill}
            accessible={false}
            onPress={() => setMenu(null)}
          />
          <View
            style={[
              styles.dropdown,
              { top: menu.top, right: menu.right },
              menu.key === "meter" && styles.meterDropdown
            ]}
          >
            {menu.key === "meter" && options("meter", meters, String)}
            {menu.key === "sound" &&
              options("sound", sounds, (sound) => t(soundLabel[sound]))}
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  scrollContent: { alignItems: "center", flexGrow: 1, paddingBottom: 8 },
  content: { paddingHorizontal: 14, flexGrow: 1 },
  pendulum: { position: "absolute" },
  root: { flex: 1, backgroundColor: colors.background },
  panel: {
    backgroundColor: colors.panel,
    borderColor: colors.outline,
    borderWidth: 0.8
  },
  header: {
    height: 40,
    borderRadius: 20,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 5
  },
  headerLabel: { color: ink, fontSize: 19, fontWeight: "600" },
  art: {
    flexGrow: 1,
    flexBasis: 114,
    alignItems: "center",
    justifyContent: "center",
    marginVertical: 4
  },
  cabinet: { width: "100%", height: "100%" },
  shadow: {
    position: "absolute",
    borderRadius: 20,
    backgroundColor: colors.shadow
  },
  controls: { borderRadius: 20, padding: 9, gap: 10 },
  outlined: { borderWidth: 1.15, borderColor: ink, borderRadius: 12 },
  tempoRow: { flexDirection: "row", gap: 8, height: 53 },
  tempoGroup: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 8,
    gap: 4
  },
  tempoButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderColor: ink,
    borderWidth: 1.15,
    alignItems: "center",
    justifyContent: "center"
  },
  tempoValue: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4
  },
  disabled: { opacity: 0.4 },
  bpm: {
    color: ink,
    fontSize: 33,
    fontWeight: "800",
    includeFontPadding: false,
    flexShrink: 1
  },
  unit: {
    color: ink,
    fontSize: 13,
    fontWeight: "600",
    includeFontPadding: false
  },
  transportButton: {
    width: "16%",
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    minWidth: 44
  },
  start: { backgroundColor: gold },
  controlRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    minHeight: 38
  },
  meterAnchor: { width: "25%", minWidth: 61 },
  soundAnchor: { width: "30%", minWidth: 77 },
  dropdownButton: {
    minHeight: 38,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 9,
    gap: 3
  },
  accent: {
    width: "27%",
    minHeight: 38,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    paddingHorizontal: 5
  },
  beats: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    flexWrap: "wrap",
    gap: 5
  },
  denseBeats: { gap: 3 },
  beat: {
    width: 28,
    height: 28,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1.15,
    borderColor: gold
  },
  denseBeat: { width: 19, height: 19 },
  compactBeat: { width: 23, height: 23 },
  selectedBeat: { backgroundColor: gold },
  subBeat: { backgroundColor: colors.subdivision },
  beatLabel: {
    color: ink,
    fontSize: 15,
    fontWeight: "700",
    includeFontPadding: false
  },
  denseBeatLabel: { fontSize: 10 },
  settingText: { color: ink, fontSize: 15, fontWeight: "600", flexShrink: 1 },
  divisionLabel: { flex: 1.35, paddingLeft: 3 },
  dark: { color: colors.dark },
  dropdown: {
    position: "absolute",
    minWidth: 125,
    padding: 4,
    zIndex: 5,
    elevation: 8,
    backgroundColor: colors.menu,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.menuEdge
  },
  meterDropdown: { width: 172, flexDirection: "row", flexWrap: "wrap" },
  option: {
    flexGrow: 1,
    minWidth: 75,
    minHeight: 36,
    paddingHorizontal: 10,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 8
  },
  selectedOption: { backgroundColor: gold },
  segments: {
    width: "63%",
    flexDirection: "row",
    height: 38,
    overflow: "hidden"
  },
  segment: { flex: 1, alignItems: "center", justifyContent: "center" },
  segmentText: { color: ink, fontSize: 18, fontWeight: "700" },
  segmentBorder: { borderLeftWidth: 0.85, borderLeftColor: gold },
  activeSegment: { backgroundColor: gold },
  volumeGroup: { flex: 1, flexDirection: "row", alignItems: "center", gap: 9 },
  volume: {
    flex: 1,
    height: 38,
    justifyContent: "center",
    marginHorizontal: 6
  },
  rail: { height: 5, borderRadius: 3, backgroundColor: colors.volumeTrack },
  fill: { height: "100%", backgroundColor: gold, borderRadius: 3 },
  knob: {
    position: "absolute",
    marginLeft: -7.5,
    top: -5,
    width: 15,
    height: 15,
    borderRadius: 8,
    backgroundColor: colors.volumeThumb
  },
  vibration: {
    width: 46,
    height: 42,
    alignItems: "center",
    justifyContent: "center"
  },
  activeVibration: { backgroundColor: gold, borderColor: gold }
});
