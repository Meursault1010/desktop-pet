'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {createHash, randomUUID} = require('node:crypto');
const {pipeline} = require('node:stream/promises');

const MODEL_FILE = 'Qwen3.8-4B-Q4_K_M.gguf';
// Same revision and byte count as Setup. Neither URL nor path comes from the renderer.
const MODEL_URL = 'https://huggingface.co/empero-ai/Qwen3.8-4B-Distill-GGUF/resolve/391fc7d/' + MODEL_FILE;
const MODEL_BYTES = 2783446304;

function modelParts(root, version, destination = path.join(root, 'resources/local-model/qwen', MODEL_FILE), {bytes = MODEL_BYTES, fetchImpl = fetch} = {}) {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'release-manifest.json'), 'utf8'));
  if (!/^\d+\.\d+\.\d+$/.test(version) || manifest.version !== `v${version}` ||
      manifest.modelFile !== MODEL_FILE || !/^[a-f\d]{64}$/i.test(manifest.modelSha256 ?? '')) {
    throw new Error('应用包的本地模型清单无效。');
  }
  const names = ['part01', 'part02'].map(suffix => `yuki-model-v${version}.${suffix}`);
  const find = folder => {
    const files = names.map(name => path.join(folder, name));
    return files.every(file => fs.statSync(file, {throwIfNoEntry:false})?.isFile()) ? files : null;
  };

  let checked;
  function signature() {
    const stat = fs.statSync(destination, {throwIfNoEntry:false});
    if (!stat) return null;
    if (!stat.isFile()) throw Error('模型路径无法读取，请检查文件夹权限。');
    return {size:stat.size, id:[stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join(':')};
  }
  function status() {
    try {
      const file = signature();
      if (!file) return 'missing';
      if (file.size !== bytes) return 'corrupt';
      if (checked?.id === file.id) return checked.valid ? 'verified' : 'corrupt';
      return 'installed';
    } catch {return 'unreadable';}
  }
  async function verify(signal, progress = () => {}) {
    signal.throwIfAborted();
    const file = signature();
    if (!file || file.size !== bytes) return false;
    const hash = createHash('sha256');
    let done = 0;
    for await (const chunk of fs.createReadStream(destination, {highWaterMark:1024*1024,signal})) {
      hash.update(chunk);
      progress(done += chunk.length, bytes);
    }
    signal.throwIfAborted();
    if (file.id !== signature()?.id) throw Error('校验期间模型文件有变化，请重新检查。');
    checked = {id:file.id, valid:hash.digest('hex') === manifest.modelSha256.toLowerCase()};
    return checked.valid;
  }
  async function install(files, signal, progress = () => {}) {
    signal.throwIfAborted();
    const original = signature();
    if (original && status() !== 'corrupt') return;
    await fs.promises.mkdir(path.dirname(destination), {recursive:true});
    const space = await fs.promises.statfs(path.dirname(destination));
    if (space.bavail * space.bsize < bytes) throw Error('可用空间不足，请在模型所在磁盘腾出至少 2.8 GB 后重试。');
    const temp = `${destination}.${randomUUID()}.partial`;
    const hash = createHash('sha256');
    const output = fs.createWriteStream(temp, {flags:'wx'});
    const outputClosed = new Promise(resolve => output.once('close', resolve));
    const network = new AbortController();
    let timeout;
    function resetTimeout() {
      clearTimeout(timeout);
      timeout = setTimeout(() => network.abort(), 60000);
      timeout.unref();
    }
    async function* source() {
      if (files) {
        for (const file of files) {
          signal.throwIfAborted();
          yield* fs.createReadStream(file, {highWaterMark:1024*1024,signal});
        }
        return;
      }
      resetTimeout();
      const response = await fetchImpl(MODEL_URL, {signal:AbortSignal.any([signal,network.signal]),credentials:'omit'});
      if (response.status !== 200 || !response.body) throw Error('模型下载失败，请检查网络或改用两个分卷导入。');
      for await (const chunk of response.body) {
        resetTimeout();
        yield chunk;
      }
    }
    let done = 0;
    async function* contents() {
      for await (const chunk of source()) {
        done += chunk.length;
        if (done > bytes) throw Error('模型文件大小异常，请重新下载。');
        hash.update(chunk);
        progress(done, bytes);
        yield chunk;
      }
    }
    try {
      await pipeline(contents(), output, {signal});
      await outputClosed;
      if (done !== bytes || hash.digest('hex') !== manifest.modelSha256.toLowerCase()) {
        throw new Error(files ? '模型分卷校验失败，请重新下载同一版本的两个分卷。' : '模型校验失败，请重试下载或改用分卷导入。');
      }
      signal.throwIfAborted();
      if (original?.id !== signature()?.id) throw Error('安装期间模型文件有变化，请重新检查。');
      await fs.promises.rename(temp, destination);
      checked = {id:signature().id, valid:true};
    } catch (error) {
      if (network.signal.aborted) throw Error('模型下载超时，请检查网络或改用分卷导入。');
      if (error.code === 'ENOSPC') throw Error('可用空间不足，请腾出至少 2.8 GB 后重试。');
      if (!files && error.message === 'fetch failed') throw Error('无法连接模型下载站，请检查网络或改用分卷导入。');
      throw error;
    } finally {
      clearTimeout(timeout);
      network.abort();
      output.destroy();
      await outputClosed;
      await fs.promises.rm(temp, {force:true}).catch(() => {});
    }
  }
  return {find, install, verify, status};
}

module.exports = {modelParts};
