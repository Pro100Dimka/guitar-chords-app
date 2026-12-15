@echo off
setlocal
set "PYTHONUTF8=1"
set "RUNNER=%USERPROFILE%\.cache\freetune-stems\venv\Scripts\python.exe"
if not defined RUSTUP_HOME if exist "D:\Caches\rustup\toolchains" set "RUSTUP_HOME=D:\Caches\rustup"
if not exist "%RUNNER%" (
  python -m venv "%USERPROFILE%\.cache\freetune-stems\venv" || goto failed
)
"%RUNNER%" -c "from importlib.util import find_spec; assert find_spec('numpy') and find_spec('onnxruntime')" 2>nul || (
  "%RUNNER%" -m pip install numpy==2.5.3 onnxruntime==1.32.0 || goto failed
)
set "TOOLS=%USERPROFILE%\.cache\freetune-stems\graph-tools"
if not exist "%TOOLS%\onnx\__init__.py" (
  "%RUNNER%" -m pip install --target "%TOOLS%" --no-deps onnx==1.23.2 ml_dtypes==0.7.0 typing_extensions==4.16.0 || echo Using the original CPU graph
)
if defined FREETUNE_ORT goto run
if not defined FREETUNE_CPU if exist "%USERPROFILE%\.cache\freetune-stems\gpu-1.32.0\runtime" goto run
set "CPU_DIR=%USERPROFILE%\.cache\freetune-stems\cpu-2026.5.1"
if not exist "%CPU_DIR%\openvino\__init__.py" (
  "%RUNNER%" -m pip install --target "%CPU_DIR%" --no-deps openvino==2026.5.1 || echo Using ONNX Runtime CPU
)
:run
"%RUNNER%" "%~dp0separate.py" %* || goto failed
exit /b 0
:failed
pause
exit /b 1
