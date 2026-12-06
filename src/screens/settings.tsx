import {
  Alert,
  Image,
  Pressable,
  Linking,
  ScrollView,
  StyleSheet,
  TextInput,
  Keyboard,
  View,
  useWindowDimensions
} from "react-native";
import Text from "../components/styled-text";
import LinearGradient from "react-native-linear-gradient";
import MaterialCommunityIcons from "react-native-vector-icons/MaterialCommunityIcons";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { changeLanguage, langs, languageName, languages } from "../locales";
import { Action, Sheet } from "./song/tools";
import { useSupport } from "../components/support";
import palette from "../theme/palette";
import { usePreferences } from "../components/preferences";
import {
  exportLibrary,
  fileCanceled,
  parseLibraryBackupAsync,
  readLibraryFile,
  restoreLibrary
} from "../components/library-files";
const normalizeSearch = (value: string) =>
  value.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "");

const Settings: React.FC = () => {
  const { t, i18n } = useTranslation();
  const { height } = useWindowDimensions();
  const lyricsConsent = usePreferences((state) => state.lyricsCloudConsent);
  const guitarHaptics = usePreferences((state) => state.guitarHaptics);
  const guitarHapticStrength = usePreferences(
    (state) => state.guitarHapticStrength
  );
  const guitarTension = usePreferences((state) => state.guitarTension);
  const guitarSensitivity = usePreferences((state) => state.guitarSensitivity);
  const updatePreferences = usePreferences((state) => state.update);
  const [backup, setBackup] = useState(false);
  const [busy, setBusy] = useState(false);
  const operation = useRef<{ controller?: AbortController } | null>(null);
  useEffect(
    () => () => {
      operation.current?.controller?.abort();
      operation.current = null;
    },
    []
  );
  const [pending, setPending] = useState<Awaited<
    ReturnType<typeof parseLibraryBackupAsync>
  > | null>(null);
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
      if (operation.current === task && !fileCanceled(error))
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
  const [privacy, setPrivacy] = useState(false);
  const [language, setLanguage] = useState(false);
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
  const { availableLanguages, plannedLanguages } = useMemo(() => {
    const availableLanguages: typeof languages = [];
    const plannedLanguages: typeof languages = [];
    for (const entry of languageIndex) {
      if (entry.text.includes(search)) {
        (entry.available ? availableLanguages : plannedLanguages).push(
          entry.item
        );
      }
    }
    return { availableLanguages, plannedLanguages };
  }, [languageIndex, search]);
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
          setSavingLanguage(true);
          try {
            await changeLanguage(item.code);
            Keyboard.dismiss();
            setLanguage(false);
          } catch {
            Alert.alert(t("ErrorSavingItem"));
          } finally {
            setSavingLanguage(false);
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
    <ScrollView contentContainerStyle={styles.container}>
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
          {(
            [
              [
                "GuitarHapticStrength",
                "guitarHapticStrength",
                guitarHapticStrength
              ],
              ["GuitarTension", "guitarTension", guitarTension],
              ["GuitarSensitivity", "guitarSensitivity", guitarSensitivity]
            ] as const
          ).map(([label, key, value]) => (
            <View key={key} style={[styles.settingRow, styles.rowDivider]}>
              <Text style={[styles.rowWords, styles.rowLabel]}>{t(label)}</Text>
              {([-1, 1] as const).map((direction) => (
                <React.Fragment key={direction}>
                  {direction > 0 && (
                    <Text style={styles.value}>{Math.round(value * 100)}%</Text>
                  )}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      t(label) + (direction < 0 ? " −" : " +")
                    }
                    disabled={direction < 0 ? value <= 0 : value >= 1}
                    onPress={() =>
                      updatePreferences({
                        [key]:
                          Math.max(
                            0,
                            Math.min(
                              100,
                              Math.round(value * 100) + direction * 5
                            )
                          ) / 100
                      })
                    }
                    style={({ pressed }) => [
                      styles.rowIcon,
                      styles.guitarAdjustment,
                      pressed && styles.pressed
                    ]}
                  >
                    <MaterialCommunityIcons
                      name={direction < 0 ? "minus" : "plus"}
                      size={20}
                      color={palette.glass.accent}
                    />
                  </Pressable>
                </React.Fragment>
              ))}
            </View>
          ))}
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
                setLanguage(true);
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
                onPress={item.onPress}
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
                  {!!item.hint && (
                    <Text style={styles.rowHint}>{item.hint}</Text>
                  )}
                </View>
                {!!item.value && <Text style={styles.value}>{item.value}</Text>}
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
        onPress={() => useSupport.setState({ visible: true })}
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
        <Sheet musical title={t("language")} onClose={() => setLanguage(false)}>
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

          {!!availableLanguages.length && (
            <Text style={styles.languageSection}>{t("LanguageAvailable")}</Text>
          )}
          {availableLanguages.map((item) => languageRow(item, true))}
          {!!plannedLanguages.length && (
            <>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{
                  expanded: showPlanned || !!search,
                  disabled: !!search
                }}
                disabled={!!search}
                onPress={() => setShowPlanned(!showPlanned)}
                style={styles.languageRow}
              >
                <Text style={styles.languageSection}>
                  {t("LanguagePlanned")} · {plannedLanguages.length}
                </Text>
                <MaterialCommunityIcons
                  name={showPlanned || search ? "chevron-up" : "chevron-down"}
                  size={22}
                  color={palette.glass.accent}
                />
              </Pressable>
              {(showPlanned || !!search) && (
                <>
                  <Text style={styles.body}>{t("LanguagePlannedHint")}</Text>
                  {plannedLanguages.map((item) => languageRow(item, false))}
                </>
              )}
            </>
          )}
          {!availableLanguages.length && !plannedLanguages.length && (
            <Text style={styles.body}>{t("LanguageNoResults")}</Text>
          )}
        </Sheet>
      )}
      <Text style={[styles.body, styles.footer]}>
        FreeTune · {t("DeveloperName")}
      </Text>
      {backup && (
        <Sheet
          musical
          title={t("LibraryBackup")}
          onClose={() => {
            if (busy && !operation.current?.controller) return;
            operation.current?.controller?.abort();
            operation.current = null;
            setBusy(false);
            setBackup(false);
            setPending(null);
          }}
        >
          <Image
            source={
              pending
                ? require("../../assets/images/gold-restore.webp")
                : require("../../assets/images/gold-cloud.webp")
            }
            style={[styles.hero, height < 500 && styles.compactHero]}
          />
          <Text style={styles.heroBody}>{t("BackupHint")}</Text>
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
                onPress={() =>
                  void fileAction(async () => {
                    const result = await restoreLibrary(pending);
                    setPending(null);
                    Alert.alert(t("RestoreDone"), t("RestoreResult", result));
                  })
                }
              />
              <Action
                glass
                label={t("Cancel")}
                disabled={busy}
                onPress={() => setPending(null)}
              />
            </>
          ) : (
            <>
              <Action
                glass
                primary
                label={t(busy ? "FileLoading" : "ExportLibrary")}
                disabled={busy}
                onPress={() =>
                  void fileAction(async () => {
                    await exportLibrary();
                    Alert.alert(t("BackupSaved"));
                  })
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
                    if (!signal?.aborted) setPending(songs);
                  }, true)
                }
              />
            </>
          )}
        </Sheet>
      )}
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
            {t("PrivacyText")
              .split("\n\n")
              .map((paragraph, index) => (
                <Text key={index} selectable style={styles.privacyText}>
                  {paragraph}
                </Text>
              ))}
          </View>
          {lyricsConsent !== 0 && (
            <Action
              glass
              label={t("LyricsRevokeConsent")}
              onPress={() =>
                usePreferences.getState().update({ lyricsCloudConsent: 0 })
              }
            />
          )}
        </Sheet>
      )}
    </ScrollView>
  );
};
const styles = StyleSheet.create({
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
  guitarAdjustment: { width: 44, height: 44, borderRadius: 22 },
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
  heroBody: {
    color: palette.glass.ink,
    fontSize: 17,
    lineHeight: 26,
    textAlign: "center",
    marginBottom: 8
  },
  compactHero: { width: 90, height: 90, marginTop: 0, marginBottom: 0 },
  hero: {
    alignSelf: "center",
    width: 164,
    height: 164,
    marginTop: 16,
    marginBottom: 10
  },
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
export default Settings;
