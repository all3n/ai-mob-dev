@echo off
rem AiDevMob DeepSeek Harness plugin installer for Windows.
rem Registers this plugin in the DSH home patch and links HMR roots for existing profiles.
setlocal EnableExtensions DisableDelayedExpansion

set "OLD_CP="
for /f "tokens=2 delims=:" %%A in ('chcp 2^>nul') do set "OLD_CP=%%A"
chcp 65001 >nul 2>nul

set "NO_PAUSE=0"
set "DRY_RUN=0"
set "SKIP_GATEWAY=0"

rem Capture the script directory before argument parsing: SHIFT also moves %0.
set "SCRIPT_NAME=%~nx0"
set "PLUGIN_DIR=%~dp0"
if "%PLUGIN_DIR:~-1%"=="\" set "PLUGIN_DIR=%PLUGIN_DIR:~0,-1%"
set "PLUGIN_ENTRY=%PLUGIN_DIR%\src\index.js"

:parse_args
if "%~1"=="" goto :args_done
if /i "%~1"=="--no-pause" goto :arg_no_pause
if /i "%~1"=="--dry-run" goto :arg_dry_run
if /i "%~1"=="--skip-gateway" goto :arg_skip_gateway
if /i "%~1"=="--help" goto :usage
if /i "%~1"=="-h" goto :usage
echo [ERROR] Unknown option: "%~1"
echo Run "%SCRIPT_NAME% --help" for usage.
set "EXIT_CODE=2"
set "NO_PAUSE=1"
goto :finish

:arg_no_pause
set "NO_PAUSE=1"
shift
goto :parse_args

:arg_dry_run
set "DRY_RUN=1"
shift
goto :parse_args

:arg_skip_gateway
set "SKIP_GATEWAY=1"
shift
goto :parse_args

:args_done
if not exist "%PLUGIN_ENTRY%" goto :missing_plugin
if not exist "%PLUGIN_DIR%\package.json" goto :missing_plugin

set "DSH_HOME_DIR=%DSH_HOME%"
if not defined DSH_HOME_DIR set "DSH_HOME_DIR=%USERPROFILE%\.dsh"
if "%DSH_HOME_DIR:~-1%"=="\" set "DSH_HOME_DIR=%DSH_HOME_DIR:~0,-1%"
set "PATCH_FILE=%DSH_HOME_DIR%\cordis.patch.yml"

rem Detect the Windows DeepSeek Harness installation.
if not defined DSH_INSTALL_DIR goto :detect_desktop
if not exist "%DSH_INSTALL_DIR%\package.json" goto :detect_desktop
findstr /c:"@deepseek-ai/dsh" "%DSH_INSTALL_DIR%\package.json" >nul 2>nul
if errorlevel 1 goto :detect_desktop
set "DSH_SOURCE=DSH_INSTALL_DIR (%DSH_INSTALL_DIR%)"
set "HARNESS_DIR=%DSH_INSTALL_DIR%"
goto :detected

:detect_desktop
set "DESKTOP_DIR=%LOCALAPPDATA%\Programs\DeepSeek Harness"
if exist "%DESKTOP_DIR%\DeepSeek Harness.exe" goto :detected_desktop
set "DESKTOP_DIR=%ProgramFiles%\DeepSeek Harness"
if exist "%DESKTOP_DIR%\DeepSeek Harness.exe" goto :detected_desktop
set "PF86=%ProgramFiles(x86)%"
if not defined PF86 goto :detect_cli
set "DESKTOP_DIR=%PF86%\DeepSeek Harness"
if exist "%DESKTOP_DIR%\DeepSeek Harness.exe" goto :detected_desktop
goto :detect_cli

:detected_desktop
set "DSH_SOURCE=DeepSeek Harness desktop (%DESKTOP_DIR%)"
set "HARNESS_DIR=%DESKTOP_DIR%\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh"
if not exist "%HARNESS_DIR%\package.json" set "HARNESS_DIR="
goto :detected

:detect_cli
where dsh >nul 2>nul
if errorlevel 1 goto :detect_source
set "DSH_SOURCE=dsh on PATH"
goto :detected

:detect_source
set "SOURCE_DIR=%DSH_REPO%"
if not defined SOURCE_DIR set "SOURCE_DIR=%USERPROFILE%\work\deepseek-harness"
if not exist "%SOURCE_DIR%\package.json" goto :not_detected
findstr /c:"@deepseek-ai/dsh-root" "%SOURCE_DIR%\package.json" >nul 2>nul
if errorlevel 1 goto :not_detected
set "DSH_SOURCE=DeepSeek Harness source checkout (%SOURCE_DIR%)"
goto :detected

:not_detected
if exist "%DSH_HOME_DIR%\profiles" goto :home_only
echo [ERROR] DeepSeek Harness for Windows was not detected.
echo         Looked for DSH_INSTALL_DIR, the Desktop app, dsh on PATH,
echo         and a source checkout at %%USERPROFILE%%\work\deepseek-harness.
echo         Install DeepSeek Harness first, or set DSH_HOME if it uses a non-default home.
set "EXIT_CODE=1"
set "NO_PAUSE=1"
goto :finish

:home_only
echo [WARN] DeepSeek Harness installation was not detected, but a DSH home exists:
echo        "%DSH_HOME_DIR%"
echo        Continuing with this home.
goto :show_paths

:detected
echo [OK] DeepSeek Harness detected: "%DSH_SOURCE%"

:show_paths
echo      DSH home:   "%DSH_HOME_DIR%"
echo      Plugin dir: "%PLUGIN_DIR%"
echo      Entry:      "%PLUGIN_ENTRY%"
if defined HARNESS_DIR echo      CLI package: "%HARNESS_DIR%"
if /i "%DRY_RUN%"=="1" echo [DRY-RUN] No files will be changed.

rem Link the plugin into each profile's node_modules so dsh-hmr watches the source files.
if not exist "%DSH_HOME_DIR%\profiles" goto :patch_step
for /d %%P in ("%DSH_HOME_DIR%\profiles\*") do call :link_profile "%%~fP"
goto :patch_step

:link_profile
set "PROFILE_DIR=%~1"
if not exist "%PROFILE_DIR%\package.json" exit /b 0
set "HMR_PARENT=%PROFILE_DIR%\node_modules\@aidevmob"
set "HMR_LINK=%HMR_PARENT%\dsh-plugin"
if exist "%HMR_LINK%" goto :link_exists
if /i "%DRY_RUN%"=="1" goto :link_plan
if not exist "%HMR_PARENT%" mkdir "%HMR_PARENT%" >nul 2>nul
if errorlevel 1 goto :link_fail
mklink /J "%HMR_LINK%" "%PLUGIN_DIR%" >nul 2>nul
if errorlevel 1 goto :link_fail
echo [OK] Linked HMR root: "%HMR_LINK%"
exit /b 0

:link_plan
echo [DRY-RUN] Would link HMR root: "%HMR_LINK%"
exit /b 0

:link_exists
echo [OK] HMR root already linked: "%HMR_LINK%"
exit /b 0

:link_fail
echo [WARN] Could not create HMR junction: "%HMR_LINK%"
echo        The plugin entry still loads from its absolute path.
exit /b 0

:patch_step
set "YAML_ENTRY=%PLUGIN_ENTRY:'=''%"
if /i "%DRY_RUN%"=="1" goto :patch_plan
if not exist "%DSH_HOME_DIR%" mkdir "%DSH_HOME_DIR%" >nul 2>nul
if errorlevel 1 goto :home_fail
if not exist "%PATCH_FILE%" goto :patch_create
findstr /i /c:"id: aidevmob" "%PATCH_FILE%" >nul 2>nul
if errorlevel 1 goto :patch_append
echo [OK] aidevmob is already registered in "%PATCH_FILE%"
findstr /c:"%PLUGIN_ENTRY%" "%PATCH_FILE%" >nul 2>nul
if errorlevel 1 echo [WARN] The existing entry does not point to "%PLUGIN_ENTRY%"
goto :success

:patch_create
>>"%PATCH_FILE%" echo # DSH home patch layer
>>"%PATCH_FILE%" echo - insert:
>>"%PATCH_FILE%" echo     - id: aidevmob
call :write_entry
if errorlevel 1 goto :patch_fail
echo [OK] Created "%PATCH_FILE%" and registered aidevmob
goto :success

:patch_append
>>"%PATCH_FILE%" echo.
>>"%PATCH_FILE%" echo # AiDevMob DeepSeek Harness bridge - added by dsh-plugin/install.bat
>>"%PATCH_FILE%" echo - insert:
>>"%PATCH_FILE%" echo     - id: aidevmob
call :write_entry
if errorlevel 1 goto :patch_fail
echo [OK] Registered aidevmob in "%PATCH_FILE%"
goto :success

:write_entry
setlocal EnableDelayedExpansion
>>"%PATCH_FILE%" echo       name: '!YAML_ENTRY!'
set "WRITE_RC=%errorlevel%"
endlocal & exit /b %WRITE_RC%

:patch_plan
if exist "%PATCH_FILE%" goto :patch_plan_existing
echo [DRY-RUN] Would create "%PATCH_FILE%" with the aidevmob entry.
goto :success

:patch_plan_existing
findstr /i /c:"id: aidevmob" "%PATCH_FILE%" >nul 2>nul
if errorlevel 1 echo [DRY-RUN] Would add the aidevmob entry to "%PATCH_FILE%".
if not errorlevel 1 echo [DRY-RUN] aidevmob is already registered in "%PATCH_FILE%".
goto :success

:success
if /i "%DRY_RUN%"=="1" goto :success_dry
echo.
echo Done. The plugin was installed into DSH home.
echo If DeepSeek Harness is already running, wait for the home patch to reload
echo or restart DeepSeek Harness.
echo Plugin health check: http://127.0.0.1:12545/api/v1/dsh/healthz
set "EXIT_CODE=0"
if /i "%SKIP_GATEWAY%"=="0" if exist "%PLUGIN_DIR%\..\install.bat" call :install_gateway
goto :finish

:install_gateway
echo.
echo Installing unified agent gateway on port 12543 (one-click)...
call "%PLUGIN_DIR%\..\install.bat" --gateway-only --no-pause
if errorlevel 1 (
  echo [WARN] Unified agent gateway setup did not complete.
  echo        Run "%PLUGIN_DIR%\..\install.bat" --gateway-only manually to retry.
  exit /b 1
)
echo Gateway health check: http://127.0.0.1:12543/healthz
exit /b 0

:success_dry
echo.
echo Dry run finished. No files were changed.
set "EXIT_CODE=0"
goto :finish

:missing_plugin
echo [ERROR] This script must stay inside the dsh-plugin directory next to package.json.
echo         Expected plugin entry: "%PLUGIN_DIR%\src\index.js"
set "EXIT_CODE=1"
goto :finish

:home_fail
echo [ERROR] Could not create DSH home: "%DSH_HOME_DIR%"
set "EXIT_CODE=1"
goto :finish

:patch_fail
echo [ERROR] Could not write the DSH home patch: "%PATCH_FILE%"
set "EXIT_CODE=1"
goto :finish

:usage
echo AiDevMob DeepSeek Harness plugin installer for Windows
echo.
echo Usage: %SCRIPT_NAME% [--dry-run] [--no-pause] [--skip-gateway]
echo.
echo   --dry-run      Detect DSH and show what would change without writing anything.
echo   --no-pause     Do not wait for a key press when finished.
echo   --skip-gateway Only register the DSH plugin; do not install the unified agent gateway.
echo   -h, --help     Show this help.
echo.
echo The installer detects DSH_INSTALL_DIR, the DeepSeek Harness Desktop app,
echo dsh on PATH, and the default source checkout. It registers this plugin
echo in DSH_HOME\cordis.patch.yml and links existing profile HMR roots.
echo It then runs the repository root install.bat --gateway-only to configure
echo and start the unified agent gateway (single port 12543).
echo.
echo Environment:
echo   DSH_HOME        DSH data directory, default %%USERPROFILE%%\.dsh
echo   DSH_INSTALL_DIR Installed @deepseek-ai/dsh package directory
echo   DSH_REPO        DeepSeek Harness source checkout
set "EXIT_CODE=0"
set "NO_PAUSE=1"
goto :finish

:finish
if "%EXIT_CODE%"=="" set "EXIT_CODE=0"
if /i "%NO_PAUSE%"=="0" pause
if defined OLD_CP chcp %OLD_CP% >nul 2>nul
endlocal & exit /b %EXIT_CODE%
