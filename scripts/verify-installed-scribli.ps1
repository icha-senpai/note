param(
    [Parameter(Mandatory)][string]$InstallDir
)

$ErrorActionPreference = "Stop"
$dir = (Resolve-Path $InstallDir).Path
$entry = Join-Path $PSScriptRoot "start-installed-scribli.ps1"
$output = Join-Path $PSScriptRoot "..\output\playwright"
$base = (New-Item -ItemType Directory -Path (Join-Path $output ("launcher-" + [guid]::NewGuid().ToString("N").Substring(0, 10)))).FullName
$env:SCRIBLI_TEST_PROFILE = (New-Item -ItemType Directory "$base\profile").FullName
$env:APPDATA = $env:SCRIBLI_TEST_PROFILE
$env:SCRIBLI_CONFIG_DIR = (New-Item -ItemType Directory "$base\config").FullName
$env:SCRIBLI_WORKSPACE_PATH = (New-Item -ItemType Directory "$base\workspace").FullName
$env:SCRIBLI_SKIP_PROTOCOL_REGISTRATION = "1"
$env:SCRIBLI_TEST_BACKGROUND = "1"
$env:NODE_ENV = "production"
[IO.File]::WriteAllText("$base\config\workspace.json", (ConvertTo-Json -InputObject @($env:SCRIBLI_WORKSPACE_PATH) -Compress))
$port = Get-Random -Minimum 16200 -Maximum 21500
$uri = "http://127.0.0.1:$port/api"
Write-Host "Launcher fixture: $base"

foreach ($cycle in 1, 2) {
    $started = Get-Date
    & $entry -InstallDir $dir -Port $port -ReadyTimeoutSeconds 35
    $engine = @(Get-CimInstance Win32_Process -Filter "Name='Inkwell.exe'" | Where-Object {
        $_.ExecutablePath -eq "$dir\resources\inkwell\Inkwell.exe" -and
        $_.CommandLine -match "--port\s+$port\b" -and $_.CreationDate -ge $started
    })
    if ($engine.Count -ne 1) { throw "Expected one owned engine" }
    $ui = Get-Process -Id $engine[0].ParentProcessId
    $ep = Get-Process -Id $engine[0].ProcessId
    if ($ui.Path -ne "$dir\Scribli.exe" -or $ui.StartTime -lt $started) { throw "Unexpected parent" }
    $listener = Get-NetTCPConnection -LocalPort $port -State Listen
    if ($listener.OwningProcess -ne $ep.Id) { throw "Wrong port owner" }
    $limit = (Get-Date).AddSeconds(25)
    do {
        Start-Sleep -Milliseconds 300
        $ready = @(Select-String -LiteralPath "$base\config\app.log" -Pattern "Background test renderer ready").Count
    } while ($ready -lt $cycle -and (Get-Date) -lt $limit)
    if ($ready -lt $cycle) { throw "Renderer not ready" }
    $boxes = (Invoke-RestMethod -Method Post -Uri "$uri/notebook/lsNotebooks" -Body '{}' -ContentType "application/json" -TimeoutSec 10).data.notebooks
    if (!$boxes.Count) { throw "No notebooks" }
    if ($cycle -eq 1) { $first = $boxes[0].id }
    elseif ($first -ne $boxes[0].id) { throw "Notebook changed" }
    try {
        & $entry -InstallDir $dir -Port $port
        throw "Duplicate start accepted"
    } catch {
        if ($_.Exception.Message -notmatch "already in use") { throw }
    }
    Write-Host "Cycle $cycle verified UI $($ui.Id), engine $($ep.Id), renderer, notebook and duplicate prevention"
    if ($ui.HasExited -or $ep.HasExited) { throw "Unexpected exit" }
    $result = Invoke-RestMethod -Method Post -Uri "$uri/system/exit" -Body '{"force":false,"execInstallPkg":0}' -ContentType "application/json" -TimeoutSec 20
    if ($result.code -ne 0 -or !$ep.WaitForExit(18000) -or !$ui.WaitForExit(18000)) { throw "Graceful exit incomplete" }
    Start-Sleep -Seconds 2
    if ([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port -contains $port) {
        throw "Unexpected listener after exit"
    }
    Write-Host "Clean exit; listener stayed closed"
}
