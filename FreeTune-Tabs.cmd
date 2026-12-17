@echo off
setlocal DisableDelayedExpansion
if not defined FREETUNE_GRIP_SYNTHESIS set "FREETUNE_GRIP_SYNTHESIS=1"
if not defined FREETUNE_POSITION_EDITION set "FREETUNE_POSITION_EDITION=1"
if not defined FREETUNE_EXPERIMENTAL_LEAD set "FREETUNE_EXPERIMENTAL_LEAD=all"
if not defined FREETUNE_RHYTHM_TRACK set "FREETUNE_RHYTHM_TRACK=1"
if not defined FREETUNE_DRIVE_STRUMS set "FREETUNE_DRIVE_STRUMS=1"
if not defined FREETUNE_PHRASE_VOICING set "FREETUNE_PHRASE_VOICING=1"
if not defined FREETUNE_PHRASE_RANGES set "FREETUNE_PHRASE_RANGES=1"
if not defined FREETUNE_CHORD_REGISTER set "FREETUNE_CHORD_REGISTER=1"
if not defined FREETUNE_OUTER_VOICES set "FREETUNE_OUTER_VOICES=1"
if not defined FREETUNE_MUTED_STROKES set "FREETUNE_MUTED_STROKES=1"
if not defined FREETUNE_CHORD_RELEASE set "FREETUNE_CHORD_RELEASE=1"
if not defined FREETUNE_HELD_VOICING set "FREETUNE_HELD_VOICING=1"
if not defined FREETUNE_TORCH_PYTHON if exist "%~dp0.venv\Scripts\python.exe" set "FREETUNE_TORCH_PYTHON=%~dp0.venv\Scripts\python.exe"
if not defined FREETUNE_TORCH_PYTHON if exist "%~dp0..\karaoke_new_version\python\.venv\Scripts\python.exe" set "FREETUNE_TORCH_PYTHON=%~dp0..\karaoke_new_version\python\.venv\Scripts\python.exe"
"%~dp0scripts\stems\Separate.cmd" --ensemble --compact --fresh %*
