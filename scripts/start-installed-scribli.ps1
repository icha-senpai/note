param(
    [string]$InstallDir = "$env:LOCALAPPDATA\Programs\Scribli",
    [ValidateRange(1, 65535)][int]$Port = 6806,
    [int]$ReadyTimeoutSeconds = 20,
    [switch]$NoReadyCheck
)

$ErrorActionPreference = "Stop"

$exe = Join-Path $InstallDir "Scribli.exe"
if (-not (Test-Path $exe)) {
    throw "Scribli.exe was not found at $exe"
}

# Codex shells can inject this for Node tooling; Scribli must inherit a normal Electron environment.
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue

if ([System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port -contains $Port) {
    throw "Port $Port is already in use. Choose a free port with -Port."
}
$process = Start-Process -FilePath $exe -WorkingDirectory $InstallDir -ArgumentList "--port=$Port" -PassThru
Write-Host "Started Scribli PID $($process.Id)"

if ($NoReadyCheck) {
    return
}

$deadline = (Get-Date).AddSeconds($ReadyTimeoutSeconds)
$versionUri = "http://127.0.0.1:$Port/api/system/version"
$progressUri = "http://127.0.0.1:$Port/api/system/bootProgress"
while ((Get-Date) -lt $deadline) {
    if ($process.HasExited) {
        throw "Scribli exited before the Inkwell API became ready. Exit code: $($process.ExitCode)"
    }
    try {
        $progress = Invoke-RestMethod -Method Post -Uri $progressUri -TimeoutSec 2
        if ($progress.code -eq 0 -and $progress.data.progress -eq 100) {
            $response = Invoke-RestMethod -Method Post -Uri $versionUri -TimeoutSec 2
            if ($response.code -eq 0 -and $response.data -match '^\d+\.\d+\.\d+' -and -not $process.HasExited) {
                Write-Host "Inkwell API ready on port $Port, version $($response.data)"
                return
            }
        }
    } catch {
        # Inkwell may not be listening while the desktop starts.
    }
    Start-Sleep -Milliseconds 500
}

throw "Timed out waiting for Inkwell API at $versionUri"
