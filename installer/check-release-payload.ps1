param([Parameter(Mandatory)][string]$Candidate)

$root = (Resolve-Path -LiteralPath $Candidate).Path
$profileFile = '^(?:conversations|companion-memory|clipboard-history|workbench(?:-timers)?|pending-update|model|persona-memory-backup.*)\.json(?:\.tmp)?$'
$profileFolder = '^(?:\.qoder|\.electron-build|userData|Local Storage|Session Storage|IndexedDB|Cache|logs)$'
foreach ($item in Get-ChildItem -LiteralPath $root -Recurse -Force) {
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "Unexpected link in release payload: $($item.Name)"
    }
    if (($item.PSIsContainer -and $item.Name -match $profileFolder) -or
        (!$item.PSIsContainer -and ($item.Name -match $profileFile -or $item.Name -ieq 'settings.ini'))) {
        throw "User data must not be included in the release payload: $($item.Name)"
    }
}
$preset = Get-Content -LiteralPath (Join-Path $root 'resources/app/electron/main/persona-preset.json') -Raw | ConvertFrom-Json
if ($preset.memory -ne '') { throw 'The public Yuki preset must start with empty personal memory.' }
