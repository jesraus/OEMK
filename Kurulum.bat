@echo off
chcp 65001 >nul
title OEMK 1.5.2 · Kurulum Sihirbazi
cd /d "%~dp0"
echo.
echo ============================================================
echo   OEMK 1.5.2 · Tamamen Acik Kaynak Yerel 3D Atolye Kurulumu
echo ============================================================
echo.
echo  [1] Hizli Arayuz ve Paket Kurulumu (~80 MB, 30 sn)
echo      (Logo/Yazi, Iskelet, Deneme Sahnesi, PBR Studyosu, Ornekler)
echo.
echo  [2] CPU Surumu - TripoSR + Tum Araclar (~2 GB)
echo.
echo  [3] CPU + NVIDIA GPU - TRELLIS.2 1024 PBR (~19 GB, Onerilen)
echo.
echo  [4] Tam Kurulum - Tum Motorlar + SkinTokens WSL
echo.
set /p secim="Seciminiz (1-4) [varsayilan 2]: "
if "%secim%"=="" set secim=2

set "ARGS="
if "%secim%"=="1" set "ARGS=-UiOnly"
if "%secim%"=="2" set "ARGS=-SkipGPU -SkipSkin"
if "%secim%"=="3" set "ARGS=-SkipSkin"
if "%secim%"=="4" set "ARGS="

where pwsh >nul 2>&1
if %errorlevel%==0 (
  pwsh -NoProfile -ExecutionPolicy Bypass -File "%~dp0Kur.ps1" %ARGS%
) else (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Kur.ps1" %ARGS%
)

if %errorlevel% neq 0 (
  echo.
  echo [HATA] Kurulum tamamlanamadi. Yukaridaki hata mesajini kontrol et.
  echo Gereksinimler: Node.js 20+ LTS ^(nodejs.org^) ve Git ^(git-scm.com^).
  pause
  exit /b 1
)
echo.
echo Kurulum tamamlandi! OEMK.exe cift tiklayarak baslatabilirsin.
pause
