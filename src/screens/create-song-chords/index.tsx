import { isCatalogPage } from "../../components/song-autofill/catalog-page";
import {
  chordNotationPattern,
  createSongEditorState,
  isChordLine,
  isSectionBoundary,
  songContentFromEditor
} from "../song/chords";
// src/screens/create-song-chords/index.tsx
import {
  useFocusEffect,
  useRoute,
  RouteProp,
  usePreventRemove,
  NavigationAction
} from "@react-navigation/native";
import { Formik, FormikHelpers, useFormikContext } from "formik";
import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import { useTranslation } from "react-i18next";
import {
  Alert,
  ActivityIndicator,
  Image,
  Keyboard,
  Linking,
  Modal,
  NativeModules,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text as NativeText,
  View,
  useWindowDimensions
} from "react-native";
import { TextInput } from "../../components/fields/themed-text-input";
import {
  SafeAreaProvider,
  SafeAreaView,
  useSafeAreaInsets
} from "react-native-safe-area-context";
import Text from "../../components/styled-text";
import MaterialCommunityIcons from "react-native-vector-icons/MaterialCommunityIcons";
import TextField from "../../components/fields/text-field";
import initialValues from "./formik/initial-values";
import onSubmit from "./formik/on-sabmit";
import { songFormValidator } from "./formik/validation-schema";
import { useNavigation } from "@react-navigation/native";
import { NavigationProp, RootStackParamList } from "@/router";
import palette from "@/theme/palette";
import { ISong } from "@/@interfaces";
import { usePreferences, SongPreferences } from "../../components/preferences";

import { Action } from "../song/tools";
import { fileCanceled, readSongCover } from "../../components/library-files";

// интерфейс для формы
export interface FormValues {
  id: number;
  title: string;
  cover: string;
  capo?: number;
  tempo?: number;
  tablature?: SongPreferences["tablature"];
  chordTiming?: SongPreferences["chordTiming"];
  rhythm?: Pick<
    SongPreferences,
    "strum" | "strumMeter" | "strumDivision" | "strumPreset" | "rhythmSections"
  >;
  sourceTuning?: string;
  contentSource?: SongPreferences["contentSource"];
  content: string;
  youtube_music: string;
  youtobe_lesson: string;
  fk_band: { id: string; name: string; search_text_lower: string };
}
interface ICreateChordSongProps {
  song?: ISong;
  setIsEdit?: (_: boolean) => void;
  exitAllowed?: { current: boolean };
}

export function SongEditorGuard({
  allowLeave,
  pendingExit,
  busy = false,
  onCancelCover
}: {
  allowLeave: { current: boolean };
  pendingExit: { current: NavigationAction | null };
  busy?: boolean;
  onCancelCover: () => void;
}) {
  const formik = useFormikContext<FormValues>();
  const navigation = useNavigation<NavigationProp>();
  const { t } = useTranslation();
  const changed =
    formik.dirty ||
    (!formik.values.id &&
      [
        formik.values.title,
        formik.values.content,
        formik.values.cover,
        formik.values.fk_band.name
      ].some((value) => !!value.trim()));
  usePreventRemove(
    (changed || busy) && !allowLeave.current,
    ({ data: { action } }) => {
      if (allowLeave.current) {
        navigation.dispatch(action);
        return;
      }
      if (formik.isSubmitting) return;
      if (busy) {
        Alert.alert(t("ChangeSongCover"), t("FileLoading"), [
          { text: t("StayInEditor"), style: "cancel" },
          { text: t("Cancel"), onPress: onCancelCover }
        ]);
        return;
      }
      Alert.alert(t("UnsavedSong"), undefined, [
        { text: t("StayInEditor"), style: "cancel" },
        {
          text: t("DiscardChanges"),
          style: "destructive",
          onPress: () => {
            pendingExit.current = null;
            allowLeave.current = true;
            navigation.dispatch(action);
          }
        },
        {
          text: t("SaveSong"),
          onPress: () => {
            pendingExit.current = action;
            const clear = () => {
              if (pendingExit.current === action) pendingExit.current = null;
            };
            void formik.submitForm().then(clear, clear);
          }
        }
      ]);
    }
  );
  return null;
}

type LyricsViewport = {
  onFocus?: () => void;
  availableHeight?: number;
};

const StyledLyricsInput = memo(function StyledLyricsInput({
  value,
  onFocus,
  availableHeight,
  onChangeText,
  onBlur,
  editable,
  expanded = false,
  inputRef
}: LyricsViewport & {
  value: string;
  onChangeText: (text: string) => void;
  onBlur: () => void;
  editable: boolean;
  expanded?: boolean;
  inputRef?: React.RefObject<TextInput | null>;
}) {
  const { t } = useTranslation();
  const { height } = useWindowDimensions();
  const previewHeight = Math.min(360, height * 0.44, availableHeight ?? height);
  const android = Platform.OS === "android";
  const styled =
    value.length <= 50000 && value.split("\n", 2501).length <= 2500;
  const highlighted = useMemo(
    () =>
      styled &&
      value.split("\n").map((line, index) => {
        const section = isSectionBoundary(line);
        const chords = !section && isChordLine(line);
        const parts = chords
          ? line.split(/(\s+|[|:]+)/)
          : line.split(/(\[[^\[\]]+\])/);
        return (
          <React.Fragment key={index}>
            {index > 0 ? "\n" : ""}
            {parts.map((part, partIndex) => {
              const chord = chords
                ? chordNotationPattern.test(part)
                : !section &&
                  /^\[.*\]$/.test(part) &&
                  chordNotationPattern.test(part.slice(1, -1));
              return chord ? (
                <NativeText key={partIndex} style={styles.lyricsChord}>
                  {part}
                </NativeText>
              ) : (
                part
              );
            })}
          </React.Fragment>
        );
      }),
    [styled, value]
  );
  const input = (
    <TextInput
      ref={inputRef}
      testID={expanded ? "lyrics-input" : "lyrics-inline-input"}
      multiline
      scrollEnabled={!styled}
      accessibilityLabel={t("ChordsLyrics")}
      value={value}
      editable={editable}
      onChangeText={onChangeText}
      onFocus={onFocus}
      onBlur={onBlur}
      placeholder={t("PasteSongHint")}
      placeholderTextColor={palette.glass.muted}
      selectionColor={android ? palette.glass.edge : palette.glass.accent}
      selectionHandleColor={palette.glass.accent}
      cursorColor={palette.glass.accent}
      underlineColorAndroid="transparent"
      autoCorrect={false}
      autoCapitalize="none"
      keyboardAppearance="dark"
      textAlignVertical="top"
      textBreakStrategy="simple"
      style={[
        styles.lyricsText,
        styled ? styles.lyricsInputOverlay : styles.lyricsInputPlain,
        !styled && !expanded && { height: previewHeight }
      ]}
    />
  );
  if (!styled) return input;
  return (
    <ScrollView
      testID={expanded ? "lyrics-expanded-scroll" : "lyrics-inline-scroll"}
      nestedScrollEnabled
      keyboardShouldPersistTaps="handled"
      style={
        expanded
          ? styles.flex
          : [styles.lyricsPreview, { maxHeight: previewHeight }]
      }
    >
      <View style={styles.lyricsSurface}>
        <View
          style={android ? styles.lyricsHighlight : undefined}
          pointerEvents="none"
          accessible={false}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <NativeText textBreakStrategy="simple" style={styles.lyricsText}>
            {highlighted}
            {"\u200b"}
          </NativeText>
        </View>
        {input}
      </View>
    </ScrollView>
  );
});

function InlineLyricsInput({
  content,
  onFocus,
  availableHeight,
  onChange,
  onBlur,
  editable
}: LyricsViewport & {
  content: string;
  onChange: (text: string) => void;
  onBlur: () => void;
  editable: boolean;
}) {
  const previous = useRef<{
    content: string;
    state: ReturnType<typeof createSongEditorState>;
  } | null>(null);
  if (!previous.current || previous.current.content !== content)
    previous.current = { content, state: createSongEditorState(content, true) };
  const { state } = previous.current;
  return (
    <StyledLyricsInput
      value={state.text}
      onFocus={onFocus}
      availableHeight={availableHeight}
      onChangeText={(text) => {
        const next = songContentFromEditor(content, text, state);
        previous.current = { content: next, state };
        onChange(next);
      }}
      onBlur={onBlur}
      editable={editable}
    />
  );
}

const CreateChordSong: React.FC<ICreateChordSongProps> = memo(
  ({ song, setIsEdit, exitAllowed }: ICreateChordSongProps) => {
    const route = useRoute<RouteProp<RootStackParamList, "createSong">>();
    const example = !song && route.params?.example;
    const { t } = useTranslation();
    const [coverBusy, setCoverBusy] = useState(false);
    const coverPending = useRef(false);
    const pendingSave = useRef<ReturnType<typeof onSubmit> | null>(null);
    const coverRequest = useRef<AbortController | null>(null);
    const cancelCover = () => {
      coverRequest.current?.abort();
      coverRequest.current = null;
      coverPending.current = false;
      setCoverBusy(false);
    };
    useEffect(
      () => () => {
        coverRequest.current?.abort();
        coverRequest.current = null;
      },
      []
    );
    const { width, height } = useWindowDimensions();
    const insets = useSafeAreaInsets();
    const form = useRef<View>(null);
    const lyricsInput = useRef<TextInput>(null);
    const [editingLyrics, setEditingLyrics] = useState(false);
    const [lyricsDraft, setLyricsDraft] = useState("");
    const lyricsState = useRef<
      ReturnType<typeof createSongEditorState> | undefined
    >(undefined);
    const [formTop, setFormTop] = useState(0);
    const formScroll = useRef<ScrollView>(null);
    const lyricsFocused = useRef(false);
    const [lyricsHeight, setLyricsHeight] = useState<number>();
    const revealLyrics = useCallback(() => {
      if (lyricsFocused.current)
        formScroll.current?.scrollToEnd({ animated: false });
    }, []);
    useEffect(() => {
      const shown = Keyboard.addListener("keyboardDidShow", revealLyrics);
      return () => shown.remove();
    }, [revealLyrics]);
    const navigation = useNavigation<NavigationProp>();
    const localExitAllowed = useRef(false);
    const allowLeave = exitAllowed ?? localExitAllowed;
    const pendingExit = useRef<NavigationAction | null>(null);
    const [initialValuesState, setInitialValuesState] =
      useState<FormValues>(initialValues);
    const validate = useMemo(
      () => songFormValidator(t, initialValuesState),
      [t, initialValuesState]
    );
    useFocusEffect(
      useCallback(() => {
        if (song && song.id) {
          const { band_name, band_id, ...songProps } = song;
          setInitialValuesState({
            ...initialValues,
            ...songProps,
            content: songProps.content ?? "",
            youtube_music: songProps.youtube_music ?? "",
            youtobe_lesson: songProps.youtobe_lesson ?? "",
            tempo: usePreferences.getState().songs[song.id]?.tempo,
            sourceTuning:
              usePreferences.getState().songs[song.id]?.sourceTuning,
            cover: usePreferences.getState().songs[song.id]?.cover ?? "",
            contentSource:
              usePreferences.getState().songs[song.id]?.contentSource,
            fk_band: {
              name: band_name ?? "",
              id: band_id?.toString() ?? "",
              search_text_lower: (band_name ?? "").toLowerCase()
            }
          });
        } else {
          setInitialValuesState(
            example
              ? {
                  ...initialValues,
                  title: t("ExampleTitle"),
                  content: t("ExampleLyrics")
                }
              : {
                  ...initialValues,
                  ...route.params?.draft,
                  content: route.params?.draft?.content ?? ""
                }
          );
        }
      }, [song, example, route.params?.draft, t])
    );
    const handleSubmit = (
      values: FormValues,
      actions: FormikHelpers<FormValues>
    ) => {
      if (pendingSave.current) return pendingSave.current;
      if (coverPending.current || allowLeave.current) {
        actions.setSubmitting(false);
        return;
      }
      const finish = (fallback: () => void) => {
        allowLeave.current = true;
        const action = pendingExit.current;
        pendingExit.current = null;
        if (action) navigation.dispatch(action);
        else fallback();
      };
      const operation = onSubmit(
        actions,
        values,
        {
          replace: (...args) =>
            finish(() => {
              navigation.replace(...args);
              if (
                !example &&
                (Platform.OS === "ios" || Platform.OS === "android")
              )
                NativeModules.FreeTuneReview?.songSaved?.();
            })
        },
        () => finish(() => setIsEdit?.(false)),
        initialValuesState
      ).finally(() => {
        pendingSave.current = null;
        actions.setSubmitting(false);
      });
      pendingSave.current = operation;
      return operation;
    };

    return (
      <View
        ref={form}
        style={[
          styles.flex,
          { paddingLeft: insets.left, paddingRight: insets.right }
        ]}
        onLayout={() => form.current?.measureInWindow((_, y) => setFormTop(y))}
      >
        <KeyboardAvoidingView
          style={styles.flex}
          behavior={Platform.OS === "ios" ? "padding" : "height"}
          keyboardVerticalOffset={formTop}
        >
          <Formik
            initialValues={initialValuesState}
            enableReinitialize
            validate={validate}
            onSubmit={handleSubmit}
          >
            {(formik) => (
              <View style={styles.flex}>
                <SongEditorGuard
                  allowLeave={allowLeave}
                  pendingExit={pendingExit}
                  busy={coverBusy}
                  onCancelCover={cancelCover}
                />
                <ScrollView
                  ref={formScroll}
                  onLayout={({ nativeEvent }) => {
                    const height = nativeEvent.layout.height;
                    setLyricsHeight(
                      Math.max(0, height - styles.container.paddingBottom)
                    );
                    revealLyrics();
                  }}
                  onContentSizeChange={revealLyrics}
                  style={styles.flex}
                  contentContainerStyle={styles.container}
                  keyboardShouldPersistTaps="handled"
                  keyboardDismissMode="on-drag"
                  showsVerticalScrollIndicator={false}
                >
                  <View style={styles.identity}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t("ChangeSongCover")}
                      accessibilityState={{
                        disabled: coverBusy || formik.isSubmitting,
                        busy: coverBusy
                      }}
                      disabled={coverBusy || formik.isSubmitting}
                      style={[styles.cover, width < 360 && styles.coverNarrow]}
                      onPress={() => {
                        const changeCover = async (rotate = false) => {
                          const request = new AbortController();
                          coverRequest.current = request;
                          coverPending.current = true;
                          setCoverBusy(true);
                          try {
                            const cover = await readSongCover(
                              rotate ? formik.values.cover : undefined,
                              rotate,
                              request.signal
                            );
                            if (
                              coverRequest.current === request &&
                              !request.signal.aborted
                            )
                              await formik.setFieldValue("cover", cover);
                          } catch (error) {
                            if (
                              coverRequest.current === request &&
                              !fileCanceled(error)
                            )
                              Alert.alert(t("CoverError"), t("CoverErrorHint"));
                          } finally {
                            if (coverRequest.current === request) {
                              coverRequest.current = null;
                              coverPending.current = false;
                              setCoverBusy(false);
                            }
                          }
                        };
                        if (!formik.values.cover) {
                          void changeCover();
                          return;
                        }
                        Alert.alert(
                          t("ChangeSongCover"),
                          undefined,
                          [
                            {
                              text: t("ChangeSongCover"),
                              onPress: () => void changeCover()
                            },
                            {
                              text: t("RotateCover"),
                              onPress: () => void changeCover(true)
                            },
                            {
                              text: t("ResetCover"),
                              onPress: () =>
                                void formik.setFieldValue("cover", "")
                            },
                            ...(Platform.OS === "ios"
                              ? [
                                  {
                                    text: t("Cancel"),
                                    style: "cancel" as const
                                  }
                                ]
                              : [])
                          ],
                          { cancelable: true }
                        );
                      }}
                    >
                      <Image
                        source={
                          formik.values.cover
                            ? { uri: formik.values.cover }
                            : require("../../../assets/images/screen-background/gold-splash.webp")
                        }
                        style={StyleSheet.absoluteFill}
                        resizeMode="cover"
                      />
                      <View style={styles.coverEdit} pointerEvents="none">
                        {coverBusy ? (
                          <ActivityIndicator
                            size="small"
                            color={palette.gold.ink}
                          />
                        ) : (
                          <MaterialCommunityIcons
                            name="pencil"
                            size={18}
                            color={palette.gold.ink}
                          />
                        )}
                      </View>
                    </Pressable>
                    <View style={styles.identityFields}>
                      <TextField
                        label={t("Band")}
                        placeholder={t("Band")}
                        formik={formik}
                        name="fk_band.name"
                        editable={!formik.isSubmitting}
                        onChangeText={(name) =>
                          void formik.setFieldValue("fk_band", {
                            id: "",
                            name,
                            search_text_lower: name.trim().toLowerCase()
                          })
                        }
                        style={{ container: styles.identityField }}
                      />
                      <TextField
                        label={t("SongTitle")}
                        placeholder={t("SongTitle")}
                        formik={formik}
                        name="title"
                        style={{ container: styles.identityField }}
                      />
                    </View>
                  </View>
                  {!song && route.params?.notice && (
                    <Text style={styles.importNotice}>
                      {t(route.params.notice)}
                    </Text>
                  )}
                  {(formik.values.contentSource?.name === "Internet Archive" ||
                    formik.values.contentSource?.name === "Audius" ||
                    formik.values.contentSource?.name === "Jamendo" ||
                    formik.values.contentSource?.name === "Wikimedia Commons" ||
                    formik.values.contentSource?.name === "LiveMuz" ||
                    formik.values.contentSource?.name === "UA-Zvuk" ||
                    (formik.values.contentSource &&
                      isCatalogPage(
                        formik.values.contentSource.name,
                        formik.values.contentSource.url
                      ))) &&
                    !!formik.values.contentSource.credit && (
                      <Text style={styles.importNotice}>
                        {formik.values.contentSource.credit}
                      </Text>
                    )}
                  {!!formik.values.sourceTuning && (
                    <Text style={styles.importNotice}>
                      {t("Tuning")}: {formik.values.sourceTuning}
                    </Text>
                  )}
                  <View style={styles.lyricsHeading}>
                    <Text style={styles.lyricsLabel}>{t("ChordsLyrics")}</Text>
                    {formik.values.contentSource && (
                      <Pressable
                        accessibilityRole="link"
                        accessibilityLabel={t("SongContentSource")}
                        style={styles.sourceButton}
                        onPress={() => {
                          const url = formik.values.contentSource?.url;
                          if (url)
                            void Linking.openURL(url).catch(() =>
                              Alert.alert(t("LinkOpenError"))
                            );
                        }}
                      >
                        <MaterialCommunityIcons
                          name="link-variant"
                          size={20}
                          color={palette.glass.muted}
                        />
                      </Pressable>
                    )}
                    <Action
                      compact
                      icon="arrow-expand"
                      testID="lyrics-expand"
                      label={t("EditLyrics")}
                      onPress={() => {
                        Keyboard.dismiss();
                        lyricsState.current = createSongEditorState(
                          formik.values.content,
                          true
                        );
                        setLyricsDraft(lyricsState.current.text);
                        setEditingLyrics(true);
                      }}
                    />
                  </View>
                  {!editingLyrics && (
                    <InlineLyricsInput
                      content={formik.values.content}
                      availableHeight={lyricsHeight}
                      onFocus={() => {
                        lyricsFocused.current = true;
                        revealLyrics();
                      }}
                      onChange={(content) =>
                        void formik.setFieldValue("content", content)
                      }
                      onBlur={() => {
                        lyricsFocused.current = false;
                        void formik.setFieldTouched("content");
                      }}
                      editable={!formik.isSubmitting}
                    />
                  )}
                  {!!formik.touched.content && !!formik.errors.content && (
                    <Text style={styles.fieldError}>
                      {formik.errors.content}
                    </Text>
                  )}
                </ScrollView>
                <View
                  style={[
                    styles.saveButton,
                    { paddingBottom: Math.max(insets.bottom, 12) }
                  ]}
                >
                  <Action
                    primary
                    label={t("SaveSong")}
                    onPress={() => formik.handleSubmit()}
                    disabled={formik.isSubmitting || coverBusy}
                  />
                </View>
                {editingLyrics && (
                  <Modal
                    statusBarTranslucent
                    navigationBarTranslucent
                    supportedOrientations={["portrait", "landscape"]}
                    animationType="slide"
                    onRequestClose={() => setEditingLyrics(false)}
                    onShow={() => {
                      setTimeout(() => {
                        lyricsInput.current?.focus();
                        lyricsInput.current?.setNativeProps({
                          selection: { start: 0, end: 0 }
                        });
                      }, 100);
                    }}
                  >
                    <SafeAreaProvider>
                      <SafeAreaView style={styles.editor}>
                        <KeyboardAvoidingView
                          style={styles.flex}
                          behavior={
                            Platform.OS === "ios" ? "padding" : "height"
                          }
                        >
                          <View
                            style={[
                              styles.editorHeader,
                              width > height && styles.editorHeaderCompact
                            ]}
                          >
                            <Text style={styles.editorTitle}>
                              {t("ChordsLyrics")}
                            </Text>
                            <Action
                              compact
                              icon="arrow-collapse"
                              label={t("CollapseEditor")}
                              onPress={() => {
                                Keyboard.dismiss();
                                setEditingLyrics(false);
                              }}
                            />
                          </View>
                          <StyledLyricsInput
                            inputRef={lyricsInput}
                            expanded
                            value={lyricsDraft}
                            editable={!formik.isSubmitting}
                            onChangeText={(text) => {
                              if (!formik.isSubmitting) {
                                setLyricsDraft(text);
                                void formik.setFieldValue(
                                  "content",
                                  songContentFromEditor(
                                    formik.values.content,
                                    text,
                                    lyricsState.current
                                  )
                                );
                              }
                            }}
                            onBlur={() =>
                              void formik.setFieldTouched("content")
                            }
                          />
                        </KeyboardAvoidingView>
                      </SafeAreaView>
                    </SafeAreaProvider>
                  </Modal>
                )}
              </View>
            )}
          </Formik>
        </KeyboardAvoidingView>
      </View>
    );
  }
);

const styles = StyleSheet.create({
  editor: { flex: 1, backgroundColor: palette.glass.control },
  editorHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 12,
    borderBottomWidth: 1,
    borderColor: palette.glass.surfaceEdge
  },
  editorTitle: {
    flex: 1,
    color: palette.glass.ink,
    fontSize: 18,
    fontWeight: "600"
  },
  editorHeaderCompact: { paddingVertical: 4 },
  lyricsHeading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginBottom: 8
  },
  lyricsLabel: { flex: 1, color: palette.glass.muted, fontSize: 14 },
  lyricsPreview: {
    flexGrow: 0,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: palette.glass.surfaceEdge,
    backgroundColor: palette.glass.surface
  },
  lyricsSurface: { minHeight: 100, padding: 16 },
  // Android can draw glyphs for the editable layer even with transparent ink.
  lyricsHighlight: { zIndex: 1 },
  lyricsInputOverlay: {
    ...StyleSheet.absoluteFillObject,
    padding: 16,
    color: palette.colors.transparent
  },
  lyricsChord: { color: palette.glass.play },
  lyricsInputPlain: { flex: 1, minHeight: 100, padding: 16 },
  lyricsText: {
    color: palette.glass.ink,
    fontSize: 16,
    lineHeight: 26,
    includeFontPadding: false,
    fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace"
  },
  fieldError: { color: palette.error.main, marginTop: 8, fontSize: 13 },
  identity: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginBottom: 20
  },
  identityFields: { flex: 1, minWidth: 0, gap: 12 },
  identityField: { marginBottom: 0 },
  coverNarrow: { width: 88 },
  cover: {
    width: 112,
    height: 148,
    borderRadius: 16,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: palette.glass.edge
  },
  coverEdit: {
    position: "absolute",
    right: 6,
    bottom: 6,
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: palette.glass.accent,
    borderWidth: 1,
    borderColor: palette.gold.top
  },
  sourceButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center"
  },
  importNotice: {
    color: palette.glass.muted,
    fontSize: 13,
    lineHeight: 20,
    marginBottom: 16
  },
  flex: { flex: 1, display: "flex", flexDirection: "column" },
  container: {
    padding: 20,
    paddingBottom: 12,
    flexGrow: 1,
    width: "100%",
    maxWidth: 720,
    alignSelf: "center"
  },
  saveButton: {
    paddingTop: 12,
    paddingHorizontal: 20,
    borderTopWidth: 1,
    borderTopColor: palette.glass.edge,
    backgroundColor: palette.glass.control,
    width: "100%",
    maxWidth: 720,
    alignSelf: "center"
  }
});
export default CreateChordSong;
