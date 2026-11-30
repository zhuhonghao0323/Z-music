@echo off
cd /d "%~dp0.."
start "" "%~dp0..\node_modules\electron\dist\electron.exe" .
