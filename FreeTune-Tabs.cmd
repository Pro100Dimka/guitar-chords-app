@echo off
setlocal DisableDelayedExpansion
if not defined FREETUNE_GRIP_SYNTHESIS set "FREETUNE_GRIP_SYNTHESIS=1"
if not defined FREETUNE_POSITION_EDITION set "FREETUNE_POSITION_EDITION=1"
if not defined FREETUNE_EXPERIMENTAL_LEAD set "FREETUNE_EXPERIMENTAL_LEAD=all"
if not defined FREETUNE_TORCH_PYTHON if exist "%~dp0.venv\Scripts\python.exe" set "FREETUNE_TORCH_PYTHON=%~dp0.venv\Scripts\python.exe"
if not defined FREETUNE_TORCH_PYTHON if exist "%~dp0..\karaoke_new_version\python\.venv\Scripts\python.exe" set "FREETUNE_TORCH_PYTHON=%~dp0..\karaoke_new_version\python\.venv\Scripts\python.exe"
"%~dp0scripts\stems\Separate.cmd" --ensemble --compact --fresh %*
