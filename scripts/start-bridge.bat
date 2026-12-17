@echo off
setlocal EnableExtensions

set "SCRIPT_DIR=%~dp0"
for %%I in ("%SCRIPT_DIR%..") do set "ROOT_DIR=%%~fI"
set "SERVER_DIR=%ROOT_DIR%\server"
set "APP_DATA_DIR=%LOCALAPPDATA%\gemini-bridge"
if "%LOCALAPPDATA%"=="" set "APP_DATA_DIR=%USERPROFILE%\.gemini-bridge"
set "VENV_DIR=%APP_DATA_DIR%\venv"
set "ENV_FILE=%ROOT_DIR%\.env"
set "ENV_EXAMPLE=%ROOT_DIR%\.env.example"

echo ============================================================
echo   gemini-bridge — Local Proxy Launcher (Windows)
echo ============================================================
echo Project directory: %ROOT_DIR%

set "PY_CMD="
where py >nul 2>&1
if %errorlevel% equ 0 (
  py -3 -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 9) else 1)" >nul 2>&1
  if %errorlevel% equ 0 set "PY_CMD=py -3"
)

if "%PY_CMD%"=="" (
  where python >nul 2>&1
  if %errorlevel% equ 0 (
    python -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 9) else 1)" >nul 2>&1
    if %errorlevel% equ 0 set "PY_CMD=python"
  )
)

if "%PY_CMD%"=="" (
  echo [ERROR] Python 3.9 or newer was not found on your system.
  echo Please install Python from https://www.python.org/downloads/ and make sure "Add python.exe to PATH" is checked.
  pause
  exit /b 1
)

if not exist "%APP_DATA_DIR%" mkdir "%APP_DATA_DIR%" >nul 2>&1

if not exist "%VENV_DIR%\Scripts\python.exe" (
  echo [SETUP] Creating isolated virtual environment at %VENV_DIR%...
  %PY_CMD% -m venv "%VENV_DIR%"
  if errorlevel 1 (
    echo [ERROR] Failed to create virtual environment.
    pause
    exit /b 1
  )
)

set "VENV_PY=%VENV_DIR%\Scripts\python.exe"

if not exist "%VENV_DIR%\.deps-installed" (
  echo [SETUP] Installing server dependencies ^(first run setup^)...
  "%VENV_PY%" -m pip install --upgrade pip --disable-pip-version-check
  if errorlevel 1 (
    echo [ERROR] Failed to upgrade pip.
    pause
    exit /b 1
  )
  "%VENV_PY%" -m pip install -r "%SERVER_DIR%\requirements.txt" --disable-pip-version-check
  if errorlevel 1 (
    echo [ERROR] Failed to install server dependencies.
    pause
    exit /b 1
  )
  type nul > "%VENV_DIR%\.deps-installed"
)

if not exist "%ENV_FILE%" if exist "%ENV_EXAMPLE%" (
  copy /Y "%ENV_EXAMPLE%" "%ENV_FILE%" >nul
  echo [SETUP] Created .env from .env.example
)

echo.
echo Starting local proxy at http://127.0.0.1:8765/v1
echo Keep this window open while using Cline in VS Code. Close window or press Ctrl+C to stop.
echo.

cd /d "%SERVER_DIR%"
"%VENV_PY%" -m uvicorn proxy:app --host 127.0.0.1 --port 8765
set "EXIT_CODE=%errorlevel%"

echo.
echo gemini-bridge stopped ^(exit code: %EXIT_CODE%^).
pause
exit /b %EXIT_CODE%
