import { validationSchema } from "./validation-schema";
import { fitsSongRow } from "@/@interfaces";
import { NavigationProp } from "@/router";
import { t } from "../../../locales";
import { Alert } from "react-native";
import { db } from "@/components/database";
import { FormikHelpers } from "formik";
import type { FormValues } from "..";
import {
  sourceMetadata,
  sourceSong,
  sourceTempo
} from "../../../components/song-autofill/source-metadata";
import {
  isTablaturePreview,
  tablatureText
} from "../../../components/tablature";
import {
  defaultSongPreferences,
  normalizeRhythm,
  songPreferencesForWrite,
  SongPreferences,
  suspendPreferenceSaving,
  usePreferences,
  writePreferences
} from "../../../components/preferences";

function editedRhythm(
  before: FormValues["rhythm"],
  after: FormValues["rhythm"],
  saved: FormValues["rhythm"]
) {
  if (!saved) return after;
  if (before === after) return;
  // Unchanged instructions must not undo manual choices in the song tools.
  const oldSections = before?.rhythmSections ?? {};
  const newSections = after?.rhythmSections ?? {};
  const newBase = normalizeRhythm(after);
  const rhythmSections = { ...saved.rhythmSections };
  for (const key of Object.keys(oldSections))
    if (!Object.hasOwn(newSections, key)) delete rhythmSections[key];
  for (const [key, section] of Object.entries(newSections))
    if (JSON.stringify(section) !== JSON.stringify(oldSections[key]))
      rhythmSections[key] = section;
  return JSON.stringify(normalizeRhythm(before)) === JSON.stringify(newBase)
    ? { rhythmSections }
    : { ...newBase, rhythmSections };
}

const onSabmit = async (
  _actions: FormikHelpers<FormValues>,
  {
    fk_band,
    id,
    cover,
    contentSource,
    capo,
    tempo,
    rhythm,
    chordTiming,
    tablature,
    sourceTuning,
    ...values
  }: FormValues,
  navigation: Pick<NavigationProp, "replace">,
  setIsEdit?: (_: boolean) => void,
  original?: FormValues
) => {
  let resume: ReturnType<typeof suspendPreferenceSaving> | undefined;
  let persisted: Record<string, SongPreferences> | undefined;
  let savedId = id;
  try {
    const performer = fk_band?.name.trim() ?? "";
    await validationSchema(
      t,
      original?.id === id ? original : undefined
    ).validate({ ...values, fk_band }, { strict: true });
    const savedTab = id
      ? usePreferences.getState().songs[id]?.tablature
      : undefined;
    // Generated ASCII previews omit timing detail. Re-parsing them on a
    // title change would replace the exact stored notes with approximations.
    const preview = savedTab && isTablaturePreview(values.content, savedTab);
    const editing = id && original?.id === id;
    const previous =
      !preview &&
      original &&
      original.id === id &&
      original.content !== values.content
        ? sourceMetadata(original.content)
        : undefined;
    // Apply a changed declaration before parsing the score so both use the same tempo.
    if (previous && tempo !== undefined) {
      const declared = sourceTempo(values.content);
      if (declared !== undefined && declared !== previous.tempo)
        tempo = declared;
    }
    const imported = preview ? undefined : sourceSong(values.content, tempo);
    const score = tablature !== undefined ? tablature : imported?.tablature;
    if (imported?.content) values.content = imported.content;
    else if (score) values.content = tablatureText(score);
    // A generated preview can be longer than the validated ASCII source.
    if (
      !fitsSongRow({
        title: values.title,
        content: values.content,
        band_name: performer,
        youtube_music: original?.youtube_music,
        youtobe_lesson: original?.youtobe_lesson
      })
    ) {
      Alert.alert(t("FileTooLarge"));
      return false;
    }
    const savedTempo = tablature?.unmetered
      ? tablature.tempo
      : (tempo ?? imported?.tempo);
    const metadata = {
      cover,
      contentSource,
      ...(savedTempo !== undefined ? { tempo: savedTempo } : {}),
      ...(chordTiming ? { chordTiming } : {}),
      ...(score !== undefined ? { tablature: score } : {}),
      ...(capo !== undefined ? { capo, transpose: 0 } : {}),
      ...(sourceTuning ? { sourceTuning } : {})
    };
    resume = suspendPreferenceSaving();
    const { merge } = resume;
    await new Promise<void>((resolve, reject) =>
      db.transaction(
        (tx) => {
          const saveSong = (bandId: string | number | null) => {
            const saveMetadata = (songId: number) => {
              savedId = songId;
              const state = usePreferences.getState();
              const candidate = {
                ...defaultSongPreferences,
                ...state.songs[songId],
                ...rhythm,
                ...editedRhythm(
                  previous ? previous.rhythm : imported?.rhythm,
                  imported?.rhythm,
                  rhythm ?? (editing ? state.songs[songId] : undefined)
                ),
                ...metadata
              };
              const preferences = songPreferencesForWrite(candidate);
              persisted = { [songId]: preferences };
              writePreferences(tx, {
                ...state,
                songs: { ...state.songs, ...persisted }
              });
            };
            const data = [
              values.title,
              values.content,
              bandId,
              values.title.toLowerCase()
            ];
            if (id)
              tx.executeSql(
                "UPDATE songs SET title = ?, content = ?, band_id = ?, search_text_lower = ? WHERE id = ?",
                [...data, id],
                (_, result) => {
                  if (result.rowsAffected !== 1) throw new Error("SongMissing");
                  saveMetadata(id);
                }
              );
            else
              tx.executeSql(
                "INSERT INTO songs (title, content, band_id, search_text_lower) VALUES (?, ?, ?, ?)",
                data,
                (_, result) => saveMetadata(result.insertId)
              );
          };
          if (!performer || fk_band.id) {
            saveSong(performer ? fk_band.id : null);
            return;
          }
          tx.executeSql(
            "SELECT id FROM bands WHERE search_text_lower = ? LIMIT 1",
            [performer.toLowerCase()],
            (_, result) => {
              if (result.rows.length) saveSong(result.rows.item(0).id);
              else
                tx.executeSql(
                  "INSERT INTO bands (name, search_text_lower) VALUES (?, ?)",
                  [performer, performer.toLowerCase()],
                  (_, band) => saveSong(band.insertId)
                );
            }
          );
        },
        reject,
        resolve
      )
    );
    usePreferences.setState((state) => ({
      songs: {
        ...state.songs,
        [savedId]: merge(savedId, persisted?.[savedId])
      }
    }));
  } catch (error) {
    persisted = undefined;
    console.error(error);
    Alert.alert(
      t(
        error instanceof Error && error.message === "SongMissing"
          ? "SongMissing"
          : "ErrorSavingSong"
      )
    );
    return false;
  } finally {
    resume?.(persisted);
  }
  if (id) setIsEdit?.(false);
  else navigation.replace("Song", { id: String(savedId) });
  return true;
};
export default onSabmit;
