'use strict';

const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');

test('confirmed updates retain the newest rollback and reclaim only tracked duplicate files', {
  skip: process.platform !== 'win32',
}, () => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'yuki-update-backup-test-')));
  try {
    const install = path.join(root, 'Yuki');
    const newest = path.join(root, '.yuki-previous-111111111111');
    const older = path.join(root, '.yuki-previous-222222222222');
    const allDuplicated = path.join(root, '.yuki-previous-333333333333');
    const untracked = path.join(root, '.yuki-previous-444444444444');
    const otherInstall = path.join(root, '.yuki-previous-555555555555');
    const outside = path.join(root, 'external');
    for (const directory of [install, newest, older, allDuplicated, untracked, otherInstall, outside]) {
      fs.mkdirSync(path.join(directory, 'runtime'), {recursive: true});
      fs.writeFileSync(path.join(directory, 'runtime', 'shared.bin'), 'shared');
    }
    fs.writeFileSync(path.join(older, 'runtime', 'edited.bin'), 'old data');
    fs.writeFileSync(path.join(newest, 'runtime', 'edited.bin'), 'new data');
    fs.writeFileSync(path.join(older, 'custom-model.gguf'), 'custom data');
    fs.mkdirSync(path.join(newest, 'linked-assets'));
    fs.writeFileSync(path.join(newest, 'linked-assets', 'shared.bin'), 'shared');
    fs.symlinkSync(path.join(outside, 'runtime'), path.join(older, 'linked-assets'), 'junction');
    fs.writeFileSync(older + '.owner', install);
    fs.writeFileSync(allDuplicated + '.owner', install);
    fs.writeFileSync(otherInstall + '.owner', path.join(root, 'Other Yuki'));

    // Load the production cleanup functions without starting the update helper.
    const call = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$comparison = [StringComparison]::OrdinalIgnoreCase
$utf8 = [Text.UTF8Encoding]::new($false)
function Write-UpdateLog([string]$Message) {}
$parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:YUKI_TEST_HELPER, [ref]$null, [ref]$parseErrors)
if ($parseErrors.Count) { throw ($parseErrors | Out-String) }
foreach ($name in @('Test-ReparsePoint', 'Get-UpdateStreamHash', 'Get-UpdateFileHash', 'Remove-RepeatedBackupFiles', 'Complete-RollbackBackup')) {
    $definition = $ast.EndBlock.Statements | Where-Object Name -eq $name
    . ([scriptblock]::Create($definition.Extent.Text))
}
Complete-RollbackBackup $env:YUKI_TEST_INSTALL $env:YUKI_TEST_NEWEST
`;
    const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const env = {...process.env, YUKI_TEST_INSTALL: install, YUKI_TEST_NEWEST: newest,
      YUKI_TEST_HELPER: path.join(__dirname, '../main/apply-update.ps1')};
    // Let Windows PowerShell use its own modules when npm was started in PowerShell 7.
    for (const name of Object.keys(env)) if (name.toLowerCase() === 'psmodulepath') delete env[name];
    execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(call, 'utf16le').toString('base64')], {
      env,
      windowsHide: true,
      timeout: 30000,
    });

    assert.equal(fs.readFileSync(newest + '.owner', 'utf8'), install);
    assert.equal(fs.existsSync(path.join(newest, 'runtime', 'shared.bin')), true);
    assert.equal(fs.existsSync(path.join(older, 'runtime', 'shared.bin')), false);
    assert.equal(fs.readFileSync(path.join(older, 'runtime', 'edited.bin'), 'utf8'), 'old data');
    assert.equal(fs.existsSync(path.join(older, 'custom-model.gguf')), true);
    assert.equal(fs.existsSync(path.join(outside, 'runtime', 'shared.bin')), true);
    assert.equal(fs.lstatSync(path.join(older, 'linked-assets')).isSymbolicLink(), true);
    assert.equal(fs.existsSync(allDuplicated), false);
    assert.equal(fs.existsSync(allDuplicated + '.owner'), false);
    assert.equal(fs.existsSync(path.join(untracked, 'runtime', 'shared.bin')), true);
    assert.equal(fs.existsSync(path.join(otherInstall, 'runtime', 'shared.bin')), true);
  } finally {
    fs.rmSync(root, {recursive: true, force: true});
  }
});
