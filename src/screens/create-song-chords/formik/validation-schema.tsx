import { fitsSongRow, songFieldLimits } from "@/@interfaces";
import type { FormValues } from "..";
import * as Yup from "yup";
import { validateYupSchema, yupToFormErrors } from "formik";

export const validationSchema = (
  t: typeof import("i18next").t,
  original?: FormValues
) => {
  const previous = original?.id ? original : undefined;
  const field = (key: keyof typeof songFieldLimits, oldValue?: string) =>
    Yup.string().test(
      "max",
      t("FileTooLarge"),
      (value, context) =>
        !value ||
        value.length <= songFieldLimits[key] ||
        (!!previous &&
          context.originalValue === oldValue &&
          value.length <= 400000)
    );
  const requiredField = (key: "title" | "content") =>
    field(key, previous?.[key])
      .required(t("FieldRequired"))
      .test("nonblank", t("FieldRequired"), (value) => !!value.trim());
  return Yup.object()
    .shape({
      title: requiredField("title"),
      content: requiredField("content"),
      fk_band: Yup.object({ name: field("band_name", previous?.fk_band.name) })
    })
    .test("compatibility-budget", t("FileTooLarge"), (value, context) => {
      return (
        fitsSongRow({
          title: value.title,
          content: value.content,
          band_name: value.fk_band?.name,
          youtube_music: previous?.youtube_music,
          youtobe_lesson: previous?.youtobe_lesson
        }) || context.createError({ path: "title", message: t("FileTooLarge") })
      );
    });
};

// Formik normalizes every nested value before calling Yup. Imported scores
// and chord timing are read-only in this form and can contain thousands of notes.
export function songFormValidator(
  t: typeof import("i18next").t,
  original: FormValues
) {
  const schema = validationSchema(t, original);
  return async ({ title, content, fk_band }: FormValues) => {
    try {
      await validateYupSchema({ title, content, fk_band }, schema);
      return {};
    } catch (error) {
      if (!Yup.ValidationError.isError(error)) throw error;
      return yupToFormErrors<FormValues>(error);
    }
  };
}
