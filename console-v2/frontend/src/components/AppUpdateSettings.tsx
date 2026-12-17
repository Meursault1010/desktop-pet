import {useEffect, useState} from 'react';
import {Download, RefreshCw, RotateCw} from 'lucide-react';
import {host} from '../host';
import type {UpdateStatus} from '../host/types';
import {Toggle} from './SettingControls';

function formatSize(bytes?: number) {
  if (!bytes || bytes < 0) return '';
  if (bytes < 1e6) return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : `${Math.round(bytes / 1e6)} MB`;
}

function statusText(status: UpdateStatus) {
  const version = status.version ? ` v${status.version.replace(/^v/, '')}` : '';
  switch (status.phase) {
    case 'checking': return '正在检查更新…';
    case 'current': return '已是最新版本';
    case 'available': return ['发现新版本' + version, status.manual ? '请下载 Setup 并选择升级' :
      [status.incremental && '增量更新', formatSize(status.size)].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
    case 'downloading': return status.progress === 100 ? '正在准备更新…' : '正在下载更新…';
    case 'ready': return status.automatic ? `新版${version} 已就绪，收起工作台后会在空闲时自动安装` : `新版${version} 已下载并校验，点击「安装更新」后自动重启`;
    case 'installing':
      if (status.installStep === 'verifying') return '正在校验文件并准备新版…';
      if (status.installStep === 'preparing') return '正在处理模型和安装权限…';
      if (status.installStep === 'waiting') return '准备完成，收起工作台后会在空闲时重启';
      return '正在切换版本并重启…';
    case 'error': return status.message || '更新失败，请重试。';
    case 'unsupported': return status.message || '请在 Windows 发布版中使用更新功能';
    default: return status.automatic ? '将自动检查并下载正式版，优先使用增量包' : '可检查是否有新版本';
  }
}

export function AppUpdateSettings() {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [requestError, setRequestError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!host?.updateStatus) return;
    let active = true;
    let receivedUpdate = false;
    const unsubscribe = host.onUpdateStatus?.(next => {
      if (!active) return;
      receivedUpdate = true;
      setStatus(next);
      setRequestError('');
    });
    void host.updateStatus().then(current => {
      if (active && !receivedUpdate) setStatus(current);
    }).catch(() => {
      if (active && !receivedUpdate) setRequestError('无法读取更新状态，请重试。');
    });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);

  const phase = status?.phase;
  const locked = busy || phase === 'checking' || phase === 'downloading' || phase === 'installing';
  const download = phase === 'available' || phase === 'downloading';
  const install = phase === 'ready' || phase === 'installing';
  const setupUpdate = phase === 'available' && status?.manual;
  const action = download ? host?.updateDownload : install ? host?.updateInstall : host?.updateCheck;
  const actionLabel = setupUpdate ? '打开下载页' : download ? '下载更新' : install ? '安装更新' : '检查更新';
  const ActionIcon = download ? Download : install ? RotateCw : RefreshCw;
  const progress = status?.progress;

  async function changeAutomatic(enabled:boolean) {
    if (!host?.updateAutomatic || locked) return;
    setBusy(true);
    setRequestError('');
    try { setStatus(await host.updateAutomatic(enabled)); }
    catch { setRequestError('无法保存更新偏好，请重试。'); }
    finally { setBusy(false); }
  }

  async function runAction() {
    if (!action || locked) return;
    setBusy(true);
    setRequestError('');
    try {
      if (setupUpdate) await host?.openExternal?.('https://github.com/Meursault1010/desktop-pet/releases/latest');
      else setStatus(await action());
    } catch {
      setRequestError('更新操作失败，请重试。');
    } finally {
      setBusy(false);
    }
  }

  return (<>
    {host?.updateAutomatic && status && phase !== 'unsupported' && (
      <Toggle label="自动更新" checked={!!status.automatic} disabled={locked}
        description="启动时和每 12 小时检查一次。收起工作台，电脑空闲 2 分钟后自动安装并重启。聊天、翻译和模型任务期间会等待。"
        onChange={enabled=>void changeAutomatic(enabled)}/>
    )}
    <div className="setting-row app-update-row">
      <span>
        <strong>版本更新</strong>
        {status?.currentVersion && <small>当前版本 v{status.currentVersion.replace(/^v/, '')}</small>}
        <small role="status" className={requestError || phase === 'error' ? 'app-update-error' : undefined}>
          {requestError || (status ? statusText(status) : host?.updateStatus ? '正在读取更新状态…' : '请在 Windows 发布版中使用更新功能')}
        </small>
        {(phase === 'downloading' || phase === 'installing') && (
          <span className="app-update-progress">
            <progress aria-label={phase === 'downloading' ? '更新下载进度' : '更新校验进度'} max={100} value={progress} />
            {progress !== undefined && <small aria-hidden="true">{Math.floor(progress)}%</small>}
          </span>
        )}
      </span>
      {action && phase !== 'unsupported' && (
        <button type="button" className={`button ${install || download ? 'primary' : 'secondary'}`} disabled={locked} onClick={() => void runAction()}>
          <ActionIcon aria-hidden="true" size={15} />{actionLabel}
        </button>
      )}
    </div></>
  );
}
