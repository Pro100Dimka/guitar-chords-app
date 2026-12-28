import {
  Alert,
  FlatList,
  Image,
  Pressable,
  Linking,
  ScrollView,
  StyleSheet,
  Keyboard,
  View,
  useWindowDimensions
} from "react-native";
import { TextInput } from "../components/fields/themed-text-input";
import { ValueWheel } from "../components/value-wheel";
import Text from "../components/styled-text";
import LinearGradient from "react-native-linear-gradient";
import MaterialCommunityIcons from "react-native-vector-icons/MaterialCommunityIcons";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigation } from "@react-navigation/native";
import { changeLanguage, langs, languageName, languages } from "../locales";
import { Action, Sheet, styles as sheetStyles } from "./song/tools";
import { useSupport } from "../components/support";
import palette from "../theme/palette";
import { usePreferences } from "../components/preferences";
import { modalCopy } from "../components/modal-consent";
import { clearCloudResults } from "../components/modal-analysis";
import {
  exportLibrary,
  fileCanceled,
  parseLibraryBackupAsync,
  readLibraryFile,
  restoreLibrary
} from "../components/library-files";
const normalizeSearch = (value: string) =>
  value.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "");

const GuitarAdjustment = React.memo(function GuitarAdjustment({
  setting,
  label,
  stackValues
}: {
  setting: "guitarHapticStrength" | "guitarTension" | "guitarSensitivity";
  label: string;
  stackValues: boolean;
}) {
  const value = usePreferences((state) => state[setting]);
  return (
    <View
      style={[
        styles.settingRow,
        styles.rowDivider,
        stackValues && styles.stackedAdjustment
      ]}
    >
      <Text style={[!stackValues && styles.rowWords, styles.rowLabel]}>
        {label}
      </Text>
      <View style={styles.guitarAdjustment}>
        <ValueWheel
          label={label}
          value={Math.round(value * 100)}
          min={0}
          max={100}
          step={5}
          unit="%"
          onChange={(next) =>
            usePreferences.getState().update({ [setting]: next / 100 })
          }
        />
      </View>
    </View>
  );
});

const Settings: React.FC = () => {
  const { t, i18n } = useTranslation();
  const navigation = useNavigation();
  const { width, fontScale } = useWindowDimensions();
  const stackValues = width / fontScale < 250;
  const lyricsConsent = usePreferences((state) => state.lyricsCloudConsent);
  const modal = usePreferences((state) => state.modalAnalysis);
  const guitarHaptics = usePreferences((state) => state.guitarHaptics);
  const updatePreferences = usePreferences((state) => state.update);
  const [backup, setBackup] = useState(false);
  const [busy, setBusy] = useState(false);
  const operation = useRef<{ controller?: AbortController } | null>(null);
  const [pending, setPending] = useState<Awaited<
    ReturnType<typeof parseLibraryBackupAsync>
  > | null>(null);
  const activePreview = useRef<typeof pending>(null);
  const updatePreview = (songs: typeof pending) => {
    activePreview.current = songs;
    setPending(songs);
  };
  const languageSheet = useRef({ id: 0, saving: false });
  useEffect(
    () => () => {
      operation.current?.controller?.abort();
      operation.current = null;
      activePreview.current = null;
      languageSheet.current.id++;
      languageSheet.current.saving = false;
    },
    []
  );
  const fileAction = async (
    action: (signal?: AbortSignal) => Promise<void>,
    cancelable = false
  ) => {
    if (operation.current) return;
    const task = { controller: cancelable ? new AbortController() : undefined };
    operation.current = task;
    setBusy(true);
    try {
      await action(task.controller?.signal);
    } catch (error) {
      if (
        operation.current === task &&
        !task.controller?.signal.aborted &&
        !fileCanceled(error)
      )
        Alert.alert(
          t("LibraryFileError"),
          t(
            error instanceof Error &&
              [
                "FileFormatError",
                "FileTooLarge",
                "FileEncodingError",
                "BackupInvalid"
              ].includes(error.message)
              ? error.message
              : "LibraryFileErrorHint"
          )
        );
    } finally {
      if (operation.current === task) {
        operation.current = null;
        setBusy(false);
      }
    }
  };
  const [licenses, setLicenses] = useState(false);
  const [privacy, setPrivacy] = useState(false);
  const [language, setLanguage] = useState<number | null>(null);
  const closeLanguage = () => {
    if (language !== languageSheet.current.id) return;
    languageSheet.current.id++;
    setLanguage(null);
  };
  const [languageQuery, setLanguageQuery] = useState("");
  const [showPlanned, setShowPlanned] = useState(false);
  const [savingLanguage, setSavingLanguage] = useState(false);
  const search = normalizeSearch(languageQuery.trim());
  const languageIndex = useMemo(() => {
    if (!language) return [];
    const supported = new Set(langs);
    return languages.map((item) => ({
      item,
      available: supported.has(item.code),
      text: normalizeSearch(
        [
          item.code,
          item.code === "ua" ? "uk" : item.code,
          item.native,
          ...Object.values(item.names)
        ].join(" ")
      )
    }));
  }, [language]);
  const plannedExpanded = showPlanned || !!search;
  const { languageRows, availableCount, plannedCount } = useMemo(() => {
    const languageRows: ((typeof languages)[number] | "planned")[] = [];
    const plannedLanguages: typeof languages = [];
    for (const entry of languageIndex) {
      if (entry.text.includes(search)) {
        (entry.available ? languageRows : plannedLanguages).push(entry.item);
      }
    }
    const availableCount = languageRows.length;
    if (plannedLanguages.length) {
      languageRows.push("planned");
      if (plannedExpanded) languageRows.push(...plannedLanguages);
    }
    return {
      languageRows,
      availableCount,
      plannedCount: plannedLanguages.length
    };
  }, [languageIndex, search, plannedExpanded]);
  const languageRow = (
    item: (typeof languages)[number],
    available: boolean
  ) => {
    const names: Record<string, string> = item.names;
    const name = names[i18n.language] ?? names.en;
    return (
      <Pressable
        key={item.code}
        accessibilityRole="button"
        accessibilityLabel={`${item.native}, ${name}${available ? "" : `, ${t("LanguagePending")}`}`}
        accessibilityState={{
          selected: i18n.language === item.code,
          disabled: !available || savingLanguage
        }}
        disabled={!available || savingLanguage}
        style={({ pressed }) => [styles.languageRow, pressed && styles.pressed]}
        onPress={async () => {
          if (
            !available ||
            language !== languageSheet.current.id ||
            languageSheet.current.saving ||
            !navigation.isFocused()
          )
            return;
          languageSheet.current.saving = true;
          setSavingLanguage(true);
          try {
            await changeLanguage(item.code);
            if (language !== languageSheet.current.id) return;
            Keyboard.dismiss();
            closeLanguage();
          } catch {
            if (language === languageSheet.current.id)
              Alert.alert(t("ErrorSavingItem"));
          } finally {
            if (languageSheet.current.saving) {
              languageSheet.current.saving = false;
              setSavingLanguage(false);
            }
          }
        }}
      >
        <View style={styles.languageWords}>
          <Text style={styles.languageName}>{item.native}</Text>
          <Text style={styles.languageHint}>
            {name}
            {!available && ` · ${t("LanguagePending")}`}
          </Text>
        </View>
        <MaterialCommunityIcons
          name={
            available
              ? i18n.language === item.code
                ? "check-circle"
                : "circle-outline"
              : "clock-outline"
          }
          size={22}
          color={available ? palette.glass.accent : palette.glass.muted}
        />
      </Pressable>
    );
  };
  return (
    <ScrollView
      contentContainerStyle={styles.container}
      keyboardShouldPersistTaps="handled"
    >
      <Text accessibilityRole="header" style={styles.heading}>
        {t("settings")}
      </Text>
      <Text style={styles.subtitle}>{t("SettingsSubtitle")}</Text>
      <View style={styles.section}>
        <Text accessibilityRole="header" style={styles.sectionTitle}>
          {t("GuitarFeel")}
        </Text>
        <View style={styles.card}>
          <Pressable
            accessibilityRole="switch"
            accessibilityState={{ checked: guitarHaptics }}
            onPress={() => updatePreferences({ guitarHaptics: !guitarHaptics })}
            style={styles.settingRow}
          >
            <View style={styles.rowIcon}>
              <MaterialCommunityIcons
                name="vibrate"
                size={22}
                color={palette.glass.accent}
              />
            </View>
            <Text style={[styles.rowWords, styles.rowLabel]}>
              {t("GuitarHaptics")}
            </Text>
            <MaterialCommunityIcons
              name={
                guitarHaptics ? "toggle-switch" : "toggle-switch-off-outline"
              }
              size={20}
              color={guitarHaptics ? palette.glass.accent : palette.glass.muted}
            />
          </Pressable>
          <GuitarAdjustment
            setting="guitarHapticStrength"
            label={t("GuitarHapticStrength")}
            stackValues={stackValues}
          />
          <GuitarAdjustment
            setting="guitarTension"
            label={t("GuitarTension")}
            stackValues={stackValues}
          />
          <GuitarAdjustment
            setting="guitarSensitivity"
            label={t("GuitarSensitivity")}
            stackValues={stackValues}
          />
        </View>
      </View>
      {[
        {
          title: t("SettingsPersonal"),
          items: [
            {
              icon: "translate",
              title: t("language"),
              value: t(i18n.language, {
                defaultValue: languageName(i18n.language)
              }),
              hint: t("SettingsLanguageHint"),
              onPress: () => {
                setLanguageQuery("");
                setShowPlanned(false);
                setLanguage(++languageSheet.current.id);
              }
            },
            {
              icon: "cloud-upload-outline",
              title: t("LibraryBackup"),
              hint: t("SettingsBackupHint"),
              value: "",
              onPress: () => setBackup(true)
            }
          ]
        },
        {
          title: t("SettingsHelp"),
          items: [
            {
              icon: "email-outline",
              title: t("ContactDeveloper"),
              hint: t("SettingsContactHint"),
              value: "",
              onPress: () => {
                Linking.openURL(
                  "mailto:pro100dimka.and@gmail.com?subject=FreeTune"
                ).catch(() =>
                  Alert.alert(
                    t("ContactDeveloper"),
                    "pro100dimka.and@gmail.com"
                  )
                );
              }
            },
            {
              icon: "license",
              title: t("LocalChordsLicenses"),
              hint: "",
              value: "",
              onPress: () => setLicenses(true)
            },
            {
              icon: "shield-lock-outline",
              title: t("PrivacyPolicy"),
              hint: t("SettingsPrivacyHint"),
              value: "",
              onPress: () => setPrivacy(true)
            }
          ]
        }
      ].map((group) => (
        <View key={group.title} style={styles.section}>
          <Text accessibilityRole="header" style={styles.sectionTitle}>
            {group.title}
          </Text>
          <View style={styles.card}>
            {group.items.map((item, index) => (
              <Pressable
                key={item.icon}
                accessibilityRole="button"
                accessibilityLabel={[item.title, item.value]
                  .filter(Boolean)
                  .join(", ")}
                accessibilityHint={item.hint}
                onPress={() => {
                  // A queued press can arrive after the tab lost focus.
                  if (navigation.isFocused()) item.onPress();
                }}
                style={({ pressed }) => [
                  styles.settingRow,
                  index > 0 && styles.rowDivider,
                  pressed && styles.pressed
                ]}
              >
                <View style={styles.rowIcon}>
                  <MaterialCommunityIcons
                    name={item.icon}
                    size={22}
                    color={palette.glass.accent}
                  />
                </View>
                <View style={styles.rowWords}>
                  <Text style={styles.rowLabel}>{item.title}</Text>
                  {!!item.value && stackValues && (
                    <Text style={[styles.value, styles.stackedValue]}>
                      {item.value}
                    </Text>
                  )}
                  {!!item.hint && (
                    <Text style={styles.rowHint}>{item.hint}</Text>
                  )}
                </View>
                {!!item.value && !stackValues && (
                  <Text style={styles.value}>{item.value}</Text>
                )}
                <MaterialCommunityIcons
                  name="chevron-right"
                  size={20}
                  color={palette.glass.muted}
                />
              </Pressable>
            ))}
          </View>
        </View>
      ))}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("SupportDeveloper")}
        accessibilityHint={t("SettingsSupportHint")}
        onPress={() => {
          if (navigation.isFocused()) useSupport.setState({ visible: true });
        }}
        style={({ pressed }) => [styles.supportCard, pressed && styles.pressed]}
      >
        <LinearGradient
          pointerEvents="none"
          colors={[palette.guitarControl.surface, palette.guitarControl.dock]}
          style={StyleSheet.absoluteFillObject}
        />
        <View style={styles.supportHeading}>
          <MaterialCommunityIcons
            name="heart-outline"
            size={26}
            color={palette.gold.top}
          />
          <Text style={styles.supportTitle}>{t("SupportDeveloper")}</Text>
          <MaterialCommunityIcons
            name="chevron-right"
            size={22}
            color={palette.gold.top}
          />
        </View>
        <Text style={styles.supportHint}>{t("SettingsSupportHint")}</Text>
      </Pressable>
      {language && (
        <Sheet
          musical
          title={t("language")}
          onClose={closeLanguage}
          scrollable={false}
        >
          <FlatList
            data={languageRows}
            keyExtractor={(item) => (item === "planned" ? item : item.code)}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            contentContainerStyle={sheetStyles.sheetContent}
            windowSize={5}
            maxToRenderPerBatch={6}
            ListHeaderComponent={
              <View style={styles.languageHeader}>
                <View style={styles.languageSearch}>
                  <MaterialCommunityIcons
                    name="magnify"
                    size={23}
                    color={palette.glass.accent}
                  />
                  <TextInput
                    value={languageQuery}
                    onChangeText={setLanguageQuery}
                    placeholder={t("LanguageSearch")}
                    accessibilityLabel={t("LanguageSearch")}
                    placeholderTextColor={palette.glass.muted}
                    underlineColorAndroid="transparent"
                    autoCorrect={false}
                    autoCapitalize="none"
                    returnKeyType="search"
                    onSubmitEditing={Keyboard.dismiss}
                    style={styles.languageInput}
                  />
                  {!!languageQuery && (
                    <Pressable
                      onPress={() => setLanguageQuery("")}
                      accessibilityRole="button"
                      accessibilityLabel={t("ClearSearch")}
                      style={styles.languageClear}
                    >
                      <MaterialCommunityIcons
                        name="close"
                        size={21}
                        color={palette.glass.muted}
                      />
                    </Pressable>
                  )}
                </View>

                {!!availableCount && (
                  <Text style={styles.languageSection}>
                    {t("LanguageAvailable")}
                  </Text>
                )}
              </View>
            }
            ListEmptyComponent={
              <Text style={styles.body}>{t("LanguageNoResults")}</Text>
            }
            renderItem={({ item, index }) =>
              item === "planned" ? (
                <View style={styles.languageHeader}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{
                      expanded: plannedExpanded,
                      disabled: !!search
                    }}
                    disabled={!!search}
                    onPress={() => setShowPlanned(!showPlanned)}
                    style={styles.languageRow}
                  >
                    <Text style={styles.languageSection}>
                      {t("LanguagePlanned")} · {plannedCount}
                    </Text>
                    <MaterialCommunityIcons
                      name={plannedExpanded ? "chevron-up" : "chevron-down"}
                      size={22}
                      color={palette.glass.accent}
                    />
                  </Pressable>

                  {plannedExpanded && (
                    <Text style={styles.body}>{t("LanguagePlannedHint")}</Text>
                  )}
                </View>
              ) : (
                languageRow(item, index < availableCount)
              )
            }
          />
        </Sheet>
      )}
      <Text style={[styles.body, styles.footer]}>
        FreeTune · {t("DeveloperName")}
      </Text>
      {backup && (
        <Sheet
          compact
          title={t("LibraryBackup")}
          onClose={() => {
            const task = operation.current;
            if (task && !task.controller) return;
            task?.controller?.abort();
            setBackup(false);
            updatePreview(null);
          }}
        >
          {pending ? (
            <>
              <Text style={styles.title}>
                {t("RestorePreview", { count: pending.length })}
              </Text>
              <Text style={styles.body}>{t("RestoreSafeHint")}</Text>
              <Action
                glass
                primary
                label={t(busy ? "FileLoading" : "RestoreConfirm")}
                disabled={busy}
                onPress={() => {
                  if (activePreview.current !== pending) return;
                  void fileAction(async () => {
                    const result = await restoreLibrary(pending);
                    if (activePreview.current !== pending) return;
                    updatePreview(null);
                    Alert.alert(t("RestoreDone"), t("RestoreResult", result));
                  });
                }}
              />
              <Action
                glass
                label={t("Cancel")}
                disabled={busy}
                onPress={() => {
                  if (!operation.current && activePreview.current === pending)
                    updatePreview(null);
                }}
              />
            </>
          ) : (
            <>
              <Text style={styles.body}>{t("BackupHint")}</Text>
              <Action
                glass
                primary
                label={t(busy ? "FileLoading" : "ExportLibrary")}
                disabled={busy}
                onPress={() =>
                  void fileAction(async (signal) => {
                    await exportLibrary(signal);
                    if (!signal?.aborted) Alert.alert(t("BackupSaved"));
                  }, true)
                }
              />
              <Action
                glass
                label={t("RestoreLibrary")}
                disabled={busy}
                onPress={() =>
                  void fileAction(async (signal) => {
                    const file = await readLibraryFile("backup", signal);
                    if (signal?.aborted) return;
                    const songs = await parseLibraryBackupAsync(
                      file.text,
                      signal
                    );
                    if (!signal?.aborted) updatePreview(songs);
                  }, true)
                }
              />
            </>
          )}
        </Sheet>
      )}
      {licenses && <ComponentLicenses onClose={() => setLicenses(false)} />}
      {privacy && (
        <Sheet
          musical
          title={t("PrivacyPolicy")}
          onClose={() => setPrivacy(false)}
        >
          <Image
            source={require("../../assets/images/gold-shield.webp")}
            style={styles.privacyIcon}
          />
          <View style={styles.privacyPaper}>
            <Text style={styles.privacyText}>{modalCopy().details}</Text>
            {t("PrivacyText")
              .split("\n\n")
              .map((paragraph, index) => (
                <Text key={index} selectable style={styles.privacyText}>
                  {paragraph}
                </Text>
              ))}
          </View>
          {(lyricsConsent !== 0 || modal === "cloud") && (
            <Action
              glass
              label={t("LyricsRevokeConsent")}
              onPress={() => {
                clearCloudResults();
                usePreferences
                  .getState()
                  .update({ lyricsCloudConsent: 0, modalAnalysis: "device" });
              }}
            />
          )}
        </Sheet>
      )}
    </ScrollView>
  );
};
const styles = StyleSheet.create({
  languageHeader: { gap: 12 },
  languageSearch: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingLeft: 14,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: palette.glass.edge,
    backgroundColor: palette.glass.surface
  },
  languageInput: {
    flex: 1,
    minWidth: 0,
    minHeight: 52,
    color: palette.glass.ink,
    fontFamily: palette.typography.body,
    fontSize: 16,
    backgroundColor: palette.colors.transparent,
    borderWidth: 0
  },
  languageClear: {
    width: 44,
    height: 48,
    alignItems: "center",
    justifyContent: "center"
  },
  languageRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingVertical: 14,
    minHeight: 60,
    borderBottomWidth: 1,
    borderColor: palette.glass.surfaceEdge
  },
  languageWords: { flex: 1, gap: 4 },
  languageName: { fontSize: 17, lineHeight: 25, color: palette.glass.ink },
  languageHint: { fontSize: 13, lineHeight: 20, color: palette.glass.muted },
  languageSection: {
    fontSize: 15,
    lineHeight: 23,
    fontWeight: "600",
    color: palette.glass.accent,
    flexShrink: 1
  },
  privacyIcon: { width: 72, height: 72, alignSelf: "center" },
  privacyPaper: {
    backgroundColor: palette.glass.control,
    padding: 18,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: palette.glass.surfaceEdge,
    gap: 24
  },
  licenseText: { color: palette.glass.ink, fontSize: 14, lineHeight: 21 },
  privacyText: { color: palette.glass.ink, fontSize: 16, lineHeight: 27 },
  footer: {
    paddingVertical: 12,
    fontSize: 12,
    textAlign: "center",
    color: palette.glass.muted
  },
  subtitle: {
    color: palette.glass.muted,
    fontSize: 15,
    lineHeight: 23,
    marginTop: -12
  },
  section: { gap: 9 },
  sectionTitle: {
    color: palette.glass.muted,
    fontSize: 12,
    fontWeight: "600",
    letterSpacing: 1,
    paddingHorizontal: 4
  },
  rowIcon: {
    width: 38,
    height: 38,
    borderRadius: 12,
    backgroundColor: palette.glass.cell,
    alignItems: "center",
    justifyContent: "center"
  },
  rowWords: { flex: 1, minWidth: 0, gap: 4 },
  rowHint: { color: palette.glass.muted, fontSize: 12, lineHeight: 18 },
  rowDivider: { borderTopWidth: 1, borderTopColor: palette.glass.surfaceEdge },
  guitarAdjustment: { width: 128, flexDirection: "row" },
  stackedAdjustment: {
    flexDirection: "column",
    alignItems: "flex-start",
    gap: 8,
    paddingVertical: 12
  },
  supportCard: {
    padding: 18,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: palette.gold.rimShade,
    overflow: "hidden",
    gap: 10
  },
  supportHeading: { flexDirection: "row", alignItems: "center", gap: 12 },
  supportTitle: {
    flex: 1,
    color: palette.gold.top,
    fontSize: 17,
    fontWeight: "600"
  },
  supportHint: { color: palette.glass.muted, fontSize: 13, lineHeight: 21 },
  settingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 17,
    minHeight: 80
  },
  rowLabel: { color: palette.glass.ink, fontSize: 16, lineHeight: 23 },
  value: {
    color: palette.glass.accent,
    fontSize: 13,
    maxWidth: "25%",
    flexShrink: 1,
    textAlign: "right"
  },
  stackedValue: { maxWidth: "100%", textAlign: "left" },
  container: {
    padding: 20,
    paddingBottom: 40,
    gap: 20,
    width: "100%",
    maxWidth: 760,
    alignSelf: "center"
  },
  heading: { color: palette.glass.ink, fontSize: 28, fontWeight: "600" },
  pressed: { opacity: 0.78 },
  card: {
    borderRadius: 22,
    borderWidth: 1,
    borderColor: palette.glass.surfaceEdge,
    backgroundColor: palette.glass.surface,
    overflow: "hidden"
  },
  title: { color: palette.glass.ink, fontSize: 21, fontWeight: "600" },
  body: { color: palette.glass.muted, fontSize: 15, lineHeight: 24 }
});
function ComponentLicenses({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState<string>();
  const notices: typeof import("../../assets/offline-chords-notices.json") = require("../../assets/offline-chords-notices.json");
  return (
    <Sheet musical title={t("LocalChordsLicenses")} onClose={onClose}>
      {notices.components.map((component) => {
        const open = expanded === component.id;
        return (
          <View key={component.id}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: open }}
              onPress={() => setExpanded(open ? undefined : component.id)}
              style={styles.settingRow}
            >
              <View style={styles.rowWords}>
                <Text style={styles.rowLabel}>{component.name}</Text>
                <Text style={styles.rowHint}>{component.license}</Text>
              </View>
              <MaterialCommunityIcons
                name={open ? "chevron-up" : "chevron-down"}
                size={20}
                color={palette.glass.muted}
              />
            </Pressable>
            {open && (
              <View style={styles.privacyPaper}>
                {component.documents.map(({ sha256, name }, index) => (
                  <Text key={index} selectable style={styles.licenseText}>
                    {name}
                    {"\n"}
                    {
                      notices.documents.find((doc) => doc.sha256 === sha256)
                        ?.text
                    }
                  </Text>
                ))}
              </View>
            )}
          </View>
        );
      })}
    </Sheet>
  );
}

export default Settings;
