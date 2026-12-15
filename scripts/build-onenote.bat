@echo off
setlocal
set "ROOT=%~dp0.."
set "TARGET=%~1"
set "DEST=%~2"
if not defined TARGET set "TARGET=x86_64-pc-windows-msvc"
if not defined DEST set "DEST=inkwell"
set "CARGO_TARGET_DIR=%ROOT%\.tools\one-target"
cargo build --locked --release --manifest-path "%~dp0onenote\Cargo.toml" --target "%TARGET%"
if errorlevel 1 exit /b 1
if not exist "%ROOT%\app\%DEST%" mkdir "%ROOT%\app\%DEST%"
copy /Y "%CARGO_TARGET_DIR%\%TARGET%\release\scribli-onenote.exe" "%ROOT%\app\%DEST%\" >nul || exit /b 1
node "%~dp0onenote\notices.cjs" "%ROOT%\app\%DEST%\OneNote-NOTICE.txt" || exit /b 1
