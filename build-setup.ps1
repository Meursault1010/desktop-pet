param(
    [string]$Candidate = (Join-Path $PSScriptRoot 'releases/electron/yuki-win32-x64-release-candidate-v2/yuki-win32-x64'),
    [string]$Output,
    [string]$Iscc,
    [switch]$RequireManifest
)

$ErrorActionPreference = 'Stop'
$version = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'VERSION') -Raw).Trim()
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'VERSION is invalid.' }
$candidatePath = (Resolve-Path -LiteralPath $Candidate).Path
$package = Get-Content -LiteralPath (Join-Path $candidatePath 'resources/app/package.json') -Raw | ConvertFrom-Json
$exe = Get-Item -LiteralPath (Join-Path $candidatePath 'yuki.exe')
if ($package.version -cne $version) { throw 'The app package must match VERSION.' }
& (Join-Path $PSScriptRoot 'installer/check-release-payload.ps1') -Candidate $candidatePath

if (!$Iscc) {
    $installedCompiler = Get-Command ISCC.exe -ErrorAction SilentlyContinue
    $Iscc = @(
        $installedCompiler.Source
        (Join-Path $env:LOCALAPPDATA 'Programs/Inno Setup 6/ISCC.exe')
        (Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6/ISCC.exe')
        (Join-Path $env:ProgramFiles 'Inno Setup 6/ISCC.exe')
    ) | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) } | Select-Object -First 1
}
if (!$Iscc) { throw 'Inno Setup 6.7 or newer is required to build Yuki Setup.' }
$compilerFolder = Split-Path -Parent (Resolve-Path -LiteralPath $Iscc).Path
$outputFolder = if ($Output) { $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Output) } else {
    Join-Path $PSScriptRoot "releases/electron/release-assets-v$version"
}
$workspace = Join-Path $PSScriptRoot '.electron-build'
$art = Join-Path $workspace 'setup-art'
New-Item -Path $art,$outputFolder -ItemType Directory -Force | Out-Null
$python = Join-Path $workspace 'venv/Scripts/python.exe'
& $python (Join-Path $PSScriptRoot 'installer/make-art.py') $art
if ($LASTEXITCODE) { throw 'Could not generate Yuki Setup artwork.' }
Set-Content -LiteralPath (Join-Path $art 'setup-install.ini') -Encoding ascii -Value "[Yuki]`nInstallMode=setup"
Set-Content -LiteralPath (Join-Path $art 'enable-local-model') -Encoding ascii -Value 'Enable the verified model on first launch.'

$language = Join-Path $compilerFolder 'Languages/ChineseSimplified.isl'
if (!(Test-Path -LiteralPath $language)) {
    $language = Join-Path $art 'ChineseSimplified.isl'
    $translation = 'https://raw.githubusercontent.com/jrsoftware/issrc/is-6_7_3/Files/Languages/Unofficial/ChineseSimplified.isl'
    if (!(Test-Path -LiteralPath $language)) { Invoke-WebRequest -Uri $translation -OutFile $language }
    if ((Get-FileHash -LiteralPath $language -Algorithm SHA256).Hash -cne '7D544B9BB1D142CFA11F2E5D3CC8ABE2E55F8E066C5124E3772675AA236E1278') {
        throw 'Inno Setup Chinese translation checksum mismatch.'
    }
}

$manifest = Join-Path $candidatePath 'release-manifest.json'
if (!(Test-Path -LiteralPath $manifest)) {
    if ($RequireManifest) { throw 'Generate the matching release manifest before building the installer.' }
    $model = Join-Path $PSScriptRoot 'local-model/qwen/Qwen3.8-4B-Q4_K_M.gguf'
    $manifest = Join-Path $art 'release-manifest.json'
    @{
        version = "v$version"
        modelFile = 'Qwen3.8-4B-Q4_K_M.gguf'
        modelSha256 = (Get-FileHash -LiteralPath $model -Algorithm SHA256).Hash.ToLowerInvariant()
    } | ConvertTo-Json | Set-Content -LiteralPath $manifest -Encoding ascii
}
$release = Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json
if ($release.version -cne "v$version" -or $release.modelFile -cne 'Qwen3.8-4B-Q4_K_M.gguf' -or $release.modelSha256 -notmatch '^[0-9a-f]{64}$') {
    throw 'Setup requires a valid model manifest for this release.'
}

$modelUrl = 'https://huggingface.co/empero-ai/Qwen3.8-4B-Distill-GGUF/resolve/391fc7d/Qwen3.8-4B-Q4_K_M.gguf'
$modelSize = 2783446304L
$size = (Get-ChildItem -LiteralPath $exe.DirectoryName -File -Recurse | Where-Object Extension -NE '.gguf' | Measure-Object Length -Sum).Sum
& $Iscc '/Qp' "/DAppVersion=$version" "/DAppSize=$size" "/DCandidateDir=$candidatePath" "/DBuildOutput=$outputFolder" `
    "/DArtwork=$art" "/DChineseMessages=$language" "/DManifestPath=$manifest" `
    "/DModelHash=$($release.modelSha256)" "/DModelUrl=$modelUrl" "/DModelSize=$modelSize" (Join-Path $PSScriptRoot 'installer/yuki.iss')
if ($LASTEXITCODE) { throw 'Yuki Setup compilation failed.' }
$setup = Get-Item -LiteralPath (Join-Path $outputFolder "yuki-setup-x64-v$version.exe")
if ($setup.Length -ge 2147483648L) { throw 'Setup exceeds the GitHub Releases per-file limit.' }
$setup
