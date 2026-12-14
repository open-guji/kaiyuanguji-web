'use client';

import { useCallback, useMemo, useState, type ReactNode } from 'react';
import type { CardEditApi, CardEditRef } from 'book-index-ui';
import { MetaValueEditor } from '@/app/discuss/MetaValueEditor';
import { buildValue, isEmptyDraft, specOf, valueToDraft, type Draft } from '@/lib/metaForm';
import { formatValue } from '@/lib/metaForm';
import { fieldLabel, proposeMeta, type MetaAction } from '@/lib/meta';

const line = { borderColor: 'var(--color-tint-2)' } as const;
const btn = 'rounded border px-2 py-0.5 text-[13px]';
const LIST_FIELDS = new Set(['authors', 'measures', 'additional_titles']);

/**
 * 条目页提要卡的原位编辑：进入编辑模式后，卡里每个可改的值在原位置上点一下就变成输入控件，
 * 提交成「纠错主张」（读者记未确认，目录团队裁决，见 docs/目录纠错讨论.md）。
 */
export function useCardEditApi(record: string, title: string): CardEditApi {
    const [active, setActive] = useState(false);
    const [sent, setSent] = useState<Record<string, string>>({});
    const onSent = useCallback((field: string, text: string) => setSent((s) => ({ ...s, [field]: text })), []);

    const toolbar = (
        <button type="button" className={btn} style={{ ...line, background: active ? 'var(--color-ink)' : undefined, color: active ? 'var(--color-paper)' : undefined }}
            onClick={() => setActive((v) => !v)} data-testid="card-edit-toggle">
            {active ? '完成编辑' : '✎ 编辑'}
        </button>
    );
    const renderField = useCallback((ref: CardEditRef, display: ReactNode): ReactNode => {
        if (!active || !specOf(ref.field)) return display;
        return <InlineField key={ref.field} record={record} title={title} refr={ref} display={display} sent={sent[ref.field]} onSent={onSent} />;
    }, [active, record, title, sent, onSent]);
    return useMemo(() => ({ active, toolbar, renderField }), [active, toolbar, renderField]);
}

function InlineField({ record, title, refr, display, sent, onSent }: {
    record: string; title: string; refr: CardEditRef; display: ReactNode; sent?: string; onSent: (field: string, text: string) => void;
}) {
    const field = refr.field;
    const spec = specOf(field)!;
    const isList = LIST_FIELDS.has(field) || spec.shape === 'list';
    const [open, setOpen] = useState(false);
    // 标量／对象字段：一份表单；列表字段：现有各项各一行（原项记着，没改的不提交），再加新增行
    const initial: unknown[] = isList ? (Array.isArray(refr.value) ? (refr.value as unknown[]) : refr.value ? [refr.value] : []) : [];
    const [draft, setDraft] = useState<Draft>(() => valueToDraft(field, isList ? undefined : refr.value));
    const [rows, setRows] = useState<{ orig?: unknown; draft: Draft; removed?: boolean }[]>(() => initial.map((o) => ({ orig: o, draft: valueToDraft(field, o) })));
    const [basis, setBasis] = useState('');
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState('');

    const submit = async () => {
        setErr('');
        setBusy(true);
        const common = { record, field, title, basis: basis.trim() ? [{ type: 'other', ref: basis.trim(), note: '' }] : [], seenValue: refr.value };
        const jobs: { action: MetaAction; value: unknown }[] = [];
        if (!isList) {
            const b = buildValue(field, 'set', draft);
            if ('error' in b) { setErr(b.error); setBusy(false); return; }
            jobs.push({ action: 'set', value: b.value });
        } else {
            for (const r of rows) {
                const changed = JSON.stringify(r.draft) !== JSON.stringify(valueToDraft(field, r.orig));
                if (r.orig !== undefined && (r.removed || changed)) jobs.push({ action: 'remove', value: r.orig });
                if (!r.removed && (r.orig === undefined ? !isEmptyDraft(r.draft) : changed)) {
                    const b = buildValue(field, 'add', r.draft);
                    if ('error' in b) { setErr(b.error); setBusy(false); return; }
                    jobs.push({ action: 'add', value: b.value });
                }
            }
            if (!jobs.length) { setErr('没有改动'); setBusy(false); return; }
        }
        for (const j of jobs) {
            const r = await proposeMeta({ ...common, action: j.action, value: j.value });
            if (r.error) { setErr(r.error); setBusy(false); return; }
        }
        setBusy(false);
        setOpen(false);
        onSent(field, jobs.map((j) => `${j.action === 'remove' ? '删去' : j.action === 'add' ? '补充' : '改为'}${formatValue(field, j.value)}`).join('；'));
    };

    if (!open) {
        return (
            <span className="group relative inline-block cursor-pointer rounded px-0.5" style={{ outline: '1px dashed var(--color-tint-2)', outlineOffset: 2 }}
                role="button" tabIndex={0} title={`修改${fieldLabel(field)}`} data-testid={`inline-${field}`}
                onClickCapture={(e) => { e.preventDefault(); e.stopPropagation(); setOpen(true); }}
                onKeyDown={(e) => { if (e.key === 'Enter') setOpen(true); }}>
                {display}<span aria-hidden className="ml-1 text-[11px]" style={{ color: 'var(--color-ink-3)' }}>✎</span>
                {sent && <span className="ml-1 text-[11px]" style={{ color: 'var(--color-ink-3)' }}>（已提交：{sent}，待审核）</span>}
            </span>
        );
    }
    return (
        <span className="block rounded border p-2 text-[14px] font-normal" style={{ ...line, backgroundColor: 'var(--color-raise)', fontFamily: 'var(--font-ui, inherit)' }}
            onClick={(e) => e.stopPropagation()} data-testid={`inline-editor-${field}`}>
            <span className="mb-1 block text-[12px]" style={{ color: 'var(--color-ink-3)' }}>修改{fieldLabel(field)}</span>
            {!isList && <MetaValueEditor field={field} draft={draft} onChange={setDraft} />}
            {isList && (
                <span className="block">
                    {rows.map((r, i) => (
                        <span key={i} className="mb-2 block" style={r.removed ? { opacity: 0.4, textDecoration: 'line-through' } : undefined}>
                            <MetaValueEditor field={field} draft={r.draft} onChange={(d) => setRows((rs) => rs.map((x, j) => (j === i ? { ...x, draft: d } : x)))} />
                            <button type="button" className="mt-1 text-[12px] underline" onClick={() => setRows((rs) => (r.orig === undefined ? rs.filter((_, j) => j !== i) : rs.map((x, j) => (j === i ? { ...x, removed: !x.removed } : x))))}>
                                {r.orig === undefined ? '去掉这行' : r.removed ? '恢复' : '删去这项'}
                            </button>
                        </span>
                    ))}
                    <button type="button" className={btn} style={line} onClick={() => setRows((rs) => [...rs, { draft: {} }])}>＋ 增加一项</button>
                </span>
            )}
            <input value={basis} onChange={(e) => setBasis(e.target.value)} maxLength={300} placeholder="依据出处（书名卷页、馆藏号或链接，可选）" className="mt-2 w-full rounded border px-2 py-1" style={line} aria-label="依据" />
            {err && <span role="alert" className="mt-1 block text-[13px]" style={{ color: 'var(--color-red, #b00020)' }}>{err}</span>}
            <span className="mt-2 flex gap-2">
                <button type="button" className={btn} style={{ ...line, background: 'var(--color-ink)', color: 'var(--color-paper)' }} disabled={busy} onClick={submit}>{busy ? '提交中…' : '提交'}</button>
                <button type="button" className={btn} style={line} onClick={() => setOpen(false)}>取消</button>
            </span>
        </span>
    );
}
