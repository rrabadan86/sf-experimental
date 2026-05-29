@echo off
title Slimfit Watchdog
color 0A

:: ─── Configurações ─────────────────────────────────────────
set "APP_DIR=%~dp0"
set "LOG_FILE=%APP_DIR%logs\watchdog.log"
set "SCHEDULER_LOG=%APP_DIR%logs\scheduler.log"
set "LOCK_FILE=%APP_DIR%logs\watchdog.lock"
set "RESTART_DELAY=15"
set "MAX_LOG_SIZE=5242880"

:: Cria diretório de logs se não existir
if not exist "%APP_DIR%logs" mkdir "%APP_DIR%logs"

REM --- Protecao contra multiplas instancias ---
REM Verifica se ja existe um watchdog rodando
if exist "%LOCK_FILE%" (
    REM Verifica se o PID no lock file ainda esta ativo
    for /f "tokens=*" %%a in (%LOCK_FILE%) do set "OLD_PID=%%a"
    tasklist /FI "PID eq %OLD_PID%" 2>nul | find "%OLD_PID%" >nul
    if not errorlevel 1 (
        echo [%date% %time%] Watchdog ja esta rodando - PID %OLD_PID% - Saindo.
        echo [%date% %time%] Watchdog ja esta rodando - PID %OLD_PID% - Saindo. >> "%LOG_FILE%"
        exit /b 0
    )
    echo [%date% %time%] Lock antigo encontrado - PID %OLD_PID% morto - Assumindo controle.
)

:: Grava PID atual no lock file
echo %RANDOM%%RANDOM% > "%LOCK_FILE%"

echo ============================================
echo   Slimfit - Watchdog (Auto-restart)
echo   Dir: %APP_DIR%
echo ============================================
echo.

:: ─── Loop principal ────────────────────────────────────────
:loop
echo [%date% %time%] Iniciando scheduler...
echo [%date% %time%] Scheduler iniciado >> "%LOG_FILE%"

:: Rotaciona o log se ficar muito grande (> 5MB)
if exist "%SCHEDULER_LOG%" (
    for %%A in ("%SCHEDULER_LOG%") do (
        if %%~zA GTR %MAX_LOG_SIZE% (
            echo [%date% %time%] Rotacionando log do scheduler... >> "%LOG_FILE%"
            move /y "%SCHEDULER_LOG%" "%SCHEDULER_LOG%.old" >nul 2>&1
        )
    )
)

cd /d "%APP_DIR%"
node src/scheduler.js >> "%SCHEDULER_LOG%" 2>&1

set "EXIT_CODE=%ERRORLEVEL%"
echo.
echo [%date% %time%] Scheduler parou! (exit code: %EXIT_CODE%) Reiniciando em %RESTART_DELAY%s...
echo [%date% %time%] Scheduler parou (exit code: %EXIT_CODE%), reiniciando em %RESTART_DELAY%s... >> "%LOG_FILE%"
timeout /t %RESTART_DELAY% /nobreak >nul
goto loop
