import type { ComponentPropsWithRef } from "react";
import { StyleSheet, TextInput as NativeTextInput } from "react-native";
import palette from "../../theme/palette";

export type TextInput = NativeTextInput;

export function TextInput({
  style,
  ...props
}: ComponentPropsWithRef<typeof NativeTextInput>) {
  return (
    <NativeTextInput
      // Keep the app's contrast when Android's keyboard would extract the field.
      disableFullscreenUI
      placeholderTextColor={palette.glass.muted}
      cursorColor={palette.glass.accent}
      {...props}
      style={[styles.text, style]}
    />
  );
}

const styles = StyleSheet.create({
  text: { color: palette.glass.ink }
});
