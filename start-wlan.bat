@echo off
chcp 65001 >nul
title SwissPeak im WLAN
cd /d "%~dp0"
set PYTHONUTF8=1
python tools\serve_wlan.py
pause
