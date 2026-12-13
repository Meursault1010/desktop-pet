param([Parameter(Mandatory)][string]$Candidate)

$root = (Resolve-Path -LiteralPath $Candidate).Path
$profileFile = '^(?:(?:conversations|yuki-session-[a-f0-9-]+|companion-memory|clipboard-history|desktop|workbench(?:-timers)?|pending-update|update-fallback|model|persona-memory-backup.*)\.json(?:\.\d+\.[a-f0-9-]+)?(?:\.tmp)?|Yuki-对话\.txt)$'
$profileFolder = '^(?:\.qoder|\.electron-build|userData|conversations\.json\.archive|Local Storage|Session Storage|IndexedDB|Cache|logs)$'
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
