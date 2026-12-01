@echo off
REM Velxio one-command launcher for Windows. Forwards to run.ps1.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0run.ps1" %*
