@echo off
setlocal
cd /d "%~dp0"
call npm run build:app
if errorlevel 1 (
  echo Build GuildDesk gagal. Periksa pesan error di atas.
  exit /b 1
)
echo Installer tersedia di src-tauri\target\release\bundle\nsis dan bundle\msi.
endlocal
