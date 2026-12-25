@echo off
cd /d "%~dp0"
py -3 serve.py --port 0
if errorlevel 1 pause
