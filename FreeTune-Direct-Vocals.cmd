@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
if not exist "%USERPROFILE%\.cache\freetune-stems\lead-roformer\lead-3.2232.ckpt" (
    echo Не найдена модель lead-3.2232.ckpt для распознавания соло.
    if not defined FREETUNE_NO_PAUSE pause
    exit /b 1
)
set "PYTHONUTF8=1"
set "FREETUNE_PHONEME_AST=1"
set "PYTHONPATH=%~dp0scripts\stems;%~dp0scripts\recognition-benchmark"
if exist "%USERPROFILE%\.cache\freetune-stems\notation-music21\music21" set "PYTHONPATH=%PYTHONPATH%;%USERPROFILE%\.cache\freetune-stems\notation-music21"
set "FREETUNE_EDITOR_XML=1"
set "PYTHONPATH=%PYTHONPATH%;%~dp0scripts\recognition-benchmark\third_party;%USERPROFILE%\.cache\freetune-stems\tabgen-e2f39926"
set "FREETUNE_TABGEN=1"
if not defined FREETUNE_TORCH_PYTHON set "FREETUNE_TORCH_PYTHON=%~dp0..\karaoke_new_version\python\.venv\Scripts\python.exe"
"%FREETUNE_TORCH_PYTHON%" -X utf8 "%~dp0scripts\recognition-benchmark\direct_cli.py" --check-lead --lead-mask --vocals --joint-guitars --joint-double-stops --verify-solo %*
set "RC=%ERRORLEVEL%"
if not defined FREETUNE_NO_PAUSE pause
exit /b %RC%
