@echo off
setlocal
chcp 65001 >nul
set "PYTHONUTF8=1"
set "PYTHONIOENCODING=utf-8"
set "H3_PYTHON=python"
if exist "%~dp0.venv\Scripts\python.exe" set "H3_PYTHON=%~dp0.venv\Scripts\python.exe"
"%H3_PYTHON%" "%~dp0src\cli.py" %*
exit /b %errorlevel%
