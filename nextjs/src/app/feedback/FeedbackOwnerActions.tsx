'use client';

import { useState } from 'react';
import { getEditKey, ownerAction, type OwnerAction } from '@/lib/feedback-owner';
import { CONTENT_MAX } from '@/lib/feedback';
import { useSiteT } from '@/i18n/use-site-t';

/** 评论的字数上限，与后端 feedback-owner.js 的 COMMENT_MAX 一致 */
const COMMENT_MAX = 500;

type Mode = 'idle' | 'edit' | 'comment' | 'delete';

/**
 * 读者对自己那条反馈的操作：修改正文、追加评论、删除。
 * 修改与删除只在没处理完时给（后端同口径，已处理完回 409）；追加评论任何时候都行。
 * 成功后调 onChanged 让列表重新读（绕过缓存）。
 */
function FeedbackOwnerActions({ id, content, editable, onChanged }: {
    id: string;
    content: string;
    editable: boolean;
    onChanged: () => void;
}) {
    const t = useSiteT();
    const [mode, setMode] = useState<Mode>('idle');
    const [text, setText] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    const open = (m: Mode) => {
        setError('');
        setText(m === 'edit' ? content : '');
        setMode(m);
    };
    const run = async (op: OwnerAction) => {
        setBusy(true);
        setError('');
        try {
            await ownerAction(id, op, t('feedback.page.own.failed'));
            setMode('idle');
            onChanged();
        } catch (e) {
            setError(e instanceof Error ? e.message : t('feedback.page.own.failed'));
        } finally {
            setBusy(false);
        }
    };

    const max = mode === 'edit' ? CONTENT_MAX : COMMENT_MAX;
    const submit = () => run(mode === 'edit' ? { action: 'edit', content: text } : { action: 'comment', text });

    return (
        <div className="og-fb-own">
            {mode === 'idle' && (
                <div className="og-fb-own-bar">
                    {editable && <button type="button" onClick={() => open('edit')}>{t('feedback.page.own.edit')}</button>}
                    <button type="button" onClick={() => open('comment')}>{t('feedback.page.own.comment')}</button>
                    {editable && <button type="button" onClick={() => open('delete')}>{t('feedback.page.own.delete')}</button>}
                    {!editable && <span className="og-fb-own-hint">{t('feedback.page.own.closedHint')}</span>}
                </div>
            )}
            {(mode === 'edit' || mode === 'comment') && (
                <div className="og-fb-own-form">
                    <textarea
                        className="og-fb-field"
                        rows={mode === 'edit' ? 4 : 3}
                        value={text}
                        maxLength={max}
                        autoFocus
                        aria-label={t(mode === 'edit' ? 'feedback.page.own.editPlaceholder' : 'feedback.page.own.commentPlaceholder')}
                        placeholder={t(mode === 'edit' ? 'feedback.page.own.editPlaceholder' : 'feedback.page.own.commentPlaceholder')}
                        onChange={(e) => setText(e.target.value)}
                    />
                    <div className="og-fb-own-bar">
                        <button type="button" disabled={busy || !text.trim()} onClick={submit}>
                            {t(mode === 'edit' ? 'feedback.page.own.save' : 'feedback.page.own.commentSubmit')}
                        </button>
                        <button type="button" disabled={busy} onClick={() => setMode('idle')}>{t('feedback.page.own.cancel')}</button>
                    </div>
                </div>
            )}
            {mode === 'delete' && (
                <div className="og-fb-own-bar" role="alertdialog" aria-label={t('feedback.page.own.confirmDelete')}>
                    <span>{t('feedback.page.own.confirmDelete')}</span>
                    <button type="button" disabled={busy} onClick={() => run({ action: 'delete' })}>{t('feedback.page.own.confirmYes')}</button>
                    <button type="button" disabled={busy} onClick={() => setMode('idle')}>{t('feedback.page.own.cancel')}</button>
                </div>
            )}
            {error && <p className="og-fb-error" role="alert">{error}</p>}
        </div>
    );
}

/** 公开读新增字段：读者追加的评论、最近一次修改时间（后端 feedback-owner.js） */
export interface OwnerFields {
    comments?: { id: string; at: string; text: string }[];
    editedAt?: string;
    /** 会員昵稱；沒有昵稱是會員號前 4 位；匿名沒有 */
    author?: string;
}

const dateOf = (iso: string) => (Number.isNaN(new Date(iso).getTime()) ? '' : new Date(iso).toISOString().slice(0, 10));

/**
 * 一条反馈下面的「读者追加的评论」，以及（本机记着这条的 editKey 时）修改／追加评论／删除。
 * /feedback 列表与讨论区的元数据讨论共用。
 */
export default function FeedbackExtras({ item, onChanged, hideComments = false }: {
    item: OwnerFields & { id: string; content: string; status: string };
    onChanged: () => void;
    /** 讨论区的帖子卡片里评论已在回复串里显示，不再重复列 */
    hideComments?: boolean;
}) {
    const t = useSiteT();
    return (
        <>
            {!hideComments && (item.comments ?? []).map((c) => (
                <p key={c.id} className="og-fb-comment">
                    <span className="og-fb-comment-tag">{t('feedback.page.commentTag')}{dateOf(c.at) && ` · ${dateOf(c.at)}`}</span>
                    {c.text}
                </p>
            ))}
            {getEditKey(item.id) && (
                <FeedbackOwnerActions
                    id={item.id}
                    content={item.content}
                    editable={item.status === 'pending' || item.status === 'in_progress'}
                    onChanged={onChanged}
                />
            )}
        </>
    );
}
