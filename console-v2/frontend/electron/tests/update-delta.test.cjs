'use strict';

const assert = require('node:assert/strict');
const {test} = require('node:test');
const {releaseAsset} = require('../main/updater.cjs');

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
