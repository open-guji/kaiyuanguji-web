'use client';

import { useEffect, useState } from 'react';
import Link from '@/components/common/SiteLink';
import { useRouter } from 'next/navigation';
import { useMember } from '@/lib/use-member';
import LoginForm from '@/components/auth/LoginForm';
import { useSiteT } from '@/i18n/use-site-t';
import { useConvert } from 'book-index-ui';
import { fetchMe, setHidden, type MyContrib } from '@/lib/contrib';


/** 会员号：等宽显示，一点就全选；旁边「复制」按钮，复制失败时退回选中文字让用户自己按复制。 */
function MemberCode({ code }: { code: string }) {
  const t = useSiteT();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      const node = document.getElementById('og-member-code');
      if (node) { const r = document.createRange(); r.selectNodeContents(node); const sel = window.getSelection(); sel?.removeAllRanges(); sel?.addRange(r); }
    }
  };
  return (
    <span className="og-account-code-row">
      <code id="og-member-code" className="og-account-code">{code}</code>
      <button type="button" className="og-account-copy" onClick={copy} aria-label={t('nav.account.copy')}>
        {copied ? t('nav.account.copied') : t('nav.account.copy')}
      </button>
      <span className="og-account-code-hint">{t('nav.account.codeHint')}</span>
    </span>
  );
}

function NicknameForm({ current, save }: { current: string; save: (n: string) => Promise<{ ok: true } | { ok: false; error: string }> }) {
  const t = useSiteT();
  const [nick, setNick] = useState(current);
  const [st, setSt] = useState<'idle' | 'saving' | 'saved' | 'fail'>('idle');
  const [err, setErr] = useState('');
  return (
    <form
      className="og-account-nick"
      onSubmit={async (e) => {
        e.preventDefault();
        setSt('saving');
        const r = await save(nick);
        if (r.ok) { setSt('saved'); setErr(''); } else { setSt('fail'); setErr(r.error); }
      }}
    >
      <input
        type="text"
        maxLength={20}
        value={nick}
        onChange={(e) => { setNick(e.target.value); setSt('idle'); }}
        placeholder={t('nav.account.nicknameHint')}
        aria-label={t('nav.account.nickname')}
        className="og-login-input"
      />
      <button type="submit" disabled={st === 'saving' || nick.trim() === current} className="og-login-btn">
        {st === 'saving' ? t('nav.account.saving') : t('nav.account.save')}
      </button>
      {st === 'saved' && <p className="og-login-note" role="status">{t('nav.account.saved')}</p>}
      {st === 'fail' && <p className="og-login-err" role="alert">{err}</p>}
    </form>
  );
}

/** 我的貢獻：賬號頁打開時自動取一次（5 分鐘內有緩存）；這是除「看我的名次」按鈕外唯一調「我的貢獻」邊緣接口的地方 */
function MyContribCard() {
  const t = useSiteT();
  const { convert } = useConvert(); // 事件類型名（判字、文字…）是 Worker 給的數據，繁簡偏好另轉
  const [me, setMe] = useState<MyContrib | null | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let live = true;
    void fetchMe().then((r) => { if (live) setMe(r.ok ? r.me : null); });
    return () => { live = false; };
  }, []);
  if (me === undefined) return <p className="og-login-note">{t('nav.account.contribLoading')}</p>;
  if (me === null) return null;
  const label = (id: string) => convert(me.kinds.find((k) => k.id === id)?.label ?? id);
  const toggle = async (show: boolean) => {
    setSaving(true);
    if (await setHidden(!show)) { const r = await fetchMe('', { force: true }); if (r.ok) setMe(r.me); }
    setSaving(false);
  };
  const rank = (n: number | null) => (n ? `，${t('nav.account.contribRank', { rank: n })}` : '');
  return (
    <section className="og-account-contrib" data-testid="account-contrib" style={{ margin: '16px 0 20px' }}>
      <h2 style={{ fontSize: 16, margin: '0 0 6px' }}>{t('nav.account.contribTitle')}</h2>
      <p style={{ margin: '0 0 4px' }}>
        {t('nav.account.contribTotal', { points: me.all.points })}{me.hidden ? `（${t('nav.account.contribHiddenNote')}）` : rank(me.all.rank)}；
        {t('nav.account.contribMonth', { points: me.month.points })}{me.hidden ? '' : rank(me.month.rank)}
      </p>
      {Object.keys(me.all.byKind).length > 0 && (
        <p style={{ margin: '0 0 4px', fontSize: 13 }}>{Object.entries(me.all.byKind).map(([k, n]) => t('nav.account.contribCount', { label: label(k), n })).join('　')}</p>
      )}
      <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center', fontSize: 14 }}>
        <input type="checkbox" checked={!me.hidden} disabled={saving} onChange={(e) => void toggle(e.target.checked)} />
        {t('nav.account.contribShow')}
      </label>
      {me.recent.length > 0 && (
        <details style={{ marginTop: 8, fontSize: 13 }}>
          <summary>{t('nav.account.contribRecent')}</summary>
          <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
            {me.recent.slice(0, 10).map((r, i) => <li key={i}>{new Date(r.ts * (r.ts < 1e12 ? 1000 : 1)).toISOString().slice(0, 16).replace('T', ' ')}　{label(r.kind)}　{r.points > 0 ? `+${r.points}` : r.points}</li>)}
          </ul>
        </details>
      )}
    </section>
  );
}

export default function AccountClient() {
  const t = useSiteT();
  const router = useRouter();
  const { state, logout, setNickname } = useMember({ verify: true });

  if (state.status === 'loading') return <div className="og-account"><p className="og-login-note">{t('nav.account.loading')}</p></div>;

  if (state.status === 'anon') {
    return (
      <div className="og-account">
        <h1>{t('nav.account.login')}</h1>
        <LoginForm next="/account" />
      </div>
    );
  }

  const m = state.member;
  const roleLabel = m.role === 'admin' ? t('nav.account.roles.admin') : m.role === 'editor' ? t('nav.account.roles.editor') : m.role === 'reviewer' ? t('nav.account.roles.reviewer') : t('nav.account.roles.reader');
  const joined = m.joinedAt ? new Date(m.joinedAt * (m.joinedAt < 1e12 ? 1000 : 1)).toLocaleDateString('zh-CN') : '—';
  return (
    <div className="og-account">
      <h1>{t('nav.account.my')}</h1>
      <dl className="og-account-list">
        {m.code && (<><dt>{t('nav.account.code')}</dt><dd><MemberCode code={m.code} /></dd></>)}
        <dt>{t('nav.account.email')}</dt>
        <dd>{m.email}</dd>
        <dt>{t('nav.account.nickname')}</dt>
        <dd>
          <NicknameForm current={m.nickname ?? ''} save={setNickname} />
        </dd>
        <dt>{t('nav.account.role')}</dt>
        <dd>{roleLabel}</dd>
        <dt>{t('nav.account.joined')}</dt>
        <dd>{joined}</dd>
      </dl>
      <MyContribCard />
      <div className="og-account-actions">
        {m.role === 'admin' && <a href="https://open-guji.com/admin" className="og-account-link">{t('nav.account.admin')}</a>}
        <button type="button" className="og-login-btn" onClick={async () => { await logout(); router.push('/'); }}>
          {t('nav.account.logout')}
        </button>
      </div>
    </div>
  );
}
