param([Parameter(Mandatory = $true)][string]$Plan)

$ErrorActionPreference = 'Stop'
$comparison = [StringComparison]::OrdinalIgnoreCase
$modelFile = 'Qwen3.8-4B-Q4_K_M.gguf'
$modelRelativePath = "resources\local-model\qwen\$modelFile"
$utf8 = [Text.UTF8Encoding]::new($false)

function Test-ReparsePoint([string]$Path) {
    return ([IO.File]::GetAttributes($Path) -band [IO.FileAttributes]::ReparsePoint) -ne 0
}

function Read-Json([string]$Path) {
    return Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json
}

function Write-UpdateLog([string]$Message) {
    [IO.File]::AppendAllText($logPath, "$(Get-Date -Format o) $Message" + [Environment]::NewLine, $utf8)
}

function Write-InstallProgress([string]$Step, [int]$Percent = -1) {
    if (-not $request.showProgress) { return }
    for ($attempt = 0; $attempt -lt 5; $attempt++) {
        try {
            [IO.File]::WriteAllText($progressPath, "$Step $Percent", $utf8)
            return
        } catch [IO.IOException] {
            if ($attempt -eq 4) { throw }
            Start-Sleep -Milliseconds 25
        }
    }
}

function Write-Result([string]$Status, [string]$Message) {
    $result = @{ status = $Status; version = $targetVersion; message = $Message } | ConvertTo-Json -Compress
    [IO.File]::WriteAllText("$resultPath.tmp", $result, $utf8)
    [IO.File]::Move("$resultPath.tmp", $resultPath)
}

function Wait-ForExit([Diagnostics.Process]$Process, [int]$TimeoutMs) {
    return $null -eq $Process -or $Process.WaitForExit($TimeoutMs)
}

function Move-AppDirectory([string]$From, [string]$To) {
    # A scanner may briefly retain a handle after all Yuki processes have exited.
    for ($attempt = 1; $attempt -le 15; $attempt++) {
        try {
            [IO.Directory]::Move($From, $To)
            return
        } catch [IO.IOException] {
            if ($attempt -eq 15) { throw }
            Start-Sleep -Milliseconds 400
        }
    }
}

function Read-AppPackage([string]$Directory) {
    $exe = Join-Path $Directory 'yuki.exe'
    if (-not [IO.File]::Exists($exe) -or (Test-ReparsePoint $exe)) {
        throw 'Missing or invalid yuki.exe.'
    }
    $package = Read-Json (Join-Path $Directory 'resources\app\package.json')
    if ($package.name -cne 'yuki' -or $package.version -notmatch '^\d+\.\d+\.\d+$') {
        throw 'Invalid Yuki package identity.'
    }
    return $package
}

function Read-ReleaseManifest([string]$Directory, [string]$Version) {
    $manifest = Read-Json (Join-Path $Directory 'release-manifest.json')
    if ($manifest.version -cne "v$Version" -or $manifest.modelFile -cne $modelFile -or
        $manifest.modelSha256 -notmatch '^[a-fA-F0-9]{64}$') {
        throw 'The release manifest does not match the package.'
    }
    return $manifest
}

function Get-UpdateStreamHash([IO.Stream]$Stream) {
    # Inherited PowerShell module paths can hide Get-FileHash on Windows 5.1.
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($sha.ComputeHash($Stream)).Replace('-', '') }
    finally { $sha.Dispose() }
}

function Get-UpdateFileHash([string]$Path) {
    $stream = [IO.File]::OpenRead($Path)
    try { return Get-UpdateStreamHash $stream }
    finally { $stream.Dispose() }
}

function Expand-AppArchive([string]$ArchivePath, [string]$ExpectedHash, [string]$Destination) {
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $file = [IO.File]::Open($ArchivePath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    try {
        if ((Get-UpdateStreamHash $file) -ne $ExpectedHash) {
            throw 'The downloaded ZIP failed its SHA-256 check.'
        }
        $file.Position = 0
        $zip = [IO.Compression.ZipArchive]::new($file, [IO.Compression.ZipArchiveMode]::Read, $true)
        try {
            $paths = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
            $expanded = 0L
            foreach ($entry in $zip.Entries) {
                $expanded += $entry.Length
                if ($expanded -gt 3GB) { throw 'Expanded update is too large.' }
                $name = $entry.FullName.Replace('\', '/')
                $parts = $name.TrimEnd('/').Split('/')
                if ($parts[0] -cne 'yuki-win32-x64' -or ($parts.Length -eq 1 -and -not $name.EndsWith('/')) -or
                    ($parts.Length -gt 1 -and $parts[1] -match '^(setup-install\.ini|enable-local-model|unins\d+\..+|\.yuki-update-files\.txt)$')) {
                    throw "Entry outside Yuki's package directory: $name"
                }
                foreach ($part in $parts) {
                    if ($part -eq '' -or $part -match '[<>:"|?*\x00-\x1F]|[. ]$|^(CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³])(\.|$)') {
                        throw "Invalid Windows path in the ZIP: $name"
                    }
                }
                $attributes = $entry.ExternalAttributes
                if (($attributes -band 0x400) -or (($attributes -shr 16) -band 0xF000) -eq 0xA000) {
                    throw "Link in the ZIP: $name"
                }
                if (-not $paths.Add($name.TrimEnd('/'))) {
                    throw "Duplicate path in the ZIP: $name"
                }
            }
            [IO.Compression.ZipFileExtensions]::ExtractToDirectory($zip, $Destination)
        } finally { $zip.Dispose() }
    } finally { $file.Dispose() }
}

function Preserve-Model([string]$OldApp, [string]$NewApp, [string]$ModelHash) {
    $oldModel = Join-Path $OldApp $modelRelativePath
    if (-not [IO.File]::Exists($oldModel)) { return }
    if ((Get-UpdateFileHash $oldModel) -ne $ModelHash) {
        throw 'The installed model is incompatible with the new release.'
    }
    $newModel = Join-Path $NewApp $modelRelativePath
    [IO.Directory]::CreateDirectory((Split-Path -Parent $newModel)) | Out-Null
    try {
        if (Test-ReparsePoint $oldModel) { throw 'The installed model is a link.' }
        New-Item -ItemType HardLink -Path $newModel -Target $oldModel | Out-Null
    } catch {
        [IO.File]::Copy($oldModel, $newModel)
        if ((Get-UpdateFileHash $newModel) -ne $ModelHash) {
            throw 'The copied model failed its SHA-256 check.'
        }
    }
}

function Resolve-DeltaPath([string]$Root, [string]$Relative, [Collections.Generic.HashSet[string]]$CheckedDirectories, [switch]$NewDirectory) {
    if (-not $Relative -or $Relative.Contains('\') -or $Relative -match '\.gguf$' -or
        $Relative.Split('/')[0] -match '^(setup-install\.ini|enable-local-model|unins\d+\..+|\.yuki-update-files\.txt)$') {
        throw "Unexpected delta path: $Relative"
    }
    $absolute = $Root
    $parts = $Relative.Split('/')
    for ($index = 0; $index -lt $parts.Length; $index++) {
        $part = $parts[$index]
        if (-not $part -or $part -match '^ |[<>:"|?*\x00-\x1F]|[. ]$|^(CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³])(\.|$)') {
            throw "Invalid Windows path in delta: $Relative"
        }
        $absolute = [IO.Path]::Combine($absolute, $part)
        if ($NewDirectory) { continue }
        if ($CheckedDirectories -and $index -lt $parts.Length - 1 -and $CheckedDirectories.Contains($absolute)) { continue }
        if (([IO.File]::Exists($absolute) -or [IO.Directory]::Exists($absolute)) -and (Test-ReparsePoint $absolute)) {
            throw "Linked delta path: $Relative"
        }
        if ($null -ne $CheckedDirectories -and $index -lt $parts.Length - 1 -and [IO.Directory]::Exists($absolute)) {
            $null = $CheckedDirectories.Add($absolute)
        }
    }
    return $absolute
}

function Copy-OrLinkUpdateFile([string]$From, [string]$To) {
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($To)) | Out-Null
    if (-not [YukiUpdateFiles]::CreateHardLink($To, $From, [IntPtr]::Zero)) {
        [IO.File]::Copy($From, $To)
    }
}

function Initialize-DeltaFileOperations {
    if ('YukiUpdateFiles' -as [type]) { return }
    Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;

public static class YukiUpdateFiles {
    [DllImport("kernel32.dll", EntryPoint = "CreateHardLinkW", CharSet = CharSet.Unicode)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool CreateHardLink(string target, string source, IntPtr attributes);

    public static bool HasHash(string path, string expected) {
        using (var file = File.OpenRead(path))
        using (var sha = SHA256.Create()) {
            return String.Equals(BitConverter.ToString(sha.ComputeHash(file)).Replace("-", ""),
                expected, StringComparison.OrdinalIgnoreCase);
        }
    }
}
'@
}

function Grant-SandboxRead([string]$Directory) {
    $icacls = Join-Path $env:SystemRoot 'System32\icacls.exe'
    & $icacls $Directory /grant '*S-1-15-2-1:(OI)(CI)(RX)' /T /Q | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Unable to grant Electron sandbox read access (icacls $LASTEXITCODE)." }
}

function Read-UpdateBlock([IO.Stream]$Stream, [byte[]]$Buffer, [int]$Length) {
    $offset = 0
    while ($offset -lt $Length) {
        $read = $Stream.Read($Buffer, $offset, $Length - $offset)
        if (-not $read) { throw 'Truncated update block.' }
        $offset += $read
    }
}

function Restore-UpdateExecutable($Entry, $Item, [string]$From, [string]$To) {
    if ($Item.path -cne 'yuki.exe' -or $Item.added -or $Item.baseSha256 -cnotmatch '^[a-f0-9]{64}$' -or
        $Item.blocks -isnot [array] -or -not $Item.blocks.Count) {
        throw 'Invalid executable update blocks.'
    }
    if (-not [IO.File]::Exists($From)) { throw [IO.InvalidDataException]::new('Base executable is missing.') }
    $original = [IO.File]::Open($From, 'Open', 'Read', 'Read')
    try {
        if ($original.Length -ne $Item.size -or (Get-UpdateStreamHash $original) -ne $Item.baseSha256) {
            throw [IO.InvalidDataException]::new('Base executable was modified.')
        }
        $blocks = [Collections.Generic.HashSet[int]]::new()
        $blockSize = 1MB
        $payloadSize = 0L
        $lastBlock = -1
        foreach ($block in $Item.blocks) {
            if (($block -isnot [int] -and $block -isnot [long]) -or $block -lt 0 -or
                $block -le $lastBlock -or $block -ge [Math]::Ceiling($Item.size / $blockSize) -or -not $blocks.Add($block)) {
                throw 'Invalid executable block index.'
            }
            $lastBlock = $block
            $payloadSize += [Math]::Min($blockSize, $Item.size - ([long]$block * $blockSize))
        }
        if ($Entry.Length -ne $payloadSize) { throw 'Unexpected executable patch length.' }
        $original.Position = 0
        $patch = $Entry.Open()
        try {
            $output = [IO.File]::Open($To, 'CreateNew', 'Write', 'None')
            try {
                $buffer = [byte[]]::new($blockSize)
                for ($index = 0; $output.Position -lt $Item.size; $index++) {
                    $length = [int][Math]::Min($blockSize, $Item.size - $output.Position)
                    if ($blocks.Contains($index)) {
                        Read-UpdateBlock $patch $buffer $length
                        $original.Position += $length
                    } else { Read-UpdateBlock $original $buffer $length }
                    $output.Write($buffer, 0, $length)
                }
            } finally { $output.Dispose() }
        } finally { $patch.Dispose() }
    } finally { $original.Dispose() }
}

function Expand-AppDelta([string]$ArchivePath, [string]$ExpectedHash, [string]$Install, [string]$Destination,
    [string]$BaseVersion, [string]$TargetVersion, [bool]$SetupInstall) {
    Initialize-DeltaFileOperations
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $file = [IO.File]::Open($ArchivePath, 'Open', 'Read', 'Read')
    try {
        if ((Get-UpdateStreamHash $file) -ne $ExpectedHash) { throw 'Invalid delta SHA-256.' }
        $file.Position = 0
        $zip = [IO.Compression.ZipArchive]::new($file, 'Read', $true)
        try {
            $entries = [Collections.Generic.Dictionary[string,IO.Compression.ZipArchiveEntry]]::new([StringComparer]::Ordinal)
            foreach ($entry in $zip.Entries) {
                if (($entry.ExternalAttributes -band 0x400) -or (($entry.ExternalAttributes -shr 16) -band 0xF000) -eq 0xA000) {
                    throw 'Links are not supported in update packages.'
                }
                $entries.Add($entry.FullName, $entry)
            }
            $index = $entries['delta.json']
            if ($index.Length -gt 8MB) { throw 'Delta manifest is too large.' }
            $reader = [IO.StreamReader]::new($index.Open(), $utf8)
            try { $manifest = ConvertFrom-Json -InputObject $reader.ReadToEnd() } finally { $reader.Dispose() }
            if ($manifest.schema -ne 1 -or $manifest.base -cne $BaseVersion -or $manifest.target -cne $TargetVersion) {
                throw 'Delta version mismatch.'
            }
            $paths = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
            $discard = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
            $added = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
            $null = $entries.Remove('delta.json')
            $expanded = 0L
            $processed = 0
            $lastPercent = -1
            $baseDirectories = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
            foreach ($item in $manifest.files) {
                $percent = [int][Math]::Floor(100 * $processed / $manifest.files.Count)
                if ($percent -ne $lastPercent) {
                    Write-InstallProgress 'verifying' $percent
                    $lastPercent = $percent
                }
                $processed++
                $relative = [string]$item.path
                $to = Resolve-DeltaPath $Destination $relative -NewDirectory
                if (-not $paths.Add($relative) -or $item.size -isnot [ValueType] -or $item.size -lt 0 -or
                    $item.payload -isnot [bool] -or $item.added -isnot [bool] -or ($item.added -and -not $item.payload) -or
                    $item.sha256 -cnotmatch '^[a-f0-9]{64}$') { throw "Invalid delta file: $relative" }
                $expanded += [long]$item.size
                if ($expanded -gt 3GB) { throw 'Expanded update is too large.' }
                $null = $discard.Add($relative)
                if ($item.payload) {
                    $key = "files/$relative"
                    $entry = $entries[$key]
                    $null = $entries.Remove($key)
                    if ($SetupInstall -and $relative -ceq 'install-yuki.ps1') { continue }
                    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($to)) | Out-Null
                    if ($null -ne $item.blocks) {
                        Restore-UpdateExecutable $entry $item (Resolve-DeltaPath $Install $relative $baseDirectories) $to
                    } else {
                        if ($entry.Length -ne $item.size) { throw "Invalid delta payload size: $relative" }
                        [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $to)
                    }
                    if (-not [YukiUpdateFiles]::HasHash($to, $item.sha256)) {
                        throw "Invalid delta payload digest: $relative"
                    }
                    if ($item.added) { $null = $added.Add($relative) }
                } else {
                    if ($SetupInstall -and $relative -ceq 'install-yuki.ps1') { continue }
                    $from = Resolve-DeltaPath $Install $relative $baseDirectories
                    if (-not [IO.File]::Exists($from) -or [IO.FileInfo]::new($from).Length -ne $item.size -or
                        -not [YukiUpdateFiles]::HasHash($from, $item.sha256)) {
                        throw [System.IO.InvalidDataException]::new("Base file is missing or modified: $relative")
                    }
                    Copy-OrLinkUpdateFile $from $to
                }
            }
            if ($entries.Count) { throw 'Unexpected files in the delta archive.' }
            foreach ($relative in $manifest.remove) {
                $null = Resolve-DeltaPath $Destination $relative -NewDirectory
                if (-not $discard.Add($relative)) { throw "Conflicting deleted path: $relative" }
            }
            $null = $discard.Add($modelRelativePath.Replace('\', '/'))
            Copy-LocalUpdateFiles $Install $Destination $Install $discard
            if ($SetupInstall) { Write-SetupUpdateFiles $Install $Destination $paths $added }
        } finally { $zip.Dispose() }
    } finally { $file.Dispose() }
}

function Copy-LocalUpdateFiles([string]$Directory, [string]$Destination, [string]$Root,
    [Collections.Generic.HashSet[string]]$Discard) {
    foreach ($entry in [IO.DirectoryInfo]::new($Directory).EnumerateFileSystemInfos()) {
        $relative = $entry.FullName.Substring($Root.Length + 1).Replace('\', '/')
        if ($Discard.Contains($relative) -or $relative -eq '.yuki-update-files.txt') { continue }
        if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Linked local file: $relative" }
        if ($entry -is [IO.DirectoryInfo]) {
            [IO.Directory]::CreateDirectory((Join-Path $Destination $relative)) | Out-Null
            Copy-LocalUpdateFiles $entry.FullName $Destination $Root $Discard
        } else {
            [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName((Join-Path $Destination $relative))) | Out-Null
            [IO.File]::Copy($entry.FullName, (Join-Path $Destination $relative))
        }
    }
}

function Write-SetupUpdateFiles([string]$Install, [string]$Destination,
    [Collections.Generic.HashSet[string]]$Current, [Collections.Generic.HashSet[string]]$Added) {
    if (-not [IO.File]::Exists((Join-Path $Destination 'setup-install.ini'))) { throw 'Missing Setup marker.' }
    $existing = Join-Path $Install '.yuki-update-files.txt'
    if ([IO.File]::Exists($existing)) {
        if ((Test-ReparsePoint $existing) -or [IO.FileInfo]::new($existing).Length -gt 8MB) { throw 'Invalid Setup update list.' }
        foreach ($relative in [IO.File]::ReadAllLines($existing)) {
            if ($Current.Contains($relative) -and $relative -cne 'install-yuki.ps1') { $null = $Added.Add($relative) }
        }
    }
    # A UTF-8 BOM lets Inno Setup read names across Windows locales.
    [IO.File]::WriteAllLines((Join-Path $Destination '.yuki-update-files.txt'), [string[]]@($Added), [Text.UTF8Encoding]::new($true))
}

function Restore-SetupLayout([string]$Install, [string]$Destination) {
    # The portable archive has the same application files, but Setup owns
    # the local uninstaller, its registration and any optional model flag.
    $launcher = Join-Path $Destination 'install-yuki.ps1'
    if ([IO.File]::Exists($launcher)) { [IO.File]::Delete($launcher) }
    $current = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $added = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($file in [IO.Directory]::EnumerateFiles($Destination, '*', 'AllDirectories')) {
        $relative = $file.Substring($Destination.Length + 1).Replace('\','/')
        $null = $current.Add($relative)
        if (-not [IO.File]::Exists((Join-Path $Install $relative))) { $null = $added.Add($relative) }
    }
    $discard = [Collections.Generic.HashSet[string]]::new($current, [StringComparer]::OrdinalIgnoreCase)
    # These runtime trees must come entirely from the verified build. Mixing
    # old Python/DLL versions or obsolete renderer chunks can break startup.
    foreach ($tree in @('resources/pet/python', 'resources/app', 'resources/ocr')) {
        $null = $discard.Add($tree)
    }
    $null = $discard.Add('install-yuki.ps1')
    $null = $discard.Add($modelRelativePath.Replace('\','/'))
    Copy-LocalUpdateFiles $Install $Destination $Install $discard
    Write-SetupUpdateFiles $Install $Destination $current $added
}

function Set-SetupDisplayVersion([string]$Install, [string]$Version) {
    # This is the AppId declared in installer/yuki.iss.
    $registryPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{0C2748F9-59A4-49FA-ADC3-B442D6AC6937}_is1'
    $record = Get-ItemProperty -LiteralPath $registryPath -ErrorAction SilentlyContinue
    if ($record.InstallLocation -and $record.InstallLocation.TrimEnd('\').Equals($Install, $comparison)) {
        Set-ItemProperty -LiteralPath $registryPath -Name DisplayVersion -Value $Version
    }
}

function Start-Yuki([string]$Directory, [string]$ReadyFile = '') {
    $previousReadyFile = $env:YUKI_UPDATE_READY_FILE
    $previousBackground = $env:YUKI_BACKGROUND_UPDATE
    try {
        $env:YUKI_UPDATE_READY_FILE = $ReadyFile
        if ($request.automatic) { $env:YUKI_BACKGROUND_UPDATE = '1' }
        return Start-Process -FilePath (Join-Path $Directory 'yuki.exe') -WorkingDirectory $Directory -WindowStyle Hidden -PassThru
    } finally {
        $env:YUKI_UPDATE_READY_FILE = $previousReadyFile
        $env:YUKI_BACKGROUND_UPDATE = $previousBackground
    }
}

function Wait-ForStartup([Diagnostics.Process]$Process, [string]$ReadyFile) {
    $deadline = [Diagnostics.Stopwatch]::StartNew()
    while ($deadline.Elapsed.TotalSeconds -lt 60) {
        if ($Process.HasExited) { throw "The new Yuki exited with code $($Process.ExitCode)." }
        if ([IO.File]::Exists($ReadyFile) -and [IO.File]::ReadAllText($ReadyFile).Trim() -eq [string]$Process.Id) { return }
        Start-Sleep -Milliseconds 250
    }
    throw 'The new Yuki did not finish startup.'
}

function Remove-RepeatedBackupFiles([string]$Backup, [string]$Reference) {
    # Never follow a directory junction or symlink. Compare bytes so that files
    # saved or modified by the user remain recoverable in the older backup.
    if ((Test-ReparsePoint $Backup) -or (Test-ReparsePoint $Reference)) { return $false }
    $empty = $true
    foreach ($entry in (Get-ChildItem -LiteralPath $Backup -Force)) {
        $referencePath = Join-Path $Reference $entry.Name
        try {
            $peer = Get-Item -LiteralPath $referencePath -Force -ErrorAction SilentlyContinue
            if ($null -eq $peer -or (Test-ReparsePoint $entry.FullName) -or (Test-ReparsePoint $peer.FullName) -or
                $entry.PSIsContainer -ne $peer.PSIsContainer) {
                $empty = $false
            } elseif ($entry.PSIsContainer) {
                if (-not (Remove-RepeatedBackupFiles $entry.FullName $peer.FullName)) { $empty = $false }
            } elseif ($entry.Length -eq $peer.Length -and
                (Get-UpdateFileHash $entry.FullName) -ceq
                (Get-UpdateFileHash $peer.FullName)) {
                [IO.File]::Delete($entry.FullName)
            } else {
                $empty = $false
            }
        } catch {
            $empty = $false
        }
    }
    if ($empty) { [IO.Directory]::Delete($Backup) }
    return $empty
}

function Complete-RollbackBackup([string]$Install, [string]$NewestBackup) {
    $installPath = [IO.Path]::GetFullPath($Install)
    $backupPath = [IO.Path]::GetFullPath($NewestBackup)
    $backupParent = Split-Path -Parent $installPath
    if (-not (Split-Path -Parent $backupPath).Equals($backupParent, $comparison) -or
        (Split-Path -Leaf $backupPath) -cnotmatch '^\.yuki-previous-[a-f0-9]{12}$' -or
        (Test-ReparsePoint $backupPath)) { return }

    # A sibling record identifies a rollback directory created by a confirmed
    # update for this installation. Older unmarked directories are left alone.
    $newRecord = [IO.File]::Open("$backupPath.owner", [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
    try {
        $bytes = $utf8.GetBytes($installPath)
        $newRecord.Write($bytes, 0, $bytes.Length)
    } finally { $newRecord.Dispose() }

    foreach ($record in (Get-ChildItem -LiteralPath $backupParent -File -Force -Filter '.yuki-previous-*.owner')) {
        if ($record.Name -cnotmatch '^\.yuki-previous-[a-f0-9]{12}\.owner$' -or
            $record.FullName.Equals("$backupPath.owner", $comparison) -or
            $record.Length -gt 4096 -or (Test-ReparsePoint $record.FullName)) { continue }
        try {
            if (-not [IO.File]::ReadAllText($record.FullName, $utf8).Equals($installPath, $comparison)) { continue }
            $oldBackup = [IO.Path]::GetFullPath((Join-Path $backupParent $record.BaseName))
            if (-not (Split-Path -Parent $oldBackup).Equals($backupParent, $comparison) -or
                $oldBackup.Equals($installPath, $comparison)) { continue }
            if (-not [IO.Directory]::Exists($oldBackup) -or (Remove-RepeatedBackupFiles $oldBackup $backupPath)) {
                [IO.File]::Delete($record.FullName)
            }
        } catch {
            try { Write-UpdateLog "Retained previous files at $($record.BaseName): $($_.Exception.Message)" } catch {}
        }
    }
}

$planPath = [IO.Path]::GetFullPath($Plan)
$stage = Split-Path -Parent $planPath
$stageParent = (Get-Item -LiteralPath (Split-Path -Parent $stage)).FullName.TrimEnd('\')
$tempRoots = @($env:TEMP, $env:TMP, [IO.Path]::GetTempPath()) | Where-Object { $_ }
$validStage = $false
foreach ($tempRoot in $tempRoots) {
    $tempDirectory = Get-Item -LiteralPath $tempRoot -ErrorAction SilentlyContinue
    if ($tempDirectory -and $tempDirectory.FullName.TrimEnd('\').Equals($stageParent, $comparison)) {
        $validStage = $true
        break
    }
}
if (-not $validStage -or (Split-Path -Leaf $stage) -notmatch '^yuki-update-[a-zA-Z0-9-]+$' -or
    (Test-ReparsePoint $stage) -or (Test-ReparsePoint $planPath)) {
    throw 'Invalid update staging directory.'
}
Set-Location -LiteralPath $stage
$resultPath = Join-Path $stage 'result.json'
$logPath = Join-Path $stage 'update.log'
$readyPath = Join-Path $stage 'startup-ready'
$progressPath = Join-Path $stage 'install-progress'
$targetVersion = $null
$oldProcess = $null
$newProcess = $null
$restartOld = $false
$originalMoved = $false
$replacementMoved = $false
$archiveValidated = $false
$workDirectory = $null
$failureMessage = '更新准备失败，文件已保留。'
$failureStatus = 'error'

try {
    $request = Read-Json $planPath
    $targetVersion = [string]$request.version
    $oldProcessId = [int]$request.pid
    $sha256 = [string]$request.sha256
    if ($targetVersion -notmatch '^\d+\.\d+\.\d+$' -or $oldProcessId -le 0 -or $oldProcessId -eq $PID -or $sha256 -notmatch '^[a-fA-F0-9]{64}$') {
        throw 'Invalid update plan.'
    }
    $archive = [IO.Path]::GetFullPath([string]$request.archive)
    if (-not (Split-Path -Parent $archive).Equals($stage, $comparison) -or
        [IO.Path]::GetExtension($archive) -ne '.zip' -or (Test-ReparsePoint $archive)) {
        throw 'Invalid update archive path.'
    }
    $archiveValidated = $true
    $installDir = [IO.Path]::GetFullPath([string]$request.installDir).TrimEnd('\')
    if ($installDir -notmatch '^[A-Za-z]:\\.+$' -or (Test-ReparsePoint $installDir) -or
        $stage.StartsWith($installDir + '\', $comparison)) {
        throw 'Invalid Yuki installation directory.'
    }
    $currentApp = Read-AppPackage $installDir
    $null = Read-ReleaseManifest $installDir $currentApp.version
    if ([version]$currentApp.version -ge [version]$targetVersion) { throw 'The version in the plan is not newer.' }
    $oldProcess = Get-Process -Id $oldProcessId -ErrorAction SilentlyContinue
    if ($oldProcess -and -not $oldProcess.HasExited) {
        try {
            # The process may have been launched via an 8.3 short path.
            $runningExe = [IO.Path]::GetFullPath($oldProcess.MainModule.FileName)
            if (-not (Join-Path $installDir 'yuki.exe').Equals($runningExe, $comparison)) {
                throw 'The running process does not match this installation.'
            }
        } catch {
            if (-not $oldProcess.HasExited) { throw }
        }
    }
    # A preflight failure must not restart an app that is still running
    # (including one about to retry with the full package).
    $restartOld = -not $oldProcess -or $oldProcess.HasExited

    $parent = Split-Path -Parent $installDir
    $suffix = [Guid]::NewGuid().ToString('N').Substring(0, 12)
    $workDirectory = Join-Path $parent ".yuki-stage-$suffix"
    $oldDirectory = Join-Path $parent ".yuki-previous-$suffix"
    $candidate = Join-Path $workDirectory 'yuki-win32-x64'
    if ((Test-Path -LiteralPath $workDirectory) -or (Test-Path -LiteralPath $oldDirectory)) {
        $workDirectory = $null
        throw 'Update work directory is occupied.'
    }
    [IO.Directory]::CreateDirectory($workDirectory) | Out-Null
    Write-UpdateLog "Preparing Yuki $targetVersion in $workDirectory"
    Write-InstallProgress 'verifying'
    $failureMessage = '更新包校验或解压失败。请检查磁盘空间后重试。'
    if ([bool]$request.setupInstall -ne [IO.File]::Exists((Join-Path $installDir 'setup-install.ini'))) {
        throw 'Update plan does not match the installation type.'
    }
    if ($request.baseVersion) {
        if ($request.baseVersion -cne $currentApp.version) {
            throw 'Delta plan does not match the installed app.'
        }
        [IO.Directory]::CreateDirectory($candidate) | Out-Null
        try {
            Expand-AppDelta $archive $sha256 $installDir $candidate $currentApp.version $targetVersion ([bool]$request.setupInstall)
        } catch [System.IO.InvalidDataException] {
            $failureStatus = 'base-mismatch'
            $failureMessage = '现有程序文件与增量包不匹配。重新检查更新可改用完整包。'
            throw
        }
    } else {
        Expand-AppArchive $archive $sha256 $workDirectory
        if ($request.setupInstall) { Restore-SetupLayout $installDir $candidate }
    }
    $newApp = Read-AppPackage $candidate
    if ($newApp.version -cne $targetVersion) { throw 'Version in the archive does not match the update plan.' }
    $newManifest = Read-ReleaseManifest $candidate $targetVersion
    if (Test-Path -LiteralPath (Join-Path $candidate $modelRelativePath)) {
        throw 'The update ZIP unexpectedly includes model weights.'
    }
    $failureMessage = '无法沿用已安装的本地模型。请按新版发布说明手动升级。'
    Write-InstallProgress 'preparing'
    Preserve-Model $installDir $candidate $newManifest.modelSha256

    $failureMessage = '无法写入 Yuki 的安装目录。请检查目录权限后重试。'
    Grant-SandboxRead $candidate

    if ($request.automatic -and $oldProcess -and -not $oldProcess.HasExited) {
        # A conversation may have started during preparation. Electron checks
        # for idle a second time before it grants permission to switch.
        Write-InstallProgress 'waiting'
        $permission = Join-Path $stage 'allow-switch'
        while (-not $oldProcess.HasExited) {
            if ([IO.File]::Exists($permission) -and [IO.File]::ReadAllText($permission) -eq [string]$oldProcessId) { break }
            Start-Sleep -Milliseconds 500
        }
        if ($oldProcess.HasExited) { $restartOld = $false; throw 'Application closed before update was approved.' }
    }
    $failureMessage = 'Yuki 未完全退出。请关闭 Yuki 后重试。'
    $restartOld = $true
    Write-InstallProgress 'switching'
    if (-not (Wait-ForExit $oldProcess 60000)) { throw 'The running Yuki did not exit.' }
    $failureMessage = '无法替换程序文件。请关闭占用程序目录的窗口后重试。'
    Write-UpdateLog 'Switching app directories.'
    Move-AppDirectory $installDir $oldDirectory
    $originalMoved = $true
    Move-AppDirectory $candidate $installDir
    $replacementMoved = $true
    $failureMessage = '新版未能启动，已恢复旧版。'
    $newProcess = Start-Yuki $installDir $readyPath
    Wait-ForStartup $newProcess $readyPath
    # Startup is the commit point. Reporting or cleanup failures cannot undo it.
    try { Write-UpdateLog "Updated to $targetVersion. Previous files: $oldDirectory" } catch {}
    try {
        if ($request.setupInstall) {
            Set-SetupDisplayVersion $installDir $targetVersion
            # Setup's uninstaller owns only the active app directory.
            if (-not $request.baseVersion) {
                Complete-RollbackBackup $installDir $oldDirectory
            } elseif ((Split-Path -Parent $oldDirectory).Equals($parent, $comparison) -and
                (Split-Path -Leaf $oldDirectory) -cmatch '^\.yuki-previous-[a-f0-9]{12}$' -and
                -not (Test-ReparsePoint $oldDirectory)) {
                Remove-Item -LiteralPath $oldDirectory -Recurse -ErrorAction Stop
            }
        } else { Complete-RollbackBackup $installDir $oldDirectory }
    } catch { try { Write-UpdateLog $_.ToString() } catch {} }
    try { Write-Result 'success' '' } catch { try { Write-UpdateLog $_.ToString() } catch {} }
    try { Remove-Item -LiteralPath $archive -Force -ErrorAction SilentlyContinue } catch {}
} catch {
    $details = $_.ToString()
    try { Write-UpdateLog $details } catch {}
    if ($originalMoved) {
        try {
            if ($newProcess -and -not $newProcess.HasExited) {
                $taskkill = Join-Path $env:SystemRoot 'System32\taskkill.exe'
                & $taskkill /PID $newProcess.Id /T /F 2>&1 | Out-Null
                if (-not (Wait-ForExit $newProcess 10000)) { throw 'The failed Yuki could not be stopped.' }
            }
            if ($replacementMoved) { Move-AppDirectory $installDir $candidate }
            Move-AppDirectory $oldDirectory $installDir
        } catch {
            $failureMessage = "自动恢复失败。旧版程序保存在 $oldDirectory"
            $restartOld = $false
            try { Write-UpdateLog $_.ToString() } catch {}
        }
    }
    if ($archiveValidated) {
        try { Remove-Item -LiteralPath $archive -Force -ErrorAction SilentlyContinue } catch {}
    }
    try { Write-Result $failureStatus $failureMessage } catch {}
    if ($restartOld -and (Wait-ForExit $oldProcess 30000)) {
        try { Start-Yuki $installDir | Out-Null } catch { try { Write-UpdateLog $_.ToString() } catch {} }
    }
    exit 1
} finally {
    if ($workDirectory -and (Test-Path -LiteralPath $workDirectory) -and
        (Split-Path -Parent ([IO.Path]::GetFullPath($workDirectory))).Equals($parent, $comparison) -and
        (Split-Path -Leaf $workDirectory) -match '^\.yuki-stage-[a-f0-9]{12}$' -and
        -not (Test-ReparsePoint $workDirectory)) {
        Remove-Item -LiteralPath $workDirectory -Recurse -Force -ErrorAction SilentlyContinue
    }
}
