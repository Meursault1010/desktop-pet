'use strict';

const {spawn} = require('node:child_process');
const {createHash} = require('node:crypto');
const fs = require('node:fs/promises');
const {constants, createWriteStream, realpathSync} = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {Readable, Transform} = require('node:stream');
const {pipeline} = require('node:stream/promises');

const REPOSITORY = 'Meursault1010/desktop-pet';
const RELEASE_API = `https://api.github.com/repos/${REPOSITORY}/releases/latest`;
const VERSION = /^(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})$/;
const SHA256 = /^sha256:([a-f\d]{64})$/i;
const STAGE = /^yuki-update-[a-z\d]{6}$/i;
const MODEL_FILE = 'Qwen3.8-4B-Q4_K_M.gguf';
const MAX_ARCHIVE = 2 ** 31 - 1;
const CHECK_INTERVAL = 12 * 60 * 60 * 1000;
const stageRoot = path.resolve(os.tmpdir());
const samePath = (left, right) => path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase();
function sameDirectory(left, right) {
  if (samePath(left, right)) return true;
  try {
    return samePath(realpathSync.native(left), realpathSync.native(right));
  } catch {
    return false;
  }
}
const validStage = dir => typeof dir === 'string' && path.isAbsolute(dir)
  && STAGE.test(path.basename(dir)) && sameDirectory(path.dirname(dir), stageRoot);
const resultFile = 'result.json';

function processIsRunning(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

class UpdateError extends Error {}

function releaseAsset(release, current, setupInstall = false, fullOnly = false) {
  if (!release || release.draft || release.prerelease || typeof release.tag_name !== 'string'
      || !release.tag_name.startsWith('v')) throw new UpdateError('暂时无法读取正式版本信息。');
  const version = release.tag_name.slice(1);
  if (!VERSION.test(version)) throw new UpdateError('发布版本号无效。');
  const parts = current.split('.').map(Number);
  const next = version.split('.').map(Number);
  const firstDifference = next.findIndex((part, i) => part !== parts[i]);
  if (firstDifference === -1 || next[firstDifference] < parts[firstDifference]) return null;
  const assetByName = name => {
    const url = `https://github.com/${REPOSITORY}/releases/download/v${version}/${name}`;
    const asset = release.assets?.find(item => item.name === name);
    const sha256 = SHA256.exec(asset?.digest || '')?.[1].toLowerCase();
    if (asset?.state !== 'uploaded' || asset.browser_download_url !== url || !sha256
        || !Number.isSafeInteger(asset.size) || asset.size < 1 || asset.size > MAX_ARCHIVE) return null;
    return {version, name, url, sha256, size: asset.size};
  };
  const full = assetByName(`yuki-win32-x64-v${version}.zip`);
  const delta = !fullOnly && assetByName(`yuki-update-x64-v${current}-to-v${version}.zip`);
  if (delta && (!full || delta.size < full.size)) return {...delta, baseVersion: current};
  if (setupInstall && assetByName(`yuki-setup-x64-v${version}.exe`)) return {version, manual: true};
  if (setupInstall || !full) {
    throw new UpdateError('新版暂不支持应用内安装，请前往 GitHub 发布页下载。');
  }
  return full;
}

async function assetResponse(url, signal) {
  let target = new URL(url);
  for (let redirects = 0; redirects < 5; redirects++) {
    if (target.protocol !== 'https:' || target.port || target.username || target.password ||
        !['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(target.hostname)) {
      throw new UpdateError('更新下载地址无效。');
    }
    const response = await fetch(target, {signal, redirect: 'manual'});
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    await response.body?.cancel();
    const location = response.headers.get('location');
    if (!location) break;
    target = new URL(location, target);
  }
  throw new UpdateError('暂时无法获取更新包。');
}

class Updater {
  constructor({app, changed, log, quit, enabled, setupInstall = false}) {
    this.changed = changed;
    this.log = log;
    this.quit = quit;
    this.enabled = enabled && VERSION.test(app.getVersion());
    this.setupInstall = setupInstall;
    this.installDir = path.dirname(process.execPath);
    this.userData = app.getPath('userData');
    this.marker = path.join(this.userData, 'pending-update.json');
    this.fallback = path.join(this.userData, 'update-fallback.json');
    this.state = {phase: this.enabled ? 'idle' : 'unsupported', currentVersion: app.getVersion()};
  }

  snapshot() {
    return {...this.state};
  }

  set(phase, details = {}) {
    this.state = {phase, currentVersion: this.state.currentVersion, ...details};
    this.changed(this.snapshot());
    return this.snapshot();
  }

  fail(error, fallback, details) {
    this.log('Yuki 更新：' + (error.code || error.name || 'Error')
      + (error instanceof UpdateError ? ' ' + error.message : ''));
    return this.set('error', {...details, message: error instanceof UpdateError ? error.message : fallback});
  }

  async start(readyFile) {
    if (!this.enabled) return;
    const installed = await fs.lstat(this.installDir).catch(() => null);
    const dataLocation = path.relative(this.installDir, this.userData);
    const dataIsExternal = path.isAbsolute(dataLocation) || dataLocation === '..' || dataLocation.startsWith('..' + path.sep);
    const release = await fs.readFile(path.join(this.installDir, 'release-manifest.json'), 'utf8')
      .then(JSON.parse).catch(() => null);
    if (!/^[a-z]:\\.+/i.test(this.installDir) || !installed?.isDirectory() || !dataIsExternal
        || release?.version !== `v${this.state.currentVersion}`
        || release.modelFile !== MODEL_FILE || !/^[a-f\d]{64}$/i.test(release.modelSha256)) {
      this.enabled = false;
      this.set('unsupported', {message: '请从本机磁盘上完整解压的发布版检查更新。'});
      return;
    }
    const pending = await fs.readFile(this.marker, 'utf8').then(JSON.parse).catch(() => null);
    if (validStage(pending?.stage) && typeof pending.version === 'string' && VERSION.test(pending.version)
        && (!pending.installDir || (typeof pending.installDir === 'string' && sameDirectory(pending.installDir, this.installDir)))) {
      this.set('installing', {version: pending.version});
      if (readyFile && path.basename(readyFile) === 'startup-ready'
          && sameDirectory(path.dirname(readyFile), pending.stage) && pending.version === this.state.currentVersion) {
        await fs.writeFile(readyFile, String(process.pid), {flag: 'wx'});
        // Older helpers do not record their PID and still need time to commit.
        if (!pending.helperPid) pending.legacyReadyAt = Date.now();
      }
      await this.observeResult(pending);
    }
    if (this.stopped) return;
    if (this.state.phase === 'idle') {
      this.initialCheck = setTimeout(() => void this.check(true), 15000);
      this.initialCheck.unref();
    }
    this.interval = setInterval(() => void this.check(true), CHECK_INTERVAL);
    this.interval.unref();
  }

  async observeResult(pending) {
    let result;
    try {
      result = JSON.parse(await fs.readFile(path.join(pending.stage, resultFile), 'utf8'));
    } catch {
      if (this.stopped) return;
      const now = Date.now();
      const activeHelper = processIsRunning(pending.helperPid) && Number.isFinite(pending.startedAt)
        && now - pending.startedAt < 15 * 60 * 1000;
      if (activeHelper || (Number.isFinite(pending.legacyReadyAt) && now - pending.legacyReadyAt < 60_000)) {
        this.resultTimer = setTimeout(() => void this.observeResult(pending), 2000);
        this.resultTimer.unref();
        return;
      }
      result = {status: 'error', message: '上次更新中断，请重新检查更新。'};
    }
    await fs.unlink(this.marker).catch(() => {});
    if (result?.status === 'success' && this.state.currentVersion === pending.version) {
      await fs.unlink(this.fallback).catch(() => {});
      await this.removeStage(pending.stage);
      this.set('current');
    } else {
      if (result?.status === 'base-mismatch') {
        this.failedDeltaVersion = pending.version;
        // Switching off a bad patch must survive quitting the app between retries.
        await fs.writeFile(this.fallback, JSON.stringify({from:this.state.currentVersion,to:pending.version,
          installDir:this.installDir})).catch(()=>{});
      }
      this.set('error', {version:pending.version,message: String(result?.message || '安装未完成，请重新检查更新。').slice(0, 250)});
    }
  }

  async needsFullUpdate(tag) {
    if (this.failedDeltaVersion && tag === 'v'+this.failedDeltaVersion) return true;
    const saved=await fs.readFile(this.fallback,'utf8').then(JSON.parse).catch(()=>null);
    return saved?.from===this.state.currentVersion && typeof saved.installDir==='string'
      && sameDirectory(this.installDir,saved.installDir) && tag==='v'+saved.to;
  }

  async check(background = false) {
    if (!this.enabled || this.stopped || ['checking', 'downloading', 'installing'].includes(this.state.phase)
        || (background && ['ready', 'error'].includes(this.state.phase))) return this.snapshot();
    if (this.state.phase === 'ready') return this.snapshot();
    const previous = this.state;
    this.set('checking');
    try {
      const response = await fetch(RELEASE_API, {
        headers: {Accept: 'application/vnd.github+json', 'User-Agent': 'Yuki-Updater'},
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error(`GitHub HTTP ${response.status}`);
      const release = await response.json();
      const asset = releaseAsset(release, this.state.currentVersion, this.setupInstall,
        await this.needsFullUpdate(release?.tag_name));
      if (this.stopped) return this.snapshot();
      this.asset = asset;
      if (!asset) return this.set('current');
      return this.set('available', {version: asset.version, size: asset.size,
        manual: asset.manual, incremental: Boolean(asset.baseVersion)});
    } catch (error) {
      if (this.stopped) return this.snapshot();
      if (background) return this.set(previous.phase, previous);
      this.asset = null;
      return this.fail(error, '检查更新失败，请稍后重试。');
    }
  }

  async download() {
    if (this.stopped || !this.asset || this.asset.manual || !['available', 'error'].includes(this.state.phase)) return this.snapshot();
    const {version, url, size, sha256, name, baseVersion} = this.asset;
    const incremental = Boolean(baseVersion);
    this.set('downloading', {version, size, incremental, progress: 0});
    const controller = new AbortController();
    this.controller = controller;
    let stage, deadline;
    const resetDeadline = () => {
      clearTimeout(deadline);
      deadline = setTimeout(() => controller.abort(), 60000);
      deadline.unref();
    };
    try {
      stage = await fs.mkdtemp(path.join(stageRoot, 'yuki-update-'));
      const archive = path.join(stage, name);
      resetDeadline();
      const response = await assetResponse(url, controller.signal);
      if (response.status !== 200 || !response.body) throw new Error(`Download HTTP ${response.status}`);
      const hash = createHash('sha256');
      let received = 0, progress = 0;
      const meter = new Transform({transform: (chunk, _encoding, callback) => {
        received += chunk.length;
        if (received > size) return callback(new UpdateError('更新包大小不符，请重新下载。'));
        hash.update(chunk);
        resetDeadline();
        const percent = Math.min(99, Math.floor(received * 100 / size));
        if (percent > progress) {
          progress = percent;
          this.set('downloading', {version, size, incremental, progress});
        }
        callback(null, chunk);
      }});
      await pipeline(Readable.fromWeb(response.body), meter, createWriteStream(archive, {flags: 'wx'}), {signal: controller.signal});
      if (received !== size || hash.digest('hex') !== sha256) throw new UpdateError('更新包校验失败，请重新下载。');
      if (this.stopped) {
        await this.removeStage(stage);
        return this.snapshot();
      }
      this.downloaded = {stage, archive, version, sha256, baseVersion};
      return this.set('ready', {version, size, incremental, progress: 100});
    } catch (error) {
      if (stage) await this.removeStage(stage);
      if (this.stopped) return this.snapshot();
      return this.fail(error, error.code === 'ENOSPC' ? '磁盘空间不足，清理后再试。' : '下载更新失败，请检查网络后重试。', {version, size});
    } finally {
      clearTimeout(deadline);
      this.controller = null;
    }
  }

  async install() {
    if (this.stopped || this.state.phase !== 'ready' || !this.downloaded) return this.snapshot();
    const {stage, ...download} = this.downloaded;
    this.set('installing', {version: download.version, installStep: 'verifying'});
    try {
      const plan = path.join(stage, 'plan.json');
      const helper = path.join(stage, 'apply-update.ps1');
      await fs.access(path.dirname(this.installDir), constants.W_OK);
      await fs.copyFile(path.join(__dirname, 'apply-update.ps1'), helper);
      await fs.writeFile(plan, JSON.stringify({...download, pid: process.pid, installDir: this.installDir,
        setupInstall: this.setupInstall, showProgress: true}));
      if (this.stopped) throw new Error('App is exiting');
      const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
      const output = await fs.open(path.join(stage, 'helper.log'), 'a');
      let child;
      try {
        child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper, '-Plan', plan],
          {cwd: stage, detached: true, windowsHide: true, stdio: ['ignore', output.fd, output.fd]});
        await new Promise((resolve, reject) => {
          child.once('spawn', resolve);
          child.once('error', reject);
        });
      } finally {
        await output.close();
      }
      await fs.writeFile(this.marker, JSON.stringify({
        stage, version: download.version, startedAt: Date.now(), installDir: this.installDir, helperPid: child.pid,
      }));
      child.unref();
      this.downloaded = null;
      let exited = false;
      child.once('exit', () => { exited = true; });
      void this.watchPreparation(stage, download.version, () => exited || child.exitCode !== null || child.signalCode !== null);
      return this.snapshot();
    } catch (error) {
      await fs.unlink(this.marker).catch(() => {});
      await this.removeStage(stage);
      this.downloaded = null;
      return this.fail(error, '无法启动更新程序，请重新下载后再试。', {version: download.version});
    }
  }

  async watchPreparation(stage, version, hasExited) {
    const stepFile = path.join(stage, 'install-progress');
    while (!this.stopped) {
      const progress = await fs.readFile(stepFile, 'utf8').catch(() => '');
      if (this.stopped) return;
      const stageResult = await fs.readFile(path.join(stage, resultFile), 'utf8').catch(() => '');
      if (this.stopped) return;
      if (stageResult) {
        await this.observeResult({stage, version, startedAt: Date.now()});
        return;
      }
      if (hasExited()) {
        // The helper can atomically publish the final result between the read
        // above and the exit event. Keep the base-mismatch diagnosis in that race.
        if (await fs.stat(path.join(stage,resultFile)).catch(()=>null)) {
          await this.observeResult({stage,version});
          return;
        }
        await fs.unlink(this.marker).catch(() => {});
        this.set('error', {version, message: '更新程序提前退出，当前版本仍可使用。请重新检查更新或运行新版 Setup 升级。'});
        return;
      }
      const match = /^(verifying|preparing|switching) (-1|\d{1,2})$/.exec(progress);
      if (match) {
        const installStep = match[1];
        const percent = Number(match[2]);
        if (this.state.installStep !== installStep || this.state.progress !== (percent < 0 ? undefined : percent)) {
          this.set('installing', {version, installStep, progress: percent < 0 ? undefined : percent});
        }
        if (installStep === 'switching') {
          this.quit();
          return;
        }
      }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  }

  removeStage(stage) {
    if (validStage(stage)) return fs.rm(stage, {recursive: true, force: true}).catch(() => {});
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.initialCheck);
    clearTimeout(this.resultTimer);
    clearInterval(this.interval);
    this.controller?.abort();
    if (this.downloaded && this.state.phase !== 'installing') void this.removeStage(this.downloaded.stage);
  }
}

module.exports = {Updater, releaseAsset};
