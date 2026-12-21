@echo off
rem AiDevMob unified one-click installer for Windows.
rem Registers the DeepSeek Harness plugin when present, configures the single-port agent gateway
rem (dsh / workbuddy / doubao), registers logon autostart and starts it.
setlocal EnableExtensions DisableDelayedExpansion

set "OLD_CP="
for /f "tokens=2 delims=:" %%A in ('chcp 2^>nul') do set "OLD_CP=%%A"
chcp 65001 >nul 2>nul

set "SCRIPT_NAME=%~nx0"
set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"
set "CTL=%ROOT%\scripts\agent-gateway-ctl.mjs"

set "NO_PAUSE=0"
set "DRY_RUN=0"
set "SKIP_DSH=0"
set "GATEWAY_ONLY=0"
set "NO_AUTOSTART=0"
set "NO_START=0"
set "INSTALL_DOUBAO_CLI=0"
set "BACKEND=auto"

:parse_args
if "%~1"=="" goto :args_done
if /i "%~1"=="--no-pause" goto :arg_no_pause
if /i "%~1"=="--dry-run" goto :arg_dry_run
if /i "%~1"=="--skip-dsh" goto :arg_skip_dsh
if /i "%~1"=="--gateway-only" goto :arg_gateway_only
if /i "%~1"=="--no-autostart" goto :arg_no_autostart
if /i "%~1"=="--no-start" goto :arg_no_start
if /i "%~1"=="--install-doubao-cli" goto :arg_install_doubao_cli
if /i "%~1"=="--backend" goto :arg_backend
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

:arg_skip_dsh
set "SKIP_DSH=1"
shift
goto :parse_args

:arg_gateway_only
set "GATEWAY_ONLY=1"
set "SKIP_DSH=1"
shift
goto :parse_args

:arg_no_autostart
set "NO_AUTOSTART=1"
shift
goto :parse_args

:arg_no_start
set "NO_START=1"
shift
goto :parse_args

:arg_install_doubao_cli
set "INSTALL_DOUBAO_CLI=1"
shift
goto :parse_args

:arg_backend
shift
if "%~1"=="" goto :missing_backend
set "BACKEND=%~1"
shift
goto :parse_args

:missing_backend
echo [ERROR] --backend requires a value: auto, dsh, workbuddy, or doubao.
set "EXIT_CODE=2"
set "NO_PAUSE=1"
goto :finish

:args_done
if /i not "%BACKEND%"=="auto" if /i not "%BACKEND%"=="dsh" if /i not "%BACKEND%"=="workbuddy" if /i not "%BACKEND%"=="doubao" goto :bad_backend
if not exist "%CTL%" goto :missing_ctl

where node >nul 2>nul
if errorlevel 1 goto :no_node
set "NODE_MAJOR="
for /f "delims=" %%V in ('node -p "process.versions.node.split('.')[0]" 2^>nul') do set "NODE_MAJOR=%%V"
if not defined NODE_MAJOR goto :no_node
if %NODE_MAJOR% LSS 18 goto :old_node

echo ============================================================
echo AiDevMob unified agent installer
echo ============================================================
echo Repository: %ROOT%
node --version
if /i "%DRY_RUN%"=="1" echo [DRY-RUN] No files, services or registry entries will be changed.

rem ------------------------------------------------------------------
rem 1. DeepSeek Harness plugin registration
rem ------------------------------------------------------------------
if "%SKIP_DSH%"=="1" goto :after_dsh
echo.
echo [1/4] DeepSeek Harness plugin
if /i "%DRY_RUN%"=="1" (
  echo [DRY-RUN] Would run dsh-plugin\install.bat --no-pause --skip-gateway
  goto :after_dsh
)
if not exist "%ROOT%\dsh-plugin\install.bat" (
  echo [WARN] dsh-plugin\install.bat not found; skipping DeepSeek Harness.
  goto :after_dsh
)
call "%ROOT%\dsh-plugin\install.bat" --no-pause --skip-gateway
if errorlevel 1 echo [WARN] DeepSeek Harness was not detected or registration failed. Continuing with gateway setup.
goto :after_dsh

:after_dsh
echo.
echo [2/4] Detecting agent backends
set "CODEBUDDY_FOUND="
where codebuddy >nul 2>nul
if not errorlevel 1 set "CODEBUDDY_FOUND=codebuddy"
if not defined CODEBUDDY_FOUND if exist "%ProgramFiles%\WorkBuddy\versions" for /d %%V in ("%ProgramFiles%\WorkBuddy\versions\*") do if not defined CODEBUDDY_FOUND if exist "%%~V\resources\app.asar.unpacked\cli\bin\codebuddy" set "CODEBUDDY_FOUND=%%~V\resources\app.asar.unpacked\cli\bin\codebuddy"
if not defined CODEBUDDY_FOUND if exist "%LOCALAPPDATA%\Programs\WorkBuddy\versions" for /d %%V in ("%LOCALAPPDATA%\Programs\WorkBuddy\versions\*") do if not defined CODEBUDDY_FOUND if exist "%%~V\resources\app.asar.unpacked\cli\bin\codebuddy" set "CODEBUDDY_FOUND=%%~V\resources\app.asar.unpacked\cli\bin\codebuddy"
if defined CODEBUDDY_FOUND goto :codebuddy_detected
echo [INFO] WorkBuddy Code CLI not found. Install WorkBuddy or add codebuddy to PATH.
goto :after_codebuddy

:codebuddy_detected
echo [OK] WorkBuddy CLI: %CODEBUDDY_FOUND%
echo      Start it with: "%CODEBUDDY_FOUND%" --serve --port 8321
echo      Then set CODEBUDDY_GATEWAY_TOKEN and run workbuddy-plugin, or see workbuddy-plugin\README.md.

:after_codebuddy
set "DOUBAO_FOUND="
where doubao >nul 2>nul
if not errorlevel 1 set "DOUBAO_FOUND=doubao on PATH"
if not defined DOUBAO_FOUND if exist "%TEMP%\doubao-spike\node_modules\.bin\doubao.cmd" set "DOUBAO_FOUND=temporary spike install at %TEMP%\doubao-spike"
if defined DOUBAO_FOUND goto :doubao_detected
if "%INSTALL_DOUBAO_CLI%"=="1" if not "%DRY_RUN%"=="1" (
  echo Installing @bytedance/doubao-cli globally...
  call npm install -g @bytedance/doubao-cli --no-audit --no-fund
  if not errorlevel 1 (
    where doubao >nul 2>nul
    if not errorlevel 1 set "DOUBAO_FOUND=doubao on PATH"
  )
)
:doubao_detected
if not defined DOUBAO_FOUND goto :doubao_missing
echo [OK] Doubao CLI: %DOUBAO_FOUND%
echo      Verify login with: doubao auth status --verify
echo      If doubao is not on PATH, set DOUBAO_CLI_BIN to its full path before starting doubao-plugin.
goto :after_doubao

:doubao_missing
echo [INFO] Doubao CLI not found. Install it with:
echo        npm install -g @bytedance/doubao-cli and then run doubao login
:after_doubao

rem ------------------------------------------------------------------
rem 2. Configure the single-port gateway
rem ------------------------------------------------------------------
echo.
echo [3/4] Unified agent gateway [port 12545]
if /i "%DRY_RUN%"=="1" goto :gateway_dry_run
node "%CTL%" configure --backend "%BACKEND%"
if errorlevel 1 goto :gateway_fail

if "%NO_AUTOSTART%"=="1" goto :skip_autostart
node "%CTL%" install-autostart
if errorlevel 1 echo [WARN] Could not register logon autostart. Gateway can still be started manually.
:skip_autostart

if "%NO_START%"=="1" goto :gateway_done
node "%CTL%" start
if errorlevel 1 goto :gateway_fail
node "%CTL%" status
if errorlevel 1 goto :gateway_fail
goto :gateway_done

:gateway_dry_run
node "%CTL%" configure --backend "%BACKEND%" --dry-run
if errorlevel 1 goto :gateway_fail
if "%NO_AUTOSTART%"=="1" goto :gateway_dry_start
node "%CTL%" install-autostart --backend "%BACKEND%" --dry-run
if errorlevel 1 goto :gateway_fail
:gateway_dry_start
if "%NO_START%"=="1" goto :gateway_done
echo [DRY-RUN] Would start the gateway on 127.0.0.1:12545 and print its status.

:gateway_done
echo.
echo [4/4] Done
echo   Gateway endpoint : http://127.0.0.1:12545
echo   Android endpoint : 127.0.0.1:12545 ^(unified gateway, default^) - 12541 aidevmob-server also works
echo   Backend selection: Agent tab chips ^(Auto / DSH / WorkBuddy / Doubao^)
echo   Manage gateway   : node scripts\agent-gateway-ctl.mjs status ^| stop ^| restart
if /i "%DRY_RUN%"=="1" echo [DRY-RUN] Finished. No changes were made.
set "EXIT_CODE=0"
goto :finish

:gateway_fail
echo [ERROR] Gateway setup failed. See messages above.
set "EXIT_CODE=1"
goto :finish

:bad_backend
echo [ERROR] Invalid backend "%BACKEND%". Use auto, dsh, workbuddy, or doubao.
set "EXIT_CODE=2"
set "NO_PAUSE=1"
goto :finish

:missing_ctl
echo [ERROR] Gateway control script not found: "%CTL%"
echo         Run this installer from an intact ai-mob-dev checkout.
set "EXIT_CODE=1"
goto :finish

:no_node
echo [ERROR] Node.js 18+ is required but "node" was not found on PATH.
set "EXIT_CODE=1"
goto :finish

:old_node
echo [ERROR] Node.js 18+ is required (found v%NODE_MAJOR%).
set "EXIT_CODE=1"
goto :finish

:usage
echo AiDevMob unified agent installer for Windows
echo.
echo Usage: %SCRIPT_NAME% [options]
echo.
echo   --backend ^<auto^|dsh^|workbuddy^|doubao^  Default backend (default: auto)
echo   --gateway-only       Only configure/start the gateway; skip DSH plugin registration
echo   --skip-dsh           Skip DeepSeek Harness plugin registration
echo   --no-autostart       Do not register gateway startup at logon
echo   --no-start           Configure only; do not start the gateway
echo   --install-doubao-cli Install @bytedance/doubao-cli globally when missing
echo   --dry-run            Preview actions without changing files or services
echo   --no-pause           Do not wait for a key press when finished
echo   -h, --help           Show this help
echo.
echo This installer registers the DSH plugin when available, detects WorkBuddy and
echo Doubao CLI, writes %%USERPROFILE%%\.aidevmob\agent-gateway.env, registers
echo logon autostart, and starts the single-port gateway on 127.0.0.1:12545.
echo.
echo Environment:
echo   DSH_HOME, DSH_INSTALL_DIR, DSH_REPO  Passed through to dsh-plugin\install.bat
echo   AGENT_API_TOKEN                      Optional gateway bearer token to persist
echo   AGENT_UPSTREAM_TOKEN                 Optional upstream bearer token to persist
set "EXIT_CODE=0"
set "NO_PAUSE=1"
goto :finish

:finish
if "%EXIT_CODE%"=="" set "EXIT_CODE=0"
if /i "%NO_PAUSE%"=="0" pause
if defined OLD_CP chcp %OLD_CP% >nul 2>nul
endlocal & exit /b %EXIT_CODE%
