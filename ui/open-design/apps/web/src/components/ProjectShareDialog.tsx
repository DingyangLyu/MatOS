import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../i18n';
import { Icon } from './Icon';
import { canonicalMatOSInviteUrl } from './project-invite-import';
import styles from './ProjectShareDialog.module.css';

interface ProjectInvite {
  id: string;
  projectLabel?: string;
  label?: string;
  assetRefs?: string[];
  maxUses: number;
  usedCount: number;
  expiresAt?: string;
  createdAt: string;
  revokedAt?: string;
  active: boolean;
}

async function readJson<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => null) as
    | T
    | { error?: string | { message?: string } }
    | null;
  if (!response.ok) {
    const raw = body && typeof body === 'object' && 'error' in body ? body.error : null;
    const message = typeof raw === 'string' ? raw : raw?.message;
    throw new Error(message || `HTTP ${response.status}`);
  }
  return body as T;
}

async function copyText(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}

export function ProjectShareDialog({
  projectName,
  projectPath,
  mode = 'project',
  selectedAssetCount = 0,
  selectedAssetRefs,
  onClose,
}: {
  projectName: string;
  projectPath: string | null;
  mode?: 'project' | 'assets';
  selectedAssetCount?: number;
  selectedAssetRefs?: string[];
  onClose: () => void;
}) {
  const { locale, t } = useI18n();
  const zh = locale.toLowerCase().startsWith('zh');
  const assetOnly = mode === 'assets';
  const effectiveSelectedAssetCount = selectedAssetRefs?.length ?? selectedAssetCount;
  const copy = assetOnly
    ? zh
      ? {
          title: '共享所选资产',
          hint: `对方将获得所选资产的只读快照。此链接不授予项目访问权限。`,
          create: '生成资产邀请链接',
          copied: '资产邀请链接已复制',
          copy: '复制链接',
          active: '现有资产邀请',
          empty: '当前选择还没有有效的资产邀请。',
          unavailable: '缺少可验证这些资产来源的项目工作区路径。',
          uses: '可接收人数',
          expiry: '有效期',
          days: '天',
          revoke: '撤销',
          used: '已使用',
          selectedAssets: `将共享 ${effectiveSelectedAssetCount} 项资产和可导出的依赖。`,
          noAssets: `请至少选择一项资产。`,
          restart: `接受邀请将重新加载接收方工作区。撤销链接也会收回该链接授予的访问权限。`,
        }
      : {
          title: 'Share selected assets',
          hint: `Share a read-only snapshot of the selected assets without granting project access.`,
          create: 'Create asset invite link',
          copied: 'Asset invite link copied',
          copy: 'Copy link',
          active: 'Existing asset invites',
          empty: 'This selection has no active asset invites.',
          unavailable: 'The source project path needed to validate these assets is unavailable.',
          uses: 'Recipients',
          expiry: 'Expires in',
          days: 'days',
          revoke: 'Revoke',
          used: 'used',
          selectedAssets: `Share ${effectiveSelectedAssetCount} selected assets and exportable dependencies.`,
          noAssets: `Select at least one asset.`,
          restart: `Accepting reloads the recipient workspace. Revoking removes access granted by this link.`,
        }
    : zh
    ? {
        title: '共享项目',
        hint: `协作者可读写这个项目下的文件、对话和项目内资产。请先移除不适合共享的内容。`,
        create: '生成邀请链接',
        copied: '邀请链接已复制',
        copy: '复制链接',
        active: '现有邀请',
        empty: '当前项目还没有有效邀请。',
        unavailable: '该项目没有可共享的工作区路径。',
        uses: '可加入人数',
        expiry: '有效期',
        days: '天',
        revoke: '撤销',
        used: '已使用',
        selectedAssets: `个人资产与模型凭据不会随项目共享。`,
        noAssets: `需要授权个人资产时，请通过项目资产面板单独分享。`,
        restart: `接受邀请会重新加载协作者工作区。撤销链接会断开受影响的工作区，请先保存进度。`,
      }
    : {
        title: 'Share project',
        hint: `Collaborators can read and edit the project directory, including its conversations and local assets. Remove private files before sharing.`,
        create: 'Create invite link',
        copied: 'Invite link copied',
        copy: 'Copy link',
        active: 'Existing invites',
        empty: 'This project has no active invites.',
        unavailable: 'This project has no shareable workspace path.',
        uses: 'People',
        expiry: 'Expires in',
        days: 'days',
        revoke: 'Revoke',
        used: 'used',
        selectedAssets: `Private assets and model credentials stay in your own workspace.`,
        noAssets: `Share personal assets separately from the project asset picker.`,
        restart: `Accepting reloads the collaborator workspace. Revoking disconnects affected workspaces. Save work first.`,
      };
  const [invites, setInvites] = useState<ProjectInvite[]>([]);
  const [maxUses, setMaxUses] = useState(8);
  const [expiresInDays, setExpiresInDays] = useState(7);
  const [created, setCreated] = useState<{ id: string; url: string } | null>(null);
  const [now, setNow] = useState(Date.now);
  const [busy, setBusy] = useState<'load' | 'create' | string | null>('load');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const apiBase = assetOnly ? '/api/assets/invites' : '/api/projects/invites';

  const load = useCallback(async () => {
    setBusy('load');
    setError(null);
    try {
      const listUrl = projectPath
        ? `${apiBase}?projectPath=${encodeURIComponent(projectPath)}`
        : apiBase;
      const body = await readJson<{ invites?: ProjectInvite[] }>(
        await fetch(listUrl, { headers: { accept: 'application/json' } }),
      );
      setNow(Date.now());
      setInvites(projectPath ? (body.invites ?? []) : []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  }, [apiBase, projectPath]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && busy === null) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onClose]);

  // Used or expired links still carry existing grants. Keep revoke available.
  const visibleInvites = useMemo(() => invites.filter((invite) => !invite.revokedAt), [invites]);
  const invitationStatus = (invite: ProjectInvite) => {
    if (invite.expiresAt && Date.parse(invite.expiresAt) <= now) return zh ? '已过期' : 'Expired';
    if (invite.usedCount >= invite.maxUses) return zh ? '已满额' : 'Full';
    return invite.active ? '' : (zh ? '已失效' : 'Inactive');
  };
  const inviteUrl = created && visibleInvites.some((i) => i.id === created.id && !invitationStatus(i))
    ? created.url : null;
  useEffect(() => {
    const expiries = visibleInvites.map((invite) => Date.parse(invite.expiresAt ?? '')).filter((ms) => ms > now);
    if (!expiries.length) return;
    const delay = Math.max(0, Math.min(...expiries) - Date.now());
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(2_147_483_647, delay));
    return () => window.clearTimeout(timer);
  }, [now, visibleInvites]);

  const createInvite = async () => {
    if (!projectPath || busy || (assetOnly && effectiveSelectedAssetCount === 0)) return;
    setBusy('create');
    setError(null);
    setNotice(null);
    setCreated(null);
    try {
      const body = await readJson<{ invite: ProjectInvite; inviteUrl: string }>(
        await fetch(apiBase, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            projectPath,
            label: assetOnly ? `${projectName} · ${effectiveSelectedAssetCount} assets` : projectName,
            ...(assetOnly ? { assetRefs: selectedAssetRefs ?? [] } : {}),
            maxUses,
            expiresInHours: expiresInDays * 24,
          }),
        }),
      );
      setInvites((current) => [body.invite, ...current.filter((row) => row.id !== body.invite.id)]);
      // The outer TLS terminator may reach the gateway through an HTTP
      // tunnel. Keep browser-created links on the browser's actual secure
      // origin so recipients never depend on an HTTP -> HTTPS redirect.
      const canonicalUrl = canonicalMatOSInviteUrl(
        body.inviteUrl,
        window.location.origin,
      );
      setCreated({ id: body.invite.id, url: canonicalUrl });
      const copied = await copyText(canonicalUrl);
      if (copied) setNotice(copy.copied);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  const revoke = async (id: string) => {
    if (busy || !window.confirm(copy.restart)) return;
    setBusy(id);
    setError(null);
    try {
      const body = await readJson<{ invite: ProjectInvite }>(
        await fetch(`${apiBase}/${encodeURIComponent(id)}/revoke`, { method: 'POST' }),
      );
      setInvites((current) => current.map((row) => row.id === id ? body.invite : row));
      setCreated(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  return createPortal(
    <div className={styles.backdrop} role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget && busy === null) onClose();
    }}>
      <section className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="project-share-title">
        <header className={styles.header}>
          <span className={styles.headerIcon}><Icon name="share" size={18} /></span>
          <div>
            <h2 id="project-share-title">{copy.title}</h2>
            <p>{copy.hint}</p>
          </div>
          <button type="button" className={styles.iconButton} onClick={onClose} disabled={busy !== null} aria-label="Close">
            <Icon name="close" size={16} />
          </button>
        </header>

        <div className={styles.body}>
          {!projectPath ? <div className={styles.error}>{copy.unavailable}</div> : null}
          {error ? <div className={styles.error}>{error}</div> : null}
          <div className={!assetOnly || effectiveSelectedAssetCount > 0 ? styles.assetSummary : styles.assetWarning}>
            <Icon name={!assetOnly || effectiveSelectedAssetCount > 0 ? 'check' : 'alert-triangle'} size={14} />
            <span>{!assetOnly || effectiveSelectedAssetCount > 0 ? copy.selectedAssets : copy.noAssets}</span>
          </div>
          {assetOnly && selectedAssetRefs && selectedAssetRefs.length > 0 ? (
            <div className={styles.assetRefs} aria-label={zh ? '将共享的根资产' : 'Root assets to share'}>
              {selectedAssetRefs.slice(0, 8).map((ref) => <code key={ref}>{ref}</code>)}
              {selectedAssetRefs.length > 8 ? (
                <span>+{selectedAssetRefs.length - 8}</span>
              ) : null}
            </div>
          ) : null}
          <div className={styles.createRow}>
            <label>
              <span>{copy.uses}</span>
              <input type="number" min={1} max={100} value={maxUses} onChange={(event) => setMaxUses(Math.max(1, Math.min(100, Number(event.target.value) || 1)))} />
            </label>
            <label>
              <span>{copy.expiry}</span>
              <span className={styles.numberWithUnit}>
                <input type="number" min={1} max={30} value={expiresInDays} onChange={(event) => setExpiresInDays(Math.max(1, Math.min(30, Number(event.target.value) || 1)))} />
                {copy.days}
              </span>
            </label>
            <button type="button" className={styles.primaryButton} disabled={!projectPath || busy !== null || (assetOnly && effectiveSelectedAssetCount === 0)} onClick={() => void createInvite()}>
              {busy === 'create' ? <Icon name="spinner" size={14} /> : <Icon name="link" size={14} />}
              {copy.create}
            </button>
          </div>

          {inviteUrl ? (
            <div className={styles.inviteUrl}>
              <input value={inviteUrl} readOnly aria-label="Invite URL" />
              <button type="button" onClick={() => void copyText(inviteUrl).then((ok) => ok && setNotice(copy.copied))}>
                <Icon name="copy" size={14} /> {copy.copy}
              </button>
            </div>
          ) : null}
          {notice && inviteUrl ? <div className={styles.notice}><Icon name="check" size={14} /> {notice}</div> : null}
          <p className={styles.restartHint}><Icon name="info" size={13} /> {copy.restart}</p>

          <div className={styles.sectionHead}>
            <h3>{copy.active}</h3>
            <button type="button" className={styles.iconButton} onClick={() => void load()} disabled={busy !== null} aria-label="Refresh">
              <Icon name="refresh" size={14} />
            </button>
          </div>
          {busy === 'load' ? <div className={styles.empty}>{t('assets.loading')}</div> : null}
          {busy !== 'load' && visibleInvites.length === 0 ? <div className={styles.empty}>{copy.empty}</div> : null}
          <div className={styles.inviteList}>
            {visibleInvites.map((invite) => (
              <div key={invite.id} className={styles.inviteRow}>
                <span>
                  <strong>{invite.projectLabel || invite.label || projectName}</strong>
                  <small>
                    {[invitationStatus(invite), invite.usedCount + '/' + invite.maxUses + ' ' + copy.used].filter(Boolean).join(' · ')}
                    {invite.expiresAt ? ` · ${new Date(invite.expiresAt).toLocaleString()}` : ''}
                  </small>
                </span>
                <button type="button" onClick={() => void revoke(invite.id)} disabled={busy !== null}>
                  <Icon name="trash" size={13} /> {copy.revoke}
                </button>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>,
    document.body,
  );
}
