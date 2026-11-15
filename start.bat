@echo off
chcp 65001 >nul 2>&1
setlocal enabledelayedexpansion

echo ========================================
echo   Round Robin for LM Studio - Start
echo ========================================
echo.

REM Check if node is installed
where node >nul 2>nul
if %errorlevel% neq 0 (
    echo [ERROR] Node.js not found in PATH. Please install it from https://nodejs.org/
    pause
    exit /b 1
)

for /f "tokens=*" %%i in ('node --version') do set NODE_VERSION=%%i
echo [OK] Node.js !NODE_VERSION! detected.

REM Check if npm is installed
where npm >nul 2>nul
if %errorlevel% neq 0 (
    echo [ERROR] npm not found. Please install it from https://nodejs.org/
    pause
    exit /b 1
)

for /f "tokens=*" %%i in ('npm --version') do set NPM_VERSION=%%i
echo [OK] npm !NPM_VERSION! detected.
echo.

REM Install dependencies if node_modules doesn't exist or is empty
if not exist "node_modules" (
    echo Installing dependencies...
    call npm install --legacy-peer-deps
    if %errorlevel% neq 0 (
        echo.
        echo [ERROR] npm install failed. Check the output above.
        pause
        exit /b 1
    )
    echo Dependencies installed successfully.
) else (
    echo node_modules already exists, skipping install.
)

echo.
echo Starting development server on http://localhost:3000 ...
echo.
call npx tsx server.ts

REM If the process exits for any reason, pause so user can see output
pause
