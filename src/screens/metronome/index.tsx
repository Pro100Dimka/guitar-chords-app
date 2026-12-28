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
import Svg, {
  Defs,
  Path,
  Line,
  LinearGradient,
  RadialGradient,
  Rect,
  Stop,
  Text as SvgText
} from "react-native-svg";
import { ValueWheel } from "../../components/value-wheel";
import Text from "../../components/styled-text";
import { usePreferences } from "../../components/preferences";
import {
  clampBpm,
  divisions,
  drumGrooves,
  metronomeAccentBeats,
  meters,
  sounds,
  MIN_METRONOME_BPM,
  MAX_METRONOME_BPM,
  type MetronomeSettings
} from "../../components/metronome-settings";
import { useMetronome } from "./use-metronome";
import { tempoAtWeight, tempoMarks, weightPosition } from "./pendulum-scale";
import { DrumGroovePattern, DrumKit } from "./drum-kit";

const ink = "#F3E1AC";
const gold = "#FFC35A";
const cabinetCenter = 529 / 2;
// A half-cycle per beat, with a center crossing on the click.
const swingPhases = Array.from({ length: 33 }, (_, step) => step / 16);
const swingAngles = swingPhases.map(
  (phase) => `${(10 * Math.sin(Math.PI * phase)).toFixed(3)}deg`
);
const colors = {
  background: "#240D08",
  dark: "#181408",
  beatFlash: "#FFFFFF",
  menu: "#241A11",
  menuEdge: "#846A3B",
  outline: "#5A472E",
  panel: "#12110C",
  translucentPanel: "#12110C80",
  volumeThumb: "#F7E8B3",
  volumeTrack: "#716047"
};
type Menu = "meter" | "sound" | "groove";
const soundLabel = {
  click: "MetronomeClick",
  wood: "MetronomeWood",
  electric: "MetronomeElectric",
  drums: "MetronomeDrums"
} as const;
const grooveLabels = {
  original: "MetronomeOriginalGroove",
  "1": "MetronomeGrooveCymbalPulse",
  "2": "MetronomeGrooveBrokenBeat",
  "3": "MetronomeGrooveFullDrive",
  "4": "MetronomeGrooveKickDrive"
} as const;

export default function Metronome() {
  const { t } = useTranslation();
  const navigation =
    useNavigation<BottomTabNavigationProp<{ play: undefined }>>();
  const focused = useIsFocused();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  // The guitar shares this tempo. Ignore wheel steps while this tab is
  // hidden and read the latest settings on the first focused render.
  const settings =
    usePreferences((state) => (focused ? state.metronome : null)) ??
    usePreferences.getState().metronome;
  const { running, setRunning, swing, beatLight, drumLights, beatCountLights } =
    useMetronome(settings);
  const enabledAccents = metronomeAccentBeats(settings);
  const drumsSelected = settings.sound === "drums";
  const root = useRef<View>(null);
  const anchors = useRef<Partial<Record<Menu, View | null>>>({});
  const [menu, setMenu] = useState<{
    key: Menu;
    top: number;
    right: number;
  } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [weightDraft, setWeightDraft] = useState<number | null>(null);
  const weightDrag = useRef<{
    startY: number;
    position: number;
    bpm: number;
  } | null>(null);
  const weightY = weightDraft ?? weightPosition(settings.bpm);
  const shownBpm = weightDraft === null ? settings.bpm : tempoAtWeight(weightY);
  const volumeTrack = useRef({ width: 0, origin: 0 });
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [cabinetHeight, setCabinetHeight] = useState(0);
  const contentWidth = Math.min(
    445,
    viewport.width || width - insets.left - insets.right
  );
  const artScale = contentWidth / 529;
  const transportSize = 60 * artScale;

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
    if (
      Object.entries(patch).every(([key, value]) =>
        Object.is(store.metronome[key as keyof MetronomeSettings], value)
      )
    )
      return;
    store.update({ metronome: { ...store.metronome, ...patch } });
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
    label: (option: MetronomeSettings[K]) => string,
    preview?: React.ReactNode
  ) {
    const open = menu?.key === key;
    return (
      <View
        style={
          key === "groove"
            ? styles.grooveAnchor
            : key === "meter"
              ? styles.meterAnchor
              : styles.soundAnchor
        }
      >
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
                  (key === "groove" ? drumGrooves.length : 4) * 36 + 10;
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
          style={[
            styles.outlined,
            preview ? styles.groovePattern : styles.dropdownButton
          ]}
        >
          <View style={styles.dropdownLabel}>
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
          </View>
          {preview}
        </Pressable>
      </View>
    );
  }
  const grooveLabel = (groove: MetronomeSettings["groove"]) =>
    t(grooveLabels[groove]);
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
        scrollEnabled={!dragging && weightDraft === null}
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
          <View style={styles.art}>
            <View
              onLayout={({ nativeEvent }) =>
                setCabinetHeight(nativeEvent.layout.height)
              }
            >
              {drumsSelected ? (
                <>
                  <DrumKit lights={drumLights} />
                  <View style={[styles.controlRow, styles.drumTransport]}>
                    <View style={styles.drumTempo}>
                      <ValueWheel
                        label={t("Tempo")}
                        value={settings.bpm}
                        min={MIN_METRONOME_BPM}
                        max={MAX_METRONOME_BPM}
                        unit="BPM"
                        onChange={(bpm) => change({ bpm })}
                      />
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t(
                        running ? "MetronomeStop" : "MetronomeStart"
                      )}
                      testID="metronome-start"
                      onPress={() => setRunning((value) => !value)}
                      style={({ pressed }) => [
                        styles.drumStart,
                        pressed && styles.drumStartPressed
                      ]}
                    >
                      <Icon
                        name={running ? "stop" : "play"}
                        size={28}
                        color={colors.dark}
                      />
                    </Pressable>
                  </View>
                </>
              ) : (
                <>
                  <Image
                    source={require("../../../assets/metronome/cabinet-rock-decals.png")}
                    resizeMode="stretch"
                    style={[
                      styles.cabinetArtwork,
                      { width: contentWidth, height: cabinetHeight }
                    ]}
                  />
                  <View style={{ height: 570 * artScale }}>
                    <Svg
                      pointerEvents="none"
                      width={112 * artScale}
                      height={414 * artScale}
                      viewBox="0 0 112 414"
                      style={[
                        styles.cabinetArtwork,
                        {
                          left: (cabinetCenter - 56) * artScale,
                          top: 77 * artScale
                        }
                      ]}
                    >
                      <Defs>
                        <LinearGradient
                          id="scale-brass"
                          x1="0%"
                          y1="0%"
                          x2="100%"
                          y2="0%"
                        >
                          <Stop offset="0%" stopColor="#956430" />
                          <Stop offset="17%" stopColor="#E5BC77" />
                          <Stop offset="58%" stopColor="#F4D597" />
                          <Stop offset="100%" stopColor="#BD8649" />
                        </LinearGradient>
                      </Defs>
                      <Rect
                        x={1}
                        y={1}
                        width={110}
                        height={412}
                        rx={3}
                        fill="url(#scale-brass)"
                        stroke={colors.dark}
                        strokeWidth={2}
                      />
                      <Rect
                        x={5}
                        y={5}
                        width={102}
                        height={404}
                        rx={2}
                        fill="none"
                        stroke="#B68143"
                      />
                      <SvgText
                        x={56}
                        y={28}
                        textAnchor="middle"
                        fill="#513018"
                        fontSize={12}
                        fontWeight="700"
                      >
                        BPM
                      </SvgText>
                      <Line x1={14} x2={98} y1={40} y2={40} stroke="#87623A" />
                      {tempoMarks.map(([bpm, position], index) => {
                        const y = 30 + position;
                        const next = tempoMarks[index + 1];
                        const midpoint = next
                          ? 30 + (position + next[1]) / 2
                          : y;
                        return (
                          <React.Fragment key={bpm}>
                            <Line
                              x1={9}
                              x2={46}
                              y1={y}
                              y2={y}
                              stroke="#513018"
                              strokeWidth={1.4}
                            />
                            <Line
                              x1={66}
                              x2={81}
                              y1={y}
                              y2={y}
                              stroke="#513018"
                              strokeWidth={1.4}
                            />
                            {next && (
                              <Line
                                x1={25}
                                x2={46}
                                y1={midpoint}
                                y2={midpoint}
                                stroke="#87623A"
                              />
                            )}
                            <SvgText
                              x={83}
                              y={y + 5}
                              textAnchor="start"
                              fill={colors.dark}
                              fontSize={14}
                              fontWeight="700"
                            >
                              {bpm}
                            </SvgText>
                          </React.Fragment>
                        );
                      })}
                    </Svg>
                    <Animated.View
                      pointerEvents="box-none"
                      style={[
                        styles.pendulum,
                        {
                          left: (cabinetCenter - 60) * artScale,
                          top: 107 * artScale,
                          width: 120 * artScale,
                          height: 393 * artScale,
                          transformOrigin: [60 * artScale, 390 * artScale, 0],
                          transform: [
                            {
                              rotate:
                                running && weightDraft === null
                                  ? swing.interpolate({
                                      inputRange: swingPhases,
                                      outputRange: swingAngles
                                    })
                                  : "0deg"
                            }
                          ]
                        }
                      ]}
                    >
                      <Svg
                        pointerEvents="none"
                        width={120 * artScale}
                        height={393 * artScale}
                        viewBox="0 0 120 393"
                      >
                        <Defs>
                          <LinearGradient id="pendulum-brass">
                            <Stop offset="0%" stopColor="#693611" />
                            <Stop offset="24%" stopColor="#B77A30" />
                            <Stop offset="47%" stopColor="#FFE4A0" />
                            <Stop offset="72%" stopColor="#E5A449" />
                            <Stop offset="100%" stopColor="#844619" />
                          </LinearGradient>
                        </Defs>
                        <Rect
                          x={55}
                          y={4}
                          width={10}
                          height={385}
                          rx={4}
                          fill="url(#pendulum-brass)"
                          stroke="#804717"
                          strokeWidth={1}
                        />
                        <Rect
                          x={52}
                          y={380}
                          width={16}
                          height={13}
                          rx={4}
                          fill="url(#pendulum-brass)"
                        />
                      </Svg>
                      <View
                        accessible
                        accessibilityRole="adjustable"
                        accessibilityLabel={t("MetronomeWeight")}
                        accessibilityHint={t("MetronomeWeightHint")}
                        accessibilityValue={{
                          min: MIN_METRONOME_BPM,
                          max: MAX_METRONOME_BPM,
                          now: shownBpm,
                          text: `${shownBpm} BPM`
                        }}
                        accessibilityActions={[
                          { name: "increment" },
                          { name: "decrement" }
                        ]}
                        onAccessibilityAction={({ nativeEvent }) => {
                          const bpm = usePreferences.getState().metronome.bpm;
                          change({
                            bpm: clampBpm(
                              bpm +
                                (nativeEvent.actionName === "increment"
                                  ? 1
                                  : -1)
                            )
                          });
                        }}
                        onStartShouldSetResponder={() => artScale > 0}
                        onResponderGrant={({ nativeEvent }) => {
                          weightDrag.current = {
                            startY: nativeEvent.pageY,
                            position: weightY,
                            bpm: settings.bpm
                          };
                          setWeightDraft(weightY);
                        }}
                        onResponderMove={({ nativeEvent }) => {
                          const drag = weightDrag.current;
                          if (!drag || !artScale) return;
                          const position = Math.min(
                            weightPosition(MAX_METRONOME_BPM),
                            Math.max(
                              weightPosition(MIN_METRONOME_BPM),
                              drag.position +
                                (nativeEvent.pageY - drag.startY) / artScale
                            )
                          );
                          drag.bpm = tempoAtWeight(position);
                          setWeightDraft(position);
                        }}
                        onResponderRelease={() => {
                          const drag = weightDrag.current;
                          weightDrag.current = null;
                          setWeightDraft(null);
                          if (drag && drag.bpm !== settings.bpm) {
                            change({ bpm: drag.bpm });
                          }
                        }}
                        onResponderTerminate={() => {
                          weightDrag.current = null;
                          setWeightDraft(null);
                        }}
                        hitSlop={10}
                        testID="metronome-weight"
                        style={[
                          styles.pendulum,
                          {
                            left: 25 * artScale,
                            top: (weightY - 23) * artScale,
                            width: 64 * artScale,
                            height: 46 * artScale
                          }
                        ]}
                      >
                        <Svg
                          pointerEvents="none"
                          width={64 * artScale}
                          height={46 * artScale}
                          viewBox="0 0 64 46"
                        >
                          <Defs>
                            <LinearGradient
                              id="weight-bevel"
                              x1="0%"
                              y1="0%"
                              x2="100%"
                              y2="100%"
                            >
                              <Stop offset="0%" stopColor="#FFF1BC" />
                              <Stop offset="43%" stopColor="#D99A48" />
                              <Stop offset="100%" stopColor="#70401F" />
                            </LinearGradient>
                            <LinearGradient id="weight-face">
                              <Stop offset="0%" stopColor="#AB6328" />
                              <Stop offset="48%" stopColor="#E8B975" />
                              <Stop offset="100%" stopColor="#B97838" />
                            </LinearGradient>
                          </Defs>
                          <Path
                            d="M1 23 L13 17 L13 29 Z"
                            fill="#F5D79A"
                            stroke="#70401F"
                          />
                          <Rect
                            x={10}
                            y={1}
                            width={50}
                            height={44}
                            rx={8}
                            fill="url(#weight-bevel)"
                            stroke="#57361D"
                            strokeWidth={2}
                          />
                          <Rect
                            x={15}
                            y={6}
                            width={40}
                            height={34}
                            rx={5}
                            fill="url(#weight-face)"
                            stroke="#94612C"
                          />
                          <Line
                            x1={19}
                            x2={29}
                            y1={23}
                            y2={23}
                            stroke="#78441F"
                            strokeWidth={1.2}
                          />
                          <Line
                            x1={41}
                            x2={51}
                            y1={23}
                            y2={23}
                            stroke="#78441F"
                            strokeWidth={1.2}
                          />
                        </Svg>
                      </View>
                      {weightDraft !== null && (
                        <View
                          pointerEvents="none"
                          style={[
                            styles.tempoBubble,
                            {
                              left: 25 * artScale - 86,
                              top: weightY * artScale - 14
                            }
                          ]}
                        >
                          <Text
                            style={styles.tempoLabel}
                            testID="metronome-bpm"
                          >
                            {shownBpm} BPM
                          </Text>
                        </View>
                      )}
                    </Animated.View>
                    <View
                      pointerEvents="none"
                      style={[
                        styles.beatLamp,
                        {
                          left: (cabinetCenter - 13) * artScale,
                          top: 18 * artScale,
                          width: 26 * artScale,
                          height: 16 * artScale,
                          borderRadius: 8 * artScale
                        }
                      ]}
                    >
                      <Animated.View
                        style={[styles.beatLampLight, { opacity: beatLight }]}
                      />
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t(
                        running ? "MetronomeStop" : "MetronomeStart"
                      )}
                      testID="metronome-start"
                      onPress={() => setRunning((value) => !value)}
                      hitSlop={Math.max(6, (44 - transportSize) / 2)}
                      style={({ pressed }) => [
                        styles.transportKnob,
                        {
                          left: 264 * artScale - transportSize / 2,
                          top: 536 * artScale - transportSize / 2,
                          width: transportSize,
                          height: transportSize,
                          borderRadius: transportSize / 2,
                          opacity: pressed ? 0.55 : 1
                        }
                      ]}
                    >
                      <Image
                        source={require("../../../assets/metronome/cabinet-knob.png")}
                        style={styles.knobArtwork}
                      />
                      <Icon
                        name={running ? "stop" : "play"}
                        size={Math.max(1, 33 * artScale)}
                        color={colors.dark}
                      />
                    </Pressable>
                  </View>
                </>
              )}
              <View style={{ marginHorizontal: 10 * artScale }}>
                <View style={[styles.panel, styles.controls]}>
                  <View style={styles.controlRow}>
                    {dropdown("meter", t("MetronomeMeter"), String)}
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
                    {!drumsSelected && (
                      <Text
                        style={[styles.settingText, styles.divisionLabel]}
                        numberOfLines={1}
                        adjustsFontSizeToFit
                      >
                        {t("MetronomeAccentShort")}
                      </Text>
                    )}
                    {drumsSelected ? (
                      dropdown(
                        "groove",
                        t("MetronomeGroove"),
                        grooveLabel,
                        <DrumGroovePattern
                          groove={settings.groove}
                          meter={settings.meter}
                        />
                      )
                    ) : (
                      <View
                        style={[styles.outlined, styles.segments]}
                        accessibilityLabel={t("MetronomeAccentShort")}
                      >
                        {divisions.map((division, index) => {
                          const selected = enabledAccents.includes(division);
                          return (
                            <Pressable
                              key={division}
                              accessibilityRole="checkbox"
                              accessibilityState={{ checked: selected }}
                              accessibilityLabel={`${t("MetronomeAccentShort")}, ${division}`}
                              style={[
                                styles.segment,
                                index > 0 && styles.segmentBorder,
                                selected && styles.activeSegment
                              ]}
                              onPress={() =>
                                change({
                                  accent: true,
                                  accentBeats: selected
                                    ? enabledAccents.filter(
                                        (value) => value !== division
                                      )
                                    : [...enabledAccents, division]
                                })
                              }
                            >
                              <Text
                                style={[
                                  styles.segmentText,
                                  selected && styles.dark
                                ]}
                              >
                                {division}
                              </Text>
                              <Animated.View
                                pointerEvents="none"
                                accessibilityElementsHidden
                                importantForAccessibility="no-hide-descendants"
                                style={[
                                  styles.divisionFlash,
                                  { opacity: beatCountLights[index] }
                                ]}
                              >
                                <Text style={[styles.segmentText, styles.dark]}>
                                  {division}
                                </Text>
                              </Animated.View>
                            </Pressable>
                          );
                        })}
                      </View>
                    )}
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
              {!drumsSelected && <View style={{ height: 41 * artScale }} />}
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
            {menu.key === "groove" &&
              options("groove", drumGrooves, grooveLabel)}
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  scrollContent: { alignItems: "center", flexGrow: 1, paddingBottom: 8 },
  content: { flexGrow: 1 },
  pendulum: { position: "absolute" },
  root: { flex: 1, backgroundColor: colors.background },
  panel: {
    backgroundColor: colors.panel,
    borderColor: colors.outline,
    borderWidth: 0.8
  },
  header: {
    alignSelf: "flex-start",
    marginHorizontal: 14,
    height: 40,
    borderRadius: 20,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 5
  },
  headerLabel: { color: ink, fontSize: 19, fontWeight: "600" },
  art: { flexGrow: 1, justifyContent: "center", marginTop: 8 },
  drumTransport: {
    justifyContent: "center",
    marginHorizontal: 20,
    marginTop: 12,
    gap: 14
  },
  drumTempo: { width: 148, flexShrink: 1, flexDirection: "row" },
  drumStart: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: gold,
    alignItems: "center",
    justifyContent: "center"
  },
  drumStartPressed: { opacity: 0.7 },
  cabinetArtwork: { position: "absolute", top: 0, left: 0 },
  controls: {
    marginHorizontal: 12,
    marginVertical: 20,
    borderRadius: 14,
    padding: 10,
    gap: 9,
    backgroundColor: colors.translucentPanel
  },
  outlined: { borderWidth: 1.15, borderColor: ink, borderRadius: 12 },
  tempoBubble: {
    position: "absolute",
    width: 80,
    minHeight: 28,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.menuEdge,
    backgroundColor: colors.menu
  },
  tempoLabel: {
    color: ink,
    fontSize: 14,
    fontWeight: "700",
    fontVariant: ["tabular-nums"]
  },
  transportKnob: {
    position: "absolute",
    alignItems: "center",
    justifyContent: "center"
  },
  knobArtwork: {
    ...StyleSheet.absoluteFillObject,
    width: "100%",
    height: "100%"
  },
  beatLamp: {
    position: "absolute",
    overflow: "hidden",
    backgroundColor: colors.dark
  },
  beatLampLight: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: ink
  },
  controlRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    minHeight: 38
  },
  meterAnchor: { flex: 1, minWidth: 61 },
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
    flex: 1,
    minHeight: 38,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    paddingHorizontal: 5
  },
  settingText: { color: ink, fontSize: 15, fontWeight: "600", flexShrink: 1 },
  divisionLabel: { flex: 1.35, paddingLeft: 3 },
  grooveAnchor: { flex: 1 },
  groovePattern: {
    minHeight: 70,
    justifyContent: "center",
    paddingHorizontal: 9,
    paddingVertical: 6
  },
  dropdownLabel: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 3,
    flex: 1
  },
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
  divisionFlash: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.beatFlash
  },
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
