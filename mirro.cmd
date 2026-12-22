@echo off
rem Runs a command with Mirro's private Node 24, leaving the system Node alone.
rem Example: .\mirro npm run dev
setlocal
set "PATH=%~dp0.tools\node-v24.24.0-win-x64;%PATH%"
%*
