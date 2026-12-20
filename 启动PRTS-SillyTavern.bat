@echo off
cd /d "%~dp0"

set "NODE_EXE=%~dp0runtime\node\node.exe"
set "NPM_CMD=%~dp0runtime\node\npm.cmd"
if not exist "%NODE_EXE%" set "NODE_EXE=node"
if not exist "%NPM_CMD%" set "NPM_CMD=npm"

if /i "%NODE_EXE%"=="node" (
    where node >nul 2>nul
    if errorlevel 1 (
        echo [PRTS-SillyTavern] Bundled Node runtime not found and node is not on PATH.
        echo Please re-extract the full package including the runtime\node folder.
        pause
        exit /b 1
    )
)

if not exist node_modules (
    echo [PRTS-SillyTavern] First launch: installing dependencies with bundled npm, please wait...
    call "%NPM_CMD%" install --no-audit --no-fund --omit=dev
)

start "" wscript.exe "%~dp0PRTS-SillyTavern.vbs"
