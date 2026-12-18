"""Local PC transcription worker. Run via Separate.cmd --ensemble."""
import hashlib
import os
import sys
import tempfile
import zipfile
from functools import partial
from pathlib import Path

import torch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "stems"))

import gaps_onsets
import strum_detector
from chord_spectrum import review_grips
from consensus_review import revise_consensus
from gtp_pilot import load_riley
from gtp_predict import predict
from joint_guitar import joint_review
from score import decode_score, transcribe
from stem_gtp import adapt_stem
from string_sweep import revise
from weak_attacks import recover

CACHE = Path.home()/".cache"/"freetune-stems"/"pc-ensemble-v1"
REV = "1004eabb386670aa2336d9375019b0b0b502ac7a"
ARCHIVE_SHA = "4da093d7ff66bbf13de1f87e0001dd02eb802fb4207be753876efe3ab3c6c9e3"


def prepare_gtp(directory):
    # Use the pinned upstream model and postprocessor. The small frontend
    # uses torch.stft and the mel matrix already in the verified checkpoint.
    with (CACHE/REV).open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != ARCHIVE_SHA:
            raise ValueError("Unexpected GTP archive")
        with zipfile.ZipFile(stream) as archive:
            for name in ("gtp/log.py", "gtp/stage1/model/kong.py", "gtp/stage1/postprocess.py"):
                source = archive.read(f"gtp-{REV}/src/{name}").decode()
                source = source.replace("from torchlibrosa.stft import", "from gtp_frontend import")
                path = directory/name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(source, encoding="utf8")
    sys.path.insert(0, str(directory))


def decode(mix, drums, bass, guitars, beats, heads, *, stereo_parts, companions=None, wide=None,
           duo=None, vocal_path=None, role_trial=False, single_bus=False, rhythm_plan=None):
    device = "cuda" if torch.cuda.is_available() else "cpu"
    print("Распознавание гитар по аудио", device, flush=True)
    model = load_riley(CACHE/"guitar-fl.pth").to(device).eval()
    onset = gaps_onsets.detector(CACHE/"guitar-gaps-paper-version-12200_iterations.pth", device)
    strokes = strum_detector.detector(CACHE/"strum.ckpt", device, chords=True)
    chords = []
    gaps, strums, predictions, candidates = [], [], [], []
    for index, audio in enumerate(guitars, 1):
        print(f"Партия {index}/{len(guitars)} — GTP", flush=True)
        predictions.append(predict(model, audio, device, float("inf")))
        print(f"Партия {index}/{len(guitars)} — GAPS", flush=True)
        gaps.append(onset(audio))
        print(f"Партия {index}/{len(guitars)} — Klangio", flush=True)
        joint = strokes(audio)
        strums.append(joint[:, :3])
        chords.append(joint[:, 3:])

    def review(index, frames, events):
        events = joint_review(frames, events, strums[index], gaps[index])
        events = review_grips(guitars[index], frames, strums[index], gaps[index], events)
        events = adapt_stem(events, frames, strums[index], gaps[index], predictions[index])
        events = recover(guitars[index], mix, frames, events, predictions[index],
                         strums[index], gaps[index])
        if rhythm_plan is not None:
            events = rhythm_plan.assign(frames, events, gaps[index], predictions[index])
        candidates.append([(n["start"], n["midi"]) for n in events])
        return events

    print("Проверка аппликатур и ударов", flush=True)
    score = decode_score(mix, drums, bass, guitars, beats, heads,
                         stereo_parts=stereo_parts, event_review=review)
    revise(score, {"guitars": guitars, "heads": heads}, strums, gaps)
    score = revise_consensus(score, gaps, predictions, strums, candidates,
                             guitars=guitars, heads=heads, chords=chords)
    if os.environ.get("FREETUNE_GRIP_SYNTHESIS") == "1":
        from grip_synthesis import review_score
        print("Проверка аппликатур обратным синтезом", flush=True)
        score = review_score(score, guitars, heads, strums, gaps, chords, predictions)
    if score["clock"] and os.environ.get("FREETUNE_POSITION_EDITION") == "1":
        from picking_run import correct_octaves, stabilize
        from playing_position import arrange
        from score import validate
        bar_ticks = [bar["tick"] for bar in score["clock"]["bars"]]
        for track, events, onset_scores in zip(score["tracks"], predictions, gaps, strict=True):
            changes = correct_octaves(track, events, onset_scores, score["clock"]["bars"])
            for t, old, new in changes:
                print(f"Перебор {t:.2f} с, коррекция октавы MIDI {old} → {new}", flush=True)
            arrange(track, bar_ticks)
            stabilize(track, bar_ticks)
        from split_overtones import review_overtones
        review_overtones(score, guitars)
        from lead_sustain import merge_sustains
        lead = os.environ.get("FREETUNE_EXPERIMENTAL_LEAD")
        parts = zip(score["tracks"], guitars, predictions, gaps, strict=True)
        for index, (track, guitar, events, onsets) in enumerate(parts, 1):
            merge_sustains(track, score["clock"]["bars"], guitar, mix, events, onsets,
                           experimental=lead in ("all", str(index)))
        validate(score)
        from guitar_conflicts import report
        report(score, guitars, stereo_parts, candidates, predictions, gaps)
    rhythm = os.environ.get("FREETUNE_RHYTHM_TRACK")
    def review_held(index):
        if os.environ.get("FREETUNE_HELD_VOICING") == "1":
            from held_voicing import review as review_contacts

            edits = review_contacts(score, index, guitars[index])
            print(f"Удержание аппликатуры, уточнено ударов {edits}", flush=True)
        if os.environ.get("FREETUNE_STROKE_DECISIONS") == "1":
            from stroke_decisions import review as review_strokes

            changes, echoes = review_strokes(
                score, index, guitars[index], gaps[index], strums[index]
            )
            print(f"Бой, уточнено аккордов {changes}, убрано повторов {echoes}", flush=True)

    def review_ranges(index):
        if os.environ.get("FREETUNE_PHRASE_RANGES") == "1" and score.get("clock"):
            from phrase_ranges import review

            edits, added = review(score, index, guitars[index])
            if os.environ.get("FREETUNE_CHORD_REGISTER") == "1":
                from chord_register import extend

                edits += extend(score, index, guitars[index])
            if os.environ.get("FREETUNE_OUTER_VOICES") == "1":
                from outer_voices import review as review_voices

                edits += review_voices(score, index, guitars[index])
            print(f"Проверка повторов, изменений {edits}, восстановлено нот на пропущенных ударах {added}", flush=True)

    if rhythm:
        from rhythm_edition import arrange_rhythm
        if not rhythm.isdecimal() or not 1 <= int(rhythm) <= len(guitars):
            raise ValueError(f"Выбери гитару от 1 до {len(guitars)}")
        index = int(rhythm) - 1
        drive = None
        if os.environ.get("FREETUNE_DRIVE_STRUMS") == "1":
            from fretboard import STANDARD

            tuning = score["tracks"][index]["setup"]["tuning"]
            offsets = {a - b for a, b in zip(tuning, STANDARD, strict=True)}
            if not score["clock"] or drums is None or bass is None or len(offsets) != 1:
                print("Аккордное сопровождение пропущено. Нужны сетка, бас, ударные и одинаковый сдвиг строя "
                      "всех струн.", flush=True)
                review_ranges(index)
                review_held(index)
                return score
            drive = predictions[index], strums[index]
        guitar_led = []
        score, strokes = arrange_rhythm(
            score, index, guitars, bass, drums, drive=drive,
            phrase_voicing=os.environ.get("FREETUNE_PHRASE_VOICING") == "1",
            guitar_led=guitar_led,
        )
        moved = None
        if (drive is not None and len(guitars) == 1 and stereo_parts is not None
                and not (role_trial or single_bus)):
            from stereo_roles import separate_roles

            moved = separate_roles(score, stereo_parts[index], predictions[index], gaps[index],
                                   companions=companions, wide=wide)
            if moved:
                print(f"Отдельная мелодия в стерео, атак {len(moved)}", flush=True)
        if drive is not None and os.environ.get("FREETUNE_MUTED_STROKES") == "1":
            from muted_strokes import review

            marked = review(score, index, guitars[index], drums)
            print(f"Возможные приглушённые удары, гитара {rhythm}, всего {len(marked)}", flush=True)
        review_ranges(index)
        if os.environ.get("FREETUNE_CHORD_RELEASE") == "1":
            from chord_release import review as review_release

            review_release(score, index, guitars[index])
        review_held(index)
        if duo is not None and len(guitars) == 1 and drive is not None and moved:
            duo(score, stereo_parts[index], predictions[index], gaps[index], model, onset, device)
        if duo is not None and drive is not None:
            from drive_attacks import review as review_attacks
            from drive_contacts import review as review_contacts

            added, removed, corrected = review_contacts(
                score, index, gaps[index], strums[index], predictions[index]
            )
            print(f"Струны при перегрузе, добавлено {added}, убрано {removed}, "
                  f"уточнено высот {corrected}", flush=True)
            restored, echoes = review_attacks(
                score, index, guitars[index], gaps[index], strums[index], predictions[index]
            )
            print(f"Удары при перегрузе, восстановлено {restored}, убрано {echoes}", flush=True)
            if stereo_parts is not None:
                from dense_strumming import review as review_phrase
                from phrase_evidence import review as review_evidence
                from weak_strums import review as review_soft_strokes

                restored, echoes = review_phrase(
                    score, index, stereo_parts[index], gaps[index], strums[index], predictions[index]
                )
                print(f"Плотный бой, восстановлено {restored}, убрано {echoes}", flush=True)
                soft = review_soft_strokes(
                    score, index, stereo_parts[index], gaps[index], strums[index], predictions[index]
                )
                print(f"Восстановлено слабых ударов {soft}", flush=True)
                added, removed, dropped, changed = review_evidence(
                    score, index, stereo_parts[index], gaps[index], strums[index], predictions[index]
                )
                print(f"Повторы фраз, ударов добавлено {added}, убрано {removed}. "
                      f"По тональности убрано нот {dropped}, исправлено высот {changed}", flush=True)
                if os.environ.get("FREETUNE_PHRASE_HARMONY") == "1":
                    from phrase_harmony import review as review_harmony

                    updated = review_harmony(score, index, predictions[index])
                    print(f"Гармония фразы, изменено аккордов {updated}", flush=True)
                    if os.environ.get("FREETUNE_STRING_SPAN") == "1":
                        from string_span import review as review_span

                        changed = review_span(
                            score, index, stereo_parts[index], gaps[index], strums[index]
                        )
                        print(f"Состав удара, изменено аккордов {changed}", flush=True)
                        if os.environ.get("FREETUNE_STROKE_COMPLETION") == "1":
                            from stroke_completion import review as complete_strokes

                            added = complete_strokes(
                                score, index, predictions[index], stereo_parts[index],
                                gaps[index], strums[index],
                            )
                            print(f"Дополнение аккордов, добавлено нот {added}", flush=True)
                            if os.environ.get("FREETUNE_PULSE_RECOVERY") == "1":
                                from pulse_recovery import review as recover_pulse

                                hits = recover_pulse(
                                    score, index, stereo_parts[index], gaps[index],
                                    strums[index], predictions[index],
                                )
                                print(f"Восстановлено ударов в серии {hits}", flush=True)
        if drive is not None and os.environ.get("FREETUNE_GUITAR_LED") == "1":
            from bass_voicing import adjust
            from guitar_led import review as review_guitar_led

            added = review_guitar_led(
                score, index, guitar_led, gaps[index], strums[index], predictions[index]
            )
            print(f"По гитаре без опоры на ритм-секцию проверено тактов {len(guitar_led)}, "
                  f"добавлено нот {added}", flush=True)
            changed = adjust(score, bass, predictions[index], index)
            print(f"Уточнено нот по басу и гитаре {changed}", flush=True)
            if os.environ.get("FREETUNE_PHRASE_GRIPS") == "1":
                from phrase_grips import review as review_grips_by_phrase

                changed = review_grips_by_phrase(score, index, gaps[index], strums[index])
                print(f"По повторам фразы уточнено аккордов {changed}", flush=True)
                if os.environ.get("FREETUNE_COMBINATION_TONES") == "1":
                    from combination_tones import review as review_tones

                    changed = review_tones(score, index, guitars[index], gaps[index], strums[index])
                    print(f"По спектру и открытым струнам уточнено аккордов {changed}", flush=True)
                    if os.environ.get("FREETUNE_STRUM_CONTACTS") == "1":
                        from strum_contacts import review as review_strum_contacts

                        changed = review_strum_contacts(
                            score, index, predictions[index], gaps[index], strums[index]
                        )
                        print(f"По атакам струн уточнено аккордов {changed}", flush=True)
                        if stereo_parts is not None and os.environ.get("FREETUNE_PICKING_LAYER") == "1":
                            from layer_clock import revise as revise_clock
                            from recurring_layer import split_layers

                            vocals = None
                            split = split_layers(
                                score, stereo_parts[index], predictions[index], strums[index]
                            )
                            if split:
                                print("Перебор вынесен в отдельную партию", flush=True)
                            if index == 0 and revise_clock(score, guitars[index], gaps[index], split):
                                print("Уточнено начало или деление тактов", flush=True)
                            if (index == 0 and os.environ.get("FREETUNE_MOTIF_REVIEW") == "1"
                                    and vocal_path is not None and vocal_path.is_file()):
                                from motif_review import review as review_motif
                                from observations import pcm

                                vocals = pcm(vocal_path)
                                edits = review_motif(score, guitars[index], vocals,
                                                     predictions[index], gaps[index], split,
                                                     sweeps=strums[index] if os.environ.get(
                                                         "FREETUNE_RESTORE_SWEEPS") == "1" else None)
                                print(f"Проверка перебора и вокала {edits}", flush=True)
                            if index == 0 and os.environ.get("FREETUNE_PART_ARRANGEMENT") == "1":
                                from full_strum import review as arrange_strumming
                                from part_rhythm import review as arrange_parts

                                changes = arrange_parts(score, stereo_parts[index],
                                                        predictions[index], gaps[index])
                                print(f"Ритм и аппликатуры по партиям {dict(changes)}", flush=True)
                                confirmed = []
                                if split and vocals is not None:
                                    from picked_pattern import lock

                                    cycles = lock(score, guitars[index], vocals, confirmed=confirmed)
                                    print(f"Повторяющийся перебор {cycles}", flush=True)
                                count = arrange_strumming(score, guitars[index], bass,
                                                         chords[index], split)
                                if role_trial and split and count and confirmed:
                                    score["_confirmed_roles"] = True
                                print(f"Бой полными аккордами, ударов {count}", flush=True)
                                if rhythm_plan is not None and split and count:
                                    rhythm_plan.review_sections(score, gaps[index], predictions[index], confirmed)
                                elif count and confirmed:
                                    from picking_harmony import bridge

                                    sections = bridge(score, confirmed)
                                    print(f"Перебор по новой гармонии, фрагментов {sections}", flush=True)
        print(f"Аккордное сопровождение, гитара {rhythm}, ударов {len(strokes)}", flush=True)
    return score


def decode_arrangement(mix, drums, bass, guitars, beats, heads, *, stereo_parts, bus, decoder):
    from observations import feature_binary, observe, pcm

    if len(guitars) == 2:
        print("Проверяю перебор и бой на общей очищенной записи", flush=True)
        mono, stereo = pcm(bus, keep_stereo=True)
        if abs(len(mono) - len(mix)) <= 2:
            features = observe(feature_binary(), "pitch", mono)
            try:
                trial = decoder(mix, drums, bass, (mono,), beats, [features],
                                stereo_parts=(stereo,), role_trial=True)
            except ValueError as error:
                print(f"Совместный разбор отклонён: {error}", flush=True)
            else:
                if trial.pop("_confirmed_roles", False):
                    print("Подтверждены отдельные партии перебора и боя", flush=True)
                    return trial
        print("Разбираю исходные гитарные партии по отдельности", flush=True)
    return decoder(mix, drums, bass, guitars, beats, heads, stereo_parts=stereo_parts)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        prepare_gtp(Path(tmp))
        from stem_support import companion_audio, wide_audio

        song, folder, target = map(Path, sys.argv[1:4])
        duo = None
        if os.environ.get("FREETUNE_DUO") == "1":
            from duo_roles import separate
            duo = partial(separate, song, Path(tmp))
        import argparse
        parser = argparse.ArgumentParser()
        parser.add_argument("wide", type=Path, nargs="?")
        parser.add_argument("--arrangement-bus", type=Path)
        parser.add_argument("--single-guitar-bus", action="store_true")
        args = parser.parse_args(sys.argv[4:])
        wide = partial(wide_audio, args.wide, folder) if args.wide else None
        decoder = partial(decode, companions=partial(companion_audio, song, folder),
                          wide=wide, duo=duo, vocal_path=folder / "Вокал.wav")
        if args.single_guitar_bus:
            decoder = partial(decoder, single_bus=True)
        elif args.arrangement_bus:
            decoder = partial(decode_arrangement, bus=args.arrangement_bus, decoder=decoder)
        before_pitch = None
        if args.single_guitar_bus and os.environ.get("FREETUNE_RHYTHM_FIRST") == "1":
            from rhythm_first import plan
            before_pitch = partial(plan, checkpoint=CACHE/"strum.ckpt")
        transcribe(song, folder, target, include_vocals=True, hybrid_vocals=True,
                   decoder=decoder, before_pitch=before_pitch)
