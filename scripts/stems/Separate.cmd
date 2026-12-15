@echo off
setlocal
set "PYTHONUTF8=1"
set "RUNNER=%USERPROFILE%\.cache\freetune-stems\venv\Scripts\python.exe"
if not defined RUSTUP_HOME if exist "D:\Caches\rustup\toolchains" set "RUSTUP_HOME=D:\Caches\rustup"
if not exist "%RUNNER%" (
  python -m venv "%USERPROFILE%\.cache\freetune-stems\venv" || goto failed
)
"%RUNNER%" -c "import numpy,onnxruntime" 2>nul || (
  "%RUNNER%" -m pip install numpy==2.5.3 onnxruntime==1.32.0 || goto failed
)
"%RUNNER%" "%~dp0separate.py" %* || goto failed
exit /b 0
:failed
pause
exit /b 1
