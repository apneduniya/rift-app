@echo off
title Otie onboarding - http://localhost:4321
cd /d "%~dp0"
if "%1"=="noopen" (node serve.mjs) else (node serve.mjs --open)
if errorlevel 1 pause
