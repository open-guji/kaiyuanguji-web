'use client';

import Link from '@/components/common/SiteLink';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useMember } from '@/lib/use-member';
import LoginForm from '../auth/LoginForm';
import { useSiteT } from '@/i18n/use-site-t';

/**
 * 顶栏右侧账号入口：未登录是「登录」按钮，点开在下方弹出邮箱登录框；
 * 登录后换成人形图标，点它进 /account（基本信息与登出）。
 * 顶栏默认不查 /api/auth/me（没有登录提示就当匿名）；点「登录」前先核实一次，12-22 前登录过的老成员在这里恢复。
 */
// 这些页面要用会员身份（校对、讨论、反馈、账号）：进来就核实一次，没有登录提示的老成员也能立刻显示登录态。
// 提交票本身不受影响——服务端按 session cookie 认人，不看 kyg_in。
const VERIFY_PATHS = /^\/(proofing|discuss|feedback|account)(\/|$)/;

export default function AccountMenu() {
  const t = useSiteT();
  const pathname = usePathname();
  const { state, recheck } = useMember({ verify: VERIFY_PATHS.test(pathname ?? '') });
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    if (refocus) btnRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) close(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(true); }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, close]);

  if (state.status === 'loading') return <span className="og-acct og-acct--ph" aria-hidden="true" />;

  if (state.status === 'member') {
    return (
      <Link href="/account" prefetch={false} className="og-acct-icon" aria-label={t('nav.account.my')} title={state.member.email}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="8" r="4" />
          <path d="M4.5 20c.8-3.6 3.9-5.5 7.5-5.5s6.7 1.9 7.5 5.5" />
        </svg>
      </Link>
    );
  }

  return (
    <span className="og-acct" ref={wrapRef}>
      <button
        ref={btnRef}
        type="button"
        className="og-acct-btn"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-haspopup="dialog"
        onClick={() => { if (!open) void recheck(); setOpen((o) => !o); }}
      >
        {t('nav.account.login')}
      </button>
      {open && (
        <div className="og-acct-panel" id={panelId} role="dialog" aria-label={t('nav.account.login')}>
          <LoginForm compact />
        </div>
      )}
    </span>
  );
}
