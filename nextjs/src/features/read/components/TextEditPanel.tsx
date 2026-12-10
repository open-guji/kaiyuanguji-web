'use client';

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { submitTextEdit, type CharFixCtx } from '@/features/read/lib/charfix';
import { diffChapter, EDIT_ITEMS_MAX, EDIT_TEXT_MAX, lineOf, paraText, tooLong, type EditItem, type EditPara } from '@/features/read/lib/text-edit';
import { fixesPageHref } from '@/lib/fixes';
import type { SiteT } from '@/i18n/translate';

interface Props {
    t: SiteT;
    ctx: CharFixCtx;
    paras: readonly EditPara[];
    /** 打开时滚到第几段（读者正在看的那段） */
    startPara: number;
    onClose: () => void;
    /** 测试注入；默认全局 fetch */
    fetchImpl?: typeof fetch;
}

/** 输入框随内容长高（不支持 field-sizing 的浏览器） */
function fit(el: HTMLTextAreaElement) {
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
}

function where(t: SiteT, a: string) {
    const [page, col] = a.replace(/[ab]$/, '').split(':');
    return t('charfix.edit.where', { page, col });
}

/**
 * 横排编辑稿（兜底）：阅读器不支持原地编辑（book-index-ui 旧版）时用。
 * 整册正文按段摊成可直接改的文字（字＋标点，〔〕是小注），读者随手改；
 * 「检查改动」时与原文比出差异（lib/text-edit），交给 TextEditReview 列出、确认、提交。
 * 现行入口是阅读版面里原地改（report-plugin 的 InlineEditBar），比对、提交同一套。
 */
export default function TextEditPanel({ t, ctx, paras, startPara, onClose, fetchImpl }: Props) {
    const edited = useRef(new Map<number, string>());
    const [dirty, setDirty] = useState(0);
    const [items, setItems] = useState<EditItem[] | null>(null);
    const [confirmDiscard, setConfirmDiscard] = useState(false);
    const bodyRef = useRef<HTMLDivElement>(null);
    const titleId = useId();
    const originals = useMemo(() => paras.map(paraText), [paras]);
    const uOf = useCallback((a: string) => ctx.u?.get(a), [ctx.u]);

    // 进来时：各段量好高度，滚到读者正在看的那段
    useLayoutEffect(() => {
        const box = bodyRef.current;
        if (!box) return;
        box.querySelectorAll('textarea').forEach(fit);
        const el = box.querySelector<HTMLElement>(`[data-para="${startPara}"]`);
        if (el) box.scrollTop = el.offsetTop - box.offsetTop;
    }, [startPara]);

    // 编辑中锁住底下页面的滚动
    useEffect(() => {
        const prev = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => { document.body.style.overflow = prev; };
    }, []);

    const onInput = (i: number, el: HTMLTextAreaElement) => {
        fit(el);
        if (el.value === originals[i]) edited.current.delete(i);
        else edited.current.set(i, el.value);
        setDirty(edited.current.size);
        setConfirmDiscard(false);
    };

    const cancel = () => {
        if (dirty && !confirmDiscard) { setConfirmDiscard(true); return; }
        onClose();
    };

    return (
        <div className="og-te" role="dialog" aria-modal="true" aria-labelledby={titleId} data-testid="text-edit">
            <div className="og-te-head">
                <h2 id={titleId}>{t('charfix.edit.title')}</h2>
                <div className="og-te-actions">
                    <button type="button" className="og-te-btn" onClick={cancel}>{confirmDiscard ? t('charfix.edit.discard') : t('charfix.edit.cancel')}</button>
                    <button type="button" className="og-fb-submit" onClick={() => setItems(diffChapter(paras, edited.current, uOf))} disabled={!dirty}>{t('charfix.edit.review')}</button>
                </div>
            </div>

            {/* 编辑稿一直挂着（检查改动时盖在上面），回去接着改时不丢 */}
            <div className="og-te-body" ref={bodyRef}>
                <p className="og-te-hint">{t('charfix.edit.hint')}</p>
                {paras.map((p, i) => (
                    <div key={i} className={p.heading ? 'og-te-para og-te-h' : 'og-te-para'} data-para={i}>
                        <span className="og-te-where" aria-hidden>{p.heading ? t('charfix.edit.heading') : where(t, p.cells[0].anchor)}</span>
                        <textarea
                            className="og-te-text"
                            defaultValue={originals[i]}
                            onInput={(e) => onInput(i, e.currentTarget)}
                            aria-label={where(t, p.cells[0].anchor)}
                            spellCheck={false}
                            autoCapitalize="off"
                            autoCorrect="off"
                        />
                    </div>
                ))}
            </div>
            {items && <TextEditReview t={t} ctx={ctx} items={items} fetchImpl={fetchImpl} onBack={() => setItems(null)} onDone={onClose} />}
        </div>
    );
}

interface ReviewProps {
    t: SiteT;
    ctx: CharFixCtx;
    /** 比出的改动（lib/text-edit diffChapter） */
    items: readonly EditItem[];
    /** 回去接着改 */
    onBack: () => void;
    /** 交完、关掉 */
    onDone: () => void;
    /** 提交成功当下就调（不等读者点「关闭」）：原地编辑据此立刻结束编辑，免得离开页面时浏览器还问「确认离开」 */
    onSubmitted?: () => void;
    fetchImpl?: typeof fetch;
}

/**
 * 「检查改动」：列出每一处（类别、位置、原→改），读者可写一句说明，确认后一次交给 /api/charfix（kind=edit）。
 * 不直接改正文：交上去的是意见，整理组逐条核了才进整理本。
 */
export function TextEditReview({ t, ctx, items, onBack, onDone, onSubmitted, fetchImpl }: ReviewProps) {
    const [phase, setPhase] = useState<'review' | 'submitting' | 'done'>('review');
    const [note, setNote] = useState('');
    const [error, setError] = useState<string | null>(null);
    const titleId = useId();

    const bad = items.filter(tooLong);
    const textN = items.filter((x) => lineOf(x) === 'text').length;
    const canSubmit = items.length > 0 && items.length <= EDIT_ITEMS_MAX && bad.length === 0;
    const submit = async () => {
        if (!canSubmit) return;
        setPhase('submitting');
        setError(null);
        const err = await submitTextEdit(ctx, [...items], note.trim(), fetchImpl, t);
        if (err) { setError(err); setPhase('review'); return; }
        setPhase('done');
        onSubmitted?.();
    };

    return (
        <div className="og-te og-te-over" role="dialog" aria-modal="true" aria-labelledby={titleId} data-testid="text-edit-review">
            <div className="og-te-head">
                <h2 id={titleId}>{t('charfix.edit.reviewTitle')}</h2>
                <div className="og-te-actions">
                    {phase !== 'done' ? <>
                        <button type="button" className="og-te-btn" onClick={onBack} disabled={phase === 'submitting'}>{t('charfix.edit.back')}</button>
                        <button type="button" className="og-fb-submit" onClick={submit} disabled={!canSubmit || phase === 'submitting'}>
                            {phase === 'submitting' ? t('charfix.dialog.submitting') : t('charfix.edit.submit', { n: items.length })}
                        </button>
                    </> : <button type="button" className="og-fb-submit" onClick={onDone}>{t('charfix.dialog.close')}</button>}
                </div>
            </div>

            {phase !== 'done' ? (
                <div className="og-te-body og-te-review">
                    {items.length === 0 ? <p>{t('charfix.edit.none')}</p> : (
                        <>
                            <p className="og-te-hint">{t('charfix.edit.count', { n: items.length, t: textN, p: items.length - textN })}</p>
                            <ol className="og-te-list">
                                {items.map((it, k) => {
                                    const kind = it.kind === 'char' ? 'char' : it.sub;
                                    const at = it.kind === 'char' ? it.cell_id : it.start;
                                    const oldT = it.kind === 'char' ? it.old_char : it.old_text;
                                    const newT = it.kind === 'char' ? it.new_char : it.new_text;
                                    return (
                                        <li key={k} className={tooLong(it) ? 'og-te-item og-te-bad' : 'og-te-item'}>
                                            <span className={lineOf(it) === 'punct' ? 'og-te-tag og-te-tag-p' : 'og-te-tag'}>{t(`charfix.edit.kinds.${kind}`)}</span>
                                            <span className="og-te-where">{where(t, at)}</span>
                                            <span className="og-te-diff"><del>{oldT || '　'}</del>{' → '}<ins>{newT || '　'}</ins></span>
                                            {tooLong(it) && <span className="og-fb-error">{t('charfix.edit.tooLong', { max: EDIT_TEXT_MAX })}</span>}
                                        </li>
                                    );
                                })}
                            </ol>
                            {items.length > EDIT_ITEMS_MAX && <p className="og-fb-error" role="alert">{t('charfix.edit.tooMany', { max: EDIT_ITEMS_MAX })}</p>}
                            <label className="og-fb-sr" htmlFor={`${titleId}-note`}>{t('charfix.edit.noteLabel')}</label>
                            <textarea
                                id={`${titleId}-note`}
                                className="og-fb-field og-fb-text"
                                value={note}
                                onChange={(e) => setNote(e.target.value)}
                                placeholder={t('charfix.edit.notePlaceholder')}
                                maxLength={500}
                                rows={3}
                            />
                            <p className="og-fb-note">{t('charfix.dialog.note')}</p>
                        </>
                    )}
                    {error && <p className="og-fb-error" role="alert">{error}</p>}
                </div>
            ) : (
                <div className="og-te-body og-fb-done" role="status">
                    <p>{t('charfix.edit.done', { n: items.length })}</p>
                    <p><a href={fixesPageHref(ctx.book, ctx.volume)}>{t('charfix.list.seeAll')}</a></p>
                </div>
            )}
        </div>
    );
}
