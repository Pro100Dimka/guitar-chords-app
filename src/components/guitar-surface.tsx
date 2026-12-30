import React from "react";
import { ImageBackground, StyleSheet, View, ViewProps } from "react-native";
import LinearGradient from "react-native-linear-gradient";
import palette from "../theme/palette";
import { guitarLayout } from "../screens/tuner/guitar-layout";

type GuitarArtworkProps = {
  artwork?: ReturnType<typeof guitarLayout>["artwork"];
  imageKey?: string;
  onBackgroundLoad?: () => void;
  onBackgroundError?: () => void;
};

const GuitarArtwork = React.memo(function GuitarArtwork({
  artwork,
  imageKey,
  onBackgroundLoad,
  onBackgroundError
}: GuitarArtworkProps) {
  return (
    <ImageBackground
      key={imageKey}
      source={require("../../assets/images/screen-background/tuner-grand-auditorium.webp")}
      resizeMode="stretch"
      style={[styles.artwork, artwork]}
      onLoad={onBackgroundLoad}
      onError={onBackgroundError}
    />
  );
});

// Both modes keep artwork and strings in the same coordinate space. Only
// their controls and audio behavior belong to the individual screens.
export default function GuitarSurface({
  artwork,
  hidden = false,
  suspended = false,
  chromatic = false,
  topInset = 0,
  imageKey,
  onBackgroundLoad,
  onBackgroundError,
  children,
  style,
  ...props
}: ViewProps &
  GuitarArtworkProps & {
    hidden?: boolean;
    suspended?: boolean;
    chromatic?: boolean;
    topInset?: number;
  }) {
  if (hidden) return null;

  return (
    <View
      {...props}
      pointerEvents={suspended ? "none" : props.pointerEvents}
      accessibilityElementsHidden={
        suspended || props.accessibilityElementsHidden
      }
      importantForAccessibility={
        suspended ? "no-hide-descendants" : props.importantForAccessibility
      }
      style={[styles.surface, style, suspended && styles.suspended]}
    >
      {!suspended && artwork && (
        <GuitarArtwork
          artwork={artwork}
          imageKey={imageKey}
          onBackgroundLoad={onBackgroundLoad}
          onBackgroundError={onBackgroundError}
        />
      )}
      {chromatic && (
        <LinearGradient
          pointerEvents="none"
          colors={[
            "rgba(19, 14, 9, 0.74)",
            "rgba(12, 10, 7, 0.90)",
            "rgba(19, 14, 9, 0.78)"
          ]}
          style={StyleSheet.absoluteFillObject}
        />
      )}
      {children}
      {topInset > 0 && (
        <View
          pointerEvents="none"
          style={[styles.statusShade, { height: topInset }]}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  surface: { flex: 1, overflow: "hidden" },
  suspended: { opacity: 0 },
  artwork: { position: "absolute" },
  statusShade: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    backgroundColor: palette.playPanel.navigation
  }
});
