import {
  barAt,
  barStart,
  scoreBars as measureCount
} from "../../components/score-grid";
import React, {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import MaterialCommunityIcons from "react-native-vector-icons/MaterialCommunityIcons";
import { useTranslation } from "react-i18next";
import { tablatureLength, type Tablature } from "../../components/tablature";
import palette from "../../theme/palette";
import { TablatureBar, tablatureSystemLayout } from "../play/tablature-panel";
import {
  useTablaturePosition,
  type PositionSource
} from "../play/use-tablature";

export default React.memo(function SongTabStrip({
  tab,
  width,
  paddingLeft,
  paddingRight,
  selectedIndex,
  onOpenTabs,
  positionSource
}: {
  tab: Tablature;
  width: number;
  paddingLeft: number;
  paddingRight: number;
  selectedIndex: number;
  onOpenTabs?: () => void;
  positionSource?: PositionSource;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(true);
  const scroll = useRef<ScrollView>(null);
  const offset = useRef(0);
  const attachScroll = useCallback((view: ScrollView | null) => {
    scroll.current = view;
    offset.current = 0;
  }, []);
  const manuallyScrolling = useRef(false);

  const total = useMemo(() => measureCount(tab, tablatureLength(tab)), [tab]);
  const selectedTick =
    tab.chords?.[selectedIndex]?.tick ?? barStart(tab, selectedIndex);
  const source = expanded ? positionSource : undefined;
  const bar = useTablaturePosition(
    { tick: selectedTick, positionSource: source },
    (tick) => Math.max(0, Math.min(total - 1, barAt(tab, tick)))
  );
  useLayoutEffect(() => {
    manuallyScrolling.current = false;
  }, [bar, source]);
  const viewport = Math.max(1, width);
  const previewWidth = expanded
    ? Math.max(viewport, tablatureSystemLayout(tab, bar, 1, 1).minimumWidth)
    : viewport;
  const follow = useCallback(
    (x: number) => {
      const view = scroll.current;
      if (!view || manuallyScrolling.current) return;
      const next = Math.max(
        0,
        Math.min(previewWidth - viewport, x - viewport * 0.55)
      );
      if (Math.abs(next - offset.current) < 1) return;
      offset.current = next;
      view.scrollTo({ x: next, animated: false });
    },
    [previewWidth, viewport]
  );
  const staff = expanded ? (
    <TablatureBar
      tab={tab}
      scoreBars={total}
      bar={bar}
      initialWidth={previewWidth}
      tick={source ? barStart(tab, bar) : -1}
      positionSource={source}
      smoothPlayback={!!source}
      onPlayheadPosition={source ? follow : undefined}
      readOnly
      plainPreview
    />
  ) : null;
  return (
    <View style={[styles.strip, { paddingLeft, paddingRight }]}>
      <View style={styles.header}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t(expanded ? "TabCollapse" : "TabExpand")}
          accessibilityState={{ expanded }}
          testID="song-tab-strip-toggle"
          onPress={() => setExpanded((value) => !value)}
          style={styles.toggle}
        >
          <MaterialCommunityIcons
            name="playlist-music-outline"
            size={19}
            color={palette.glass.ink}
          />
          <Text numberOfLines={1} style={styles.label}>
            {t("TabTitle")}
          </Text>
        </Pressable>
        {onOpenTabs && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("TabOpenInPlay")}
            testID="song-tab-strip-open"
            onPress={onOpenTabs}
            style={styles.open}
          >
            {({ pressed }) => (
              <View style={[styles.pill, pressed && styles.pressed]}>
                <MaterialCommunityIcons
                  name="arrow-expand"
                  size={16}
                  color={palette.glass.accent}
                />
                {viewport >= 280 && (
                  <Text numberOfLines={1} style={styles.action}>
                    {t("TabOpen")}
                  </Text>
                )}
              </View>
            )}
          </Pressable>
        )}
        <Pressable
          accessible={false}
          onPress={() => setExpanded((value) => !value)}
          style={styles.chevron}
        >
          <MaterialCommunityIcons
            name={expanded ? "chevron-down" : "chevron-up"}
            size={18}
            color={palette.glass.ink}
          />
        </Pressable>
      </View>
      {expanded &&
        (previewWidth > viewport ? (
          <ScrollView
            key={bar}
            ref={attachScroll}
            horizontal
            showsHorizontalScrollIndicator={false}
            onScroll={({ nativeEvent }) => {
              offset.current = nativeEvent.contentOffset.x;
            }}
            onScrollBeginDrag={() => {
              manuallyScrolling.current = true;
            }}
            scrollEventThrottle={32}
          >
            <View style={{ width: previewWidth }}>{staff}</View>
          </ScrollView>
        ) : (
          staff
        ))}
    </View>
  );
});

const styles = StyleSheet.create({
  strip: {
    backgroundColor: palette.glass.header,
    borderTopWidth: 1,
    borderColor: palette.glass.edge
  },
  header: { flexDirection: "row", height: 44 },
  open: { justifyContent: "center", minWidth: 44, maxWidth: "45%" },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    height: 30,
    borderRadius: 15,
    paddingHorizontal: 11,
    backgroundColor: palette.glass.cell,
    borderWidth: 1,
    borderColor: palette.glass.edge
  },
  pressed: { backgroundColor: palette.glass.activeLine },
  action: {
    color: palette.glass.accent,
    fontWeight: "600",
    fontSize: 13,
    flexShrink: 1
  },
  chevron: {
    width: 44,
    alignItems: "center",
    justifyContent: "center",
    marginRight: -10
  },
  toggle: {
    flex: 1,
    marginRight: 6,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 44
  },
  label: { flex: 1, color: palette.glass.ink, fontSize: 14, fontWeight: "600" }
});
