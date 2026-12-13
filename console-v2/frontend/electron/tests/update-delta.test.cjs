'use strict';

const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {Updater, releaseAsset} = require('../main/updater.cjs');

test('an interrupted update without a running helper clears the pending marker immediately', async () => {
  const stage = await fs.mkdtemp(path.join(os.tmpdir(), 'yuki-update-'));
  try {
    const updater = new Updater({
      app: {getVersion: () => '1.1.9', getPath: () => stage},
      changed: () => {},
      enabled: true,
    });
    await fs.writeFile(updater.marker, '{}');
    await updater.observeResult({stage, version: '1.1.10', startedAt: Date.now()});
    assert.equal(updater.snapshot().phase, 'error');
    await assert.rejects(fs.access(updater.marker), {code: 'ENOENT'});
  } finally {
    await fs.rm(stage, {recursive: true, force: true});
  }
});

test('a rejected delta is skipped after restart only for its installation and version pair',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'yuki-recovery-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const make=()=>new Updater({app:{getVersion:()=>'1.1.10',getPath:()=>dir},changed:()=>{},enabled:true});
  await fs.writeFile(path.join(dir,'result.json'),JSON.stringify({status:'base-mismatch'}));
  await make().observeResult({stage:dir,version:'1.1.11'});
  const reopened=make();
  assert.equal(await reopened.needsFullUpdate('v1.1.11'),true);
  assert.equal(await reopened.needsFullUpdate('v1.1.12'),false);
  reopened.installDir=path.join(dir,'other');
  assert.equal(await reopened.needsFullUpdate('v1.1.11'),false);
});

test('update preparation reports progress before requesting a restart', {timeout: 5000}, async () => {
  const stage = await fs.mkdtemp(path.join(os.tmpdir(), 'yuki-update-'));
  try {
    const step = path.join(stage, 'install-progress');
    await fs.writeFile(step, 'verifying 40');
    const states = [];
    let restart = false;
    const updater = new Updater({
      app: {getVersion: () => '1.1.9', getPath: () => stage},
      changed: status => {
        states.push(status);
        if (status.installStep === 'verifying') void fs.writeFile(step, 'switching -1');
      },
      quit: () => { restart = true; },
      enabled: true,
    });
    await updater.watchPreparation(stage, '1.1.10', () => false);
    assert.deepEqual(states.map(({installStep, progress}) => [installStep, progress]),
      [['verifying', 40], ['switching', undefined]]);
    assert.equal(restart, true);
  } finally {
    await fs.rm(stage, {recursive: true, force: true});
  }
});

const tag = 'v1.1.10';
const full = 'yuki-win32-x64-v1.1.10.zip';
const delta = 'yuki-update-x64-v1.1.9-to-v1.1.10.zip';
const setup = 'yuki-setup-x64-v1.1.10.exe';

function asset(name, size, overrides) {
  return {
    name, size, state: 'uploaded', digest: 'sha256:' + 'c'.repeat(64),
    browser_download_url: `https://github.com/Meursault1010/desktop-pet/releases/download/${tag}/${name}`,
    ...overrides,
  };
}

test('both editions prefer the smaller verified update built for their exact version', () => {
  const release = {tag_name: tag, assets: [asset(full, 1e9), asset(delta, 3e6), asset(setup, 1e9)]};
  for (const installed of [true, false]) {
    assert.equal(releaseAsset(release, '1.1.9', installed).baseVersion, '1.1.9');
    assert.equal(releaseAsset(release, '1.1.9', installed).size, 3e6);
    assert.equal(releaseAsset(release, '1.1.10', installed), null);
    assert.equal(releaseAsset(release, '1.1.11', installed), null);
  }
  assert.equal(releaseAsset(release, '1.1.8', false).name, full);
  assert.equal(releaseAsset(release, '1.1.8', true).manual, true);
  assert.equal(releaseAsset(release, '1.1.9', false, true).name, full);
  assert.equal(releaseAsset(release, '1.1.9', true, true).manual, true);
});

test('unsigned metadata, an unexpected URL or an oversized delta uses the edition fallback', () => {
  for (const invalid of [
    asset(delta, 1, {digest: ''}),
    asset(delta, 1, {browser_download_url: 'https://example.org/update.zip'}),
    asset(delta, 1e9 + 1),
  ]) {
    const release = {tag_name: tag, assets: [asset(full, 1e9), invalid, asset(setup, 1e9)]};
    assert.equal(releaseAsset(release, '1.1.9').name, full);
    assert.equal(releaseAsset(release, '1.1.9', true).manual, true);
  }
});
