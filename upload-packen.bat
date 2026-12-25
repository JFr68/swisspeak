@echo off
chcp 65001 >nul
cd /d "%~dp0"
set PYTHONUTF8=1
python tools\pack_upload.py
if errorlevel 1 (pause & exit /b)
start "" explorer "%~dp0upload"
