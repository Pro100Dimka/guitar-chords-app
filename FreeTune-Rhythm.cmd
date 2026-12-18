@echo off
setlocal DisableDelayedExpansion
set "PYTHONUTF8=1"
if not defined FREETUNE_TORCH_PYTHON if exist "%~dp0.venv\Scripts\python.exe" set "FREETUNE_TORCH_PYTHON=%~dp0.venv\Scripts\python.exe"
if not defined FREETUNE_TORCH_PYTHON if exist "%~dp0..\karaoke_new_version\python\.venv\Scripts\python.exe" set "FREETUNE_TORCH_PYTHON=%~dp0..\karaoke_new_version\python\.venv\Scripts\python.exe"
if not defined RUSTUP_HOME if exist "D:\Caches\rustup\toolchains" set "RUSTUP_HOME=D:\Caches\rustup"
set "RUNNER=%USERPROFILE%\.cache\freetune-stems\venv\Scripts\python.exe"
if not exist "%RUNNER%" (
  echo FreeTune stems Python environment is missing.
  pause
  exit /b 1
)
"%RUNNER%" -B "%~dp0scripts\stems\rhythm_only.py" %*
if errorlevel 1 (
  if "%~1"=="" pause
  exit /b 1
)
exit /b 0
