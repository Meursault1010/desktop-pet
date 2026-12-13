# Exercise the helper shipped with the previous release against a private,
# disposable install and profile. No real user installation is a test target.
param(
    [Parameter(Mandatory)][string]$BaseZip,
    [Parameter(Mandatory)][string]$Delta,
    [Parameter(Mandatory)][string]$TargetVersion,
    [switch]$SetupLayout
)
$ErrorActionPreference = 'Stop'
$baseFile = (Resolve-Path -LiteralPath $BaseZip).Path
$patchFile = (Resolve-Path -LiteralPath $Delta).Path
if ($TargetVersion -notmatch '^\d+\.\d+\.\d+$') { throw 'Expected a stable target version.' }
$temp = (Get-Item -LiteralPath ([IO.Path]::GetTempPath())).FullName.TrimEnd('\')
$root = Join-Path $temp ('yuki-qa-' + [Guid]::NewGuid().ToString('N'))
$stage = Join-Path $temp ('yuki-update-' + [Guid]::NewGuid().ToString('N').Substring(0,6))
$app = Join-Path $root 'yuki-win32-x64'
$profile = Join-Path $root 'profile'
$exe = Join-Path $app 'yuki.exe'
$oldEnv = @{}
$passed = $false
New-Item -ItemType Directory -Path $root,$stage | Out-Null
try {
    # Windows tar can skip Chinese ZIP entries on an English runner. Use the
    # same ZIP reader as the updater and preserve the original Unicode names.
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::ExtractToDirectory($baseFile, $root, [Text.Encoding]::UTF8)
    $from = (Get-Content -LiteralPath "$app/resources/app/package.json" -Raw | ConvertFrom-Json).version
    if (([version]$from) -ge ([version]$TargetVersion)) { throw 'Unexpected version order.' }
    if ($SetupLayout) {
        Remove-Item -LiteralPath "$app/install-yuki.ps1"
        Set-Content -LiteralPath "$app/setup-install.ini" -Encoding ascii -Value "[Yuki]`nInstallMode=setup"
        Set-Content -LiteralPath "$app/unins000.dat" -Value 'uninstaller-sentinel'
    }
    New-Item -ItemType Directory -Path $profile | Out-Null
    $envs = @{YUKI_USER_DATA=$profile; PET_SETTINGS_FILE="$root/pet.ini"; QT_QPA_PLATFORM='offscreen'}
    foreach ($name in $envs.Keys) {
        $oldEnv[$name] = [Environment]::GetEnvironmentVariable($name)
        [Environment]::SetEnvironmentVariable($name,$envs[$name])
    }
    $chat = Join-Path $profile 'conversations.json'
    $marker = Join-Path $profile 'pending-update.json'
    [IO.File]::WriteAllText($chat,'{"persistence":true,"activeId":"qa","sessions":[{"id":"qa","title":"QA","updatedAt":1796998886711,"messages":[{"id":"qa-1","role":"user","content":"Preserve this test conversation."}]}]}')
    [IO.File]::WriteAllText("$profile/desktop.json",'{"clipboardPaused":true,"city":""}')
    [IO.File]::WriteAllText("$profile/workbench-timers.json",'{"todos":[{"id":"test","text":"QA task","due":"","done":false}]}')
    $archive = Join-Path $stage 'update.zip'
    Copy-Item -LiteralPath $patchFile -Destination $archive
    Copy-Item -LiteralPath "$app/resources/app/electron/main/apply-update.ps1" -Destination "$stage/apply-update.ps1"
    $closed = Start-Process "$env:SystemRoot/System32/cmd.exe" -ArgumentList '/c exit 0' -PassThru -WindowStyle Hidden -Wait
    $pending = @{stage=$stage; version=$TargetVersion; startedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); installDir=$app}
    $plan = @{archive=$archive; sha256=(Get-FileHash -LiteralPath $archive).Hash; pid=$closed.Id;
        installDir=$app; baseVersion=$from; version=$TargetVersion; setupInstall=[bool]$SetupLayout; showProgress=$true}
    [IO.File]::WriteAllText($marker,($pending | ConvertTo-Json -Compress))
    [IO.File]::WriteAllText("$stage/plan.json",($plan | ConvertTo-Json -Compress))
    $watch = [Diagnostics.Stopwatch]::StartNew()
    & "$env:SystemRoot/System32/WindowsPowerShell/v1.0/powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$stage/apply-update.ps1" -Plan "$stage/plan.json"
    if ($LASTEXITCODE) { throw "Previous update helper failed. See $stage/update.log" }
    for ($attempt=0; $attempt -lt 60 -and (Test-Path -LiteralPath $marker); $attempt++) { Start-Sleep -Milliseconds 250 }
    if (Test-Path -LiteralPath $marker) { throw 'Update was not acknowledged by the running application.' }
    if ((Get-Content -LiteralPath "$app/resources/app/package.json" -Raw | ConvertFrom-Json).version -ne $TargetVersion) { throw 'Wrong installed version.' }
    if (!(Get-Process -Name yuki -ErrorAction SilentlyContinue | Where-Object Path -eq $exe)) { throw 'New app did not stay running.' }
    if ((Get-Content -LiteralPath $chat -Raw | ConvertFrom-Json).sessions[0].messages[0].content -ne 'Preserve this test conversation.') { throw 'Lost chat.' }
    if ((Get-Content -LiteralPath "$profile/workbench-timers.json" -Raw | ConvertFrom-Json).todos[0].text -ne 'QA task') { throw 'Lost task.' }
    if (!(Get-Content -LiteralPath "$profile/desktop.json" -Raw | ConvertFrom-Json).clipboardPaused) { throw 'Lost preferences.' }
    if ($SetupLayout -and ((Get-Content -LiteralPath "$app/unins000.dat") -ne 'uninstaller-sentinel' -or
        (Test-Path -LiteralPath "$app/install-yuki.ps1"))) { throw 'Setup layout was not preserved.' }
    $passed = $true
    Write-Host "Verified $from -> $TargetVersion, Setup layout=$SetupLayout, restarted with chat, preferences and tasks in $([Math]::Round($watch.Elapsed.TotalSeconds,1)) s."
} finally {
    foreach ($name in $oldEnv.Keys) { [Environment]::SetEnvironmentVariable($name,$oldEnv[$name]) }
    $running = Get-CimInstance Win32_Process -Filter "name='yuki.exe'" | Where-Object {
        $_.ExecutablePath -eq $exe -and $_.CommandLine -notmatch '--type='
    }
    foreach ($proc in $running) {
        if ((Get-Process -Id $proc.ProcessId -ErrorAction SilentlyContinue).Path -eq $exe) {
            & "$env:SystemRoot/System32/taskkill.exe" /PID $proc.ProcessId /T /F | Out-Null
        }
    }
    if ($passed) {
        foreach ($folder in @($root,$stage)) {
            if (!(Test-Path -LiteralPath $folder)) { continue }
            $item = Get-Item -LiteralPath $folder
            if ($item.FullName -eq $folder -and $item.Parent.FullName -eq $temp -and
                $item.Name -match '^yuki-(qa-[a-f0-9]{32}|update-[a-f0-9]{6})$' -and
                !($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                Remove-Item -LiteralPath $item.FullName -Recurse -Force -ErrorAction SilentlyContinue
            }
        }
    }
}
