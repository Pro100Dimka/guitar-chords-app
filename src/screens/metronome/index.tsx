import React, { useEffect, useRef, useState, type ReactNode } from "react";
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
const gold = "#E7CA78";
const colors = {
  background: "#240D08",
  brand: "#E7C466",
  dark: "#181408",
  divider: "#6E5B3C",
  menu: "#241A11",
  menuEdge: "#846A3B",
  outline: "#5A472E",
  panel: "#12110C",
  shadow: "#00000045",
  subdivision: "#866E3B",
  switchOff: "#62533C",
  switchThumb: "#FFF0BB",
  volumeThumb: "#F7E8B3",
  volumeTrack: "#716047",
  wave: "#DDB75A"
};
type Menu = "meter" | "division" | "sound";
const soundLabel = { click: "MetronomeClick", wood: "MetronomeWood" } as const;

function Setting({
  label,
  children,
  last
}: {
  label: string;
  children: ReactNode;
  last?: boolean;
}) {
  return (
    <View style={[styles.setting, last && styles.lastSetting]}>
      <Text style={styles.settingLabel} numberOfLines={1} adjustsFontSizeToFit>
        {label}
      </Text>
      {children}
    </View>
  );
}

function Toggle({
  label,
  value,
  onPress
}: {
  label: string;
  value: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: value }}
      onPress={onPress}
      hitSlop={6}
      style={[styles.toggle, value && styles.toggleOn]}
    >
      <View style={styles.thumb} />
    </Pressable>
  );
}

export default function Metronome() {
  const { t } = useTranslation();
  const navigation = useNavigation();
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
  const contentWidth = Math.min(445, width - insets.left - insets.right);
  const artHeight = Math.max(
    152,
    Math.min(contentWidth * 0.695, height - insets.top - insets.bottom - 495)
  );
  const artScale = artHeight / 625;

  useEffect(() => {
    if (!focused || menu === null) return;
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      setMenu(null);
      return true;
    });
    return () => back.remove();
  }, [focused, menu]);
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
    options: readonly MetronomeSettings[K][],
    caption: string,
    label: (option: MetronomeSettings[K]) => string,
    segmented = false
  ) {
    const open = menu?.key === key;
    return (
      <View style={[styles.dropdownAnchor, segmented && styles.segmentsAnchor]}>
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
                const roomBelow = height - insets.bottom - y - h;
                const menuHeight = (key === "sound" ? 2 : 4) * 36 + 10;
                setMenu({
                  key,
                  right: Math.max(8, width - x - w),
                  top:
                    roomBelow >= menuHeight + 3
                      ? y + h + 3
                      : Math.max(insets.top, y - menuHeight - 3)
                });
              });
          }}
          hitSlop={5}
          style={segmented ? styles.segments : styles.dropdownButton}
        >
          {segmented ? (
            options.map((option, index) => (
              <View
                key={option}
                style={[
                  styles.segment,
                  index > 0 && styles.segmentBorder,
                  settings[key] === option && styles.activeSegment
                ]}
              >
                <Text
                  style={[
                    styles.settingText,
                    settings[key] === option && styles.dark
                  ]}
                >
                  {label(option)}
                </Text>
              </View>
            ))
          ) : (
            <>
              <Text style={styles.settingText}>{label(settings[key])}</Text>
              <Icon
                name={open ? "chevron-up" : "chevron-down"}
                size={21}
                color={ink}
              />
            </>
          )}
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
    <View ref={root} collapsable={false} style={styles.root}>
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
            paddingTop: insets.top + 4,
            paddingBottom: insets.bottom + 8,
            paddingLeft: insets.left,
            paddingRight: insets.right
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
              navigation.goBack();
            }}
            style={[styles.panel, styles.header]}
          >
            <Icon name="chevron-left" size={22} color={ink} />
            <Text style={styles.headerLabel}>{t("guitar")}</Text>
          </Pressable>
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[styles.art, { height: artHeight }]}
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
              {([-1, 1] as const).map((direction) => {
                const disabled =
                  direction < 0
                    ? settings.bpm <= MIN_METRONOME_BPM
                    : settings.bpm >= MAX_METRONOME_BPM;
                return (
                  <Pressable
                    key={direction}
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
                      direction < 0 ? styles.minus : styles.plus,
                      disabled && styles.disabled
                    ]}
                  >
                    <Icon
                      name={direction < 0 ? "minus" : "plus"}
                      color={ink}
                      size={26}
                    />
                  </Pressable>
                );
              })}
              <Text style={styles.bpm} testID="metronome-bpm">
                {settings.bpm}
              </Text>
              <Text style={styles.unit}>BPM</Text>
            </View>
            <View
              style={[
                styles.beats,
                beats <= 4 && styles.wideBeats,
                beats > 7 && styles.denseBeats
              ]}
              accessibilityLabel={settings.meter}
            >
              {Array.from({ length: beats }, (_, beat) => {
                const selected = Math.floor(pulse / settings.division) === beat;
                const subdivision = pulse % settings.division;
                return (
                  <View
                    key={beat}
                    style={[
                      styles.beat,
                      beats > 7 && styles.denseBeat,
                      selected && styles.selectedBeat,
                      selected && subdivision !== 0 && styles.subBeat
                    ]}
                  >
                    <Text
                      style={[
                        styles.beatLabel,
                        beats > 7 && styles.denseBeatLabel,
                        selected && subdivision === 0 && styles.dark
                      ]}
                    >
                      {beat + 1}
                    </Text>
                  </View>
                );
              })}
            </View>
            <View style={styles.actions}>
              <Pressable
                style={[styles.action, styles.tap]}
                accessibilityRole="button"
                onPress={tapTempo}
              >
                <Icon name="gesture-tap" size={19} color={ink} />
                <Text
                  style={styles.tapLabel}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                >
                  {t("MetronomeTap")}
                </Text>
              </Pressable>
              <Pressable
                style={[styles.action, styles.start]}
                accessibilityRole="button"
                testID="metronome-start"
                onPress={() => setRunning((value) => !value)}
              >
                <Icon
                  name={running ? "stop" : "play"}
                  size={22}
                  color="#181408"
                />
                <Text
                  style={styles.startLabel}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                >
                  {t(running ? "MetronomeStop" : "MetronomeStart")}
                </Text>
              </Pressable>
            </View>
          </View>
          <View style={[styles.panel, styles.settings]}>
            <Setting label={t("MetronomeMeter")}>
              {dropdown("meter", meters, t("MetronomeMeter"), String)}
            </Setting>
            <Setting label={t("MetronomeDivision")}>
              {dropdown(
                "division",
                divisions,
                t("MetronomeDivision"),
                String,
                true
              )}
            </Setting>
            <Setting label={t("MetronomeAccent")}>
              <Toggle
                label={t("MetronomeAccent")}
                value={settings.accent}
                onPress={() => change({ accent: !settings.accent })}
              />
            </Setting>
            <Setting label={t("MetronomeSound")}>
              {dropdown("sound", sounds, t("MetronomeSound"), (sound) =>
                t(soundLabel[sound])
              )}
            </Setting>
            <Setting label={t("MetronomeVolume")}>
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
                    style={[styles.knob, { left: `${settings.volume * 100}%` }]}
                  />
                </View>
              </View>
            </Setting>
            <Setting label={t("MetronomeVibration")} last>
              <Toggle
                label={t("MetronomeVibration")}
                value={settings.vibration}
                onPress={() => change({ vibration: !settings.vibration })}
              />
            </Setting>
          </View>
          <View style={styles.brand} accessible accessibilityLabel="FreeTune">
            <Text style={styles.wordmark}>FreeTune</Text>
            <View style={styles.wave}>
              <View style={styles.waveLine} />
              {[3, 6, 4, 10, 7, 13, 20, 26, 18, 11, 16, 7, 10, 4, 6].map(
                (height, index) => (
                  <View key={index} style={[styles.waveBar, { height }]} />
                )
              )}
              <View style={styles.waveLine} />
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
            {menu.key === "division" && options("division", divisions, String)}
            {menu.key === "sound" &&
              options("sound", sounds, (sound) => t(soundLabel[sound]))}
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  scrollContent: { alignItems: "center" },
  content: { paddingHorizontal: 14 },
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
  art: { alignItems: "center", justifyContent: "center", marginVertical: 3 },
  cabinet: { width: "100%", height: "100%" },
  shadow: {
    position: "absolute",
    borderRadius: 20,
    backgroundColor: colors.shadow
  },
  controls: {
    height: 178,
    borderRadius: 25,
    paddingHorizontal: 13,
    paddingTop: 6,
    paddingBottom: 9
  },
  tempoRow: { height: 68, justifyContent: "center", alignItems: "center" },
  tempoButton: {
    position: "absolute",
    zIndex: 1,
    top: 6,
    width: 47,
    height: 47,
    borderRadius: 24,
    borderColor: ink,
    borderWidth: 1.25,
    alignItems: "center",
    justifyContent: "center"
  },
  minus: { left: "14%" },
  plus: { right: "14%" },
  disabled: { opacity: 0.4 },
  bpm: {
    color: ink,
    fontSize: 55,
    lineHeight: 60,
    fontWeight: "800",
    includeFontPadding: false
  },
  unit: {
    color: ink,
    fontSize: 15,
    lineHeight: 16,
    fontWeight: "700",
    includeFontPadding: false
  },
  beats: {
    height: 50,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 12
  },
  wideBeats: { gap: 25 },
  denseBeats: { gap: 4, flexWrap: "wrap", alignContent: "center" },
  beat: {
    width: 35,
    height: 35,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1.1,
    borderColor: gold
  },
  denseBeat: { width: 22, height: 24 },
  selectedBeat: { backgroundColor: gold },
  subBeat: { backgroundColor: colors.subdivision },
  beatLabel: {
    color: ink,
    fontSize: 19,
    fontWeight: "700",
    includeFontPadding: false
  },
  denseBeatLabel: { fontSize: 12 },
  dark: { color: colors.dark },
  actions: { flexDirection: "row", gap: 12, marginTop: 2 },
  action: {
    height: 41,
    borderRadius: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 8
  },
  tap: { flex: 17, borderColor: ink, borderWidth: 1.1 },
  start: { flex: 15.5, backgroundColor: gold },
  tapLabel: { color: ink, fontSize: 13, fontWeight: "600", flexShrink: 1 },
  startLabel: {
    color: colors.dark,
    fontSize: 17,
    fontWeight: "700",
    flexShrink: 1
  },
  settings: {
    zIndex: 2,
    marginTop: 6,
    borderRadius: 22,
    paddingHorizontal: 17,
    paddingVertical: 3
  },
  setting: {
    height: 34.5,
    borderBottomWidth: 0.6,
    borderBottomColor: colors.divider,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 7
  },
  lastSetting: { borderBottomWidth: 0 },
  settingLabel: { color: ink, fontSize: 14, flexShrink: 1 },
  settingText: { color: ink, fontSize: 14, fontWeight: "600" },
  dropdownAnchor: { position: "relative", alignItems: "flex-end" },
  segmentsAnchor: { width: "46%", maxWidth: 150 },
  dropdownButton: {
    flexDirection: "row",
    gap: 10,
    height: 32,
    alignItems: "center",
    justifyContent: "flex-end",
    minWidth: 72
  },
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
    flexDirection: "row",
    height: 24,
    borderWidth: 0.85,
    borderColor: gold,
    borderRadius: 12,
    overflow: "hidden"
  },
  segment: { flex: 1, alignItems: "center", justifyContent: "center" },
  segmentBorder: { borderLeftWidth: 0.6, borderLeftColor: gold },
  activeSegment: { backgroundColor: gold },
  toggle: {
    width: 44,
    height: 24,
    borderRadius: 12,
    backgroundColor: colors.switchOff,
    justifyContent: "center",
    padding: 2
  },
  toggleOn: { backgroundColor: gold, alignItems: "flex-end" },
  thumb: {
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: colors.switchThumb
  },
  volume: { width: "51%", maxWidth: 168, height: 32, justifyContent: "center" },
  rail: { height: 4.5, borderRadius: 3, backgroundColor: colors.volumeTrack },
  fill: { height: "100%", backgroundColor: gold, borderRadius: 3 },
  knob: {
    position: "absolute",
    marginLeft: -7.5,
    top: -5.25,
    width: 15,
    height: 15,
    borderRadius: 8,
    backgroundColor: colors.volumeThumb
  },
  brand: { alignItems: "center", marginTop: 9 },
  wordmark: {
    color: colors.brand,
    fontSize: 28,
    fontWeight: "700",
    includeFontPadding: false
  },
  wave: {
    flexDirection: "row",
    alignItems: "center",
    height: 24,
    gap: 1.55,
    marginTop: -2
  },
  waveLine: { width: 15, height: 0.85, backgroundColor: colors.wave },
  waveBar: { width: 1, borderRadius: 0.5, backgroundColor: colors.wave }
});
