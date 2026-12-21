@echo off
setlocal
title OEMK / 3D Model Atolyesi
cd /d "%~dp0Studio" || goto missing
if not exist "engines\node.exe" goto missing
if not exist "node_modules\three\package.json" goto missing
echo OEMK / 3D Model Atolyesi
echo Atolye tarayicida aciliyor. Cikmak icin uygulamadaki Cikis dugmesini kullan.
"engines\node.exe" "server.mjs" --desktop
if errorlevel 1 pause
exit /b
:missing
echo ZIP dosyasinin tamamini bir klasore cikarin.
pause
