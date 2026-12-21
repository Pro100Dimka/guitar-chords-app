// src/screens/song/header-modal.tsx
import Ionicons from "react-native-vector-icons/Ionicons";
import { FC, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Modal,
  Pressable,
  StyleSheet,
  TouchableOpacity,
  View
} from "react-native";
import Text from "../../components/styled-text";
import palette from "../../theme/palette";
import { useNavigation } from "@react-navigation/native";
import { NavigationProp } from "../../router";
import { requestSongDeletion } from "@/components/library-files";
interface ISongModalProps {
  setIsEdit: (_: boolean) => void;
  songId: number;
  onDeleted?: () => void;
  disabled?: boolean;
}

const SongModal: FC<ISongModalProps> = ({
  setIsEdit,
  songId,
  onDeleted,
  disabled = false
}) => {
  const { t } = useTranslation();
  const navigation = useNavigation<NavigationProp>();
  const currentSong = useRef<number | null>(null);
  useLayoutEffect(() => {
    currentSong.current = songId;
    return () => {
      currentSong.current = null;
    };
  }, [songId]);
  const isCurrent = () =>
    currentSong.current === songId && navigation.isFocused();
  const [menuVisible, setMenuVisible] = useState(false);
  const menuItems: [string, () => void][] = [
    [t`Edit`, () => setIsEdit(true)],
    [
      t`Delete`,
      () =>
        requestSongDeletion(
          songId,
          () => {
            if (!isCurrent()) return;
            if (onDeleted) onDeleted();
            else navigation.popTo("Tabs", { screen: "library" });
          },
          () => {
            if (isCurrent()) navigation.setParams({ recordings: true });
          }
        )
    ]
  ];
  return (
    <>
      <Pressable
        testID="song-menu"
        accessibilityRole="button"
        accessibilityLabel={t("SongTools")}
        disabled={disabled}
        accessibilityState={{ disabled }}
        onPress={() => {
          if (!disabled) setMenuVisible(true);
        }}
        style={[styles.menuButton, disabled && styles.disabled]}
      >
        <Ionicons
          name="ellipsis-vertical"
          size={28}
          color={palette.glass.ink}
        />
      </Pressable>
      <Modal
        visible={menuVisible && !disabled}
        transparent
        animationType="fade"
        onRequestClose={() => setMenuVisible(false)}
      >
        <Pressable
          style={styles.modalOverlay}
          onPress={() => setMenuVisible(false)}
        >
          <View style={styles.menu}>
            {menuItems.map(([label, action], index) => (
              <TouchableOpacity
                key={index}
                testID={index === 0 ? "song-menu-edit" : "song-menu-delete"}
                accessibilityRole="button"
                accessibilityLabel={label}
                onPress={() => {
                  action();
                  setMenuVisible(false);
                }}
              >
                <Text style={styles.menuItem}>{label}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </Pressable>
      </Modal>
    </>
  );
};
const styles = StyleSheet.create({
  menuButton: {
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center"
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: palette.finish.scrim,
    justifyContent: "flex-start",
    alignItems: "flex-end"
  },
  menu: {
    backgroundColor: palette.glass.header,
    marginTop: 80,
    marginRight: 16,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: palette.glass.edge,
    paddingVertical: 8,
    width: 220
  },
  disabled: { opacity: 0.4 },
  menuItem: {
    color: palette.glass.ink,
    minHeight: 48,
    paddingVertical: 14,
    paddingHorizontal: 16,
    fontSize: 16
  }
});

export default SongModal;
