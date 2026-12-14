'use client';

import { useCallback, useMemo, useState, type ReactNode } from 'react';
import type { CardEditApi, CardEditRef } from 'book-index-ui';
import { MetaValueEditor } from '@/app/discuss/MetaValueEditor';
import { buildValue, isEmptyDraft, specOf, valueToDraft, type Draft } from '@/lib/metaForm';
import { fieldLabel, proposeMeta, type MetaAction } from '@/lib/meta';

const line = { borderColor: 'var(--color-tint-2)' } as const;
const btn = 'rounded border px-2.5 py-1 text-[13px]';
const LIST_FIELDS = new Set(['authors', 'measures', 'additional_titles', 'resources', 'provenance']);

interface Row { orig?: unknown; draft: Draft; removed?: boolean }
type Staged = { draft?: Draft; rows?: Row[] };

const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : v ? [v] : []);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

interface Job { field: string; action: MetaAction; value: unknown; seen: unknown }

/** 把已改动的字段变成要提交的主张：标量／对象字段整体 set；列表字段拆成「删去旧项＋补充新项」。 */
function collectJobs(edits: Record<string, Staged>, refs: Record<string, CardEditRef>): { jobs: Job[]; error?: string } {
    const jobs: Job[] = [];
    for (const [field, st] of Object.entries(edits)) {
        const ref = refs[field];
        if (!ref) continue;
        const seen = ref.value;
        if (LIST_FIELDS.has(field)) {
            for (const r of st.rows ?? []) {
                const changed = !same(r.draft, valueToDraft(field, r.orig));
                if (r.orig !== undefined && (r.removed || changed)) jobs.push({ field, action: 'remove', value: r.orig, seen });
                if (!r.removed && (r.orig === undefined ? !isEmptyDraft(r.draft) : changed)) {
                    const b = buildValue(field, 'add', r.draft);
                    if ('error' in b) return { jobs, error: `${fieldLabel(field)}：${b.error}` };
                    jobs.push({ field, action: 'add', value: b.value, seen });
                }
            }
        } else if (st.draft && !same(st.draft, valueToDraft(field, ref.value))) {
            const b = buildValue(field, 'set', st.draft);
            if ('error' in b) return { jobs, error: `${fieldLabel(field)}：${b.error}` };
            jobs.push({ field, action: 'set', value: b.value, seen });
        }
    }
    return { jobs };
}

/**
 * 条目页的原位编辑（整页编辑模式）：顶部「编辑」→ 卡里每个可改的值直接变成输入控件；
 * 顶部换成「依据输入框、取消、提交编辑」，一次提交所有改动（读者记未确认，目录团队裁决）。
 */
export function useCardEditApi(record: string, title: string): CardEditApi {
    const [active, setActive] = useState(false);
    const [edits, setEdits] = useState<Record<string, Staged>>({});
    const [refs, setRefs] = useState<Record<string, CardEditRef>>({});
    const [basis, setBasis] = useState('');
    const [busy, setBusy] = useState(false);
    const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

    const leave = useCallback(() => { setActive(false); setEdits({}); setBasis(''); }, []);
    const submit = async () => {
        setMsg(null);
        const { jobs, error } = collectJobs(edits, refs);
        if (error) { setMsg({ ok: false, text: error }); return; }
        if (!jobs.length) { setMsg({ ok: false, text: '没有改动' }); return; }
        setBusy(true);
        const bs = basis.trim() ? [{ type: 'other', ref: basis.trim(), note: '' }] : [];
        for (const j of jobs) {
            const r = await proposeMeta({ record, field: j.field, action: j.action, value: j.value, title, basis: bs, seenValue: j.seen });
            if (r.error) { setBusy(false); setMsg({ ok: false, text: `${fieldLabel(j.field)}：${r.error}` }); return; }
        }
        setBusy(false);
        leave();
        setMsg({ ok: true, text: `已提交 ${jobs.length} 条改动，待审核（${[...new Set(jobs.map((j) => fieldLabel(j.field)))].join('、')}）` });
    };

    const toolbar = !active ? (
        <span className="inline-flex items-center gap-2 text-[13px]">
            {msg && <span style={{ color: msg.ok ? 'var(--color-ink-2)' : 'var(--color-red, #b00020)' }} role={msg.ok ? 'status' : 'alert'}>{msg.text}</span>}
            <button type="button" className={btn} style={line} onClick={() => { setMsg(null); setActive(true); }} data-testid="card-edit-toggle">✎ 编辑</button>
        </span>
    ) : (
        <span className="inline-flex flex-wrap items-center justify-end gap-2 text-[13px]" data-testid="card-edit-bar">
            {msg && <span style={{ color: 'var(--color-red, #b00020)' }} role="alert">{msg.text}</span>}
            <input value={basis} onChange={(e) => setBasis(e.target.value)} maxLength={300} placeholder="依据（书名卷页、馆藏号或链接）" aria-label="依据"
                className="w-64 rounded border px-2 py-1" style={line} />
            <button type="button" className={btn} style={line} onClick={() => { setMsg(null); leave(); }}>取消</button>
            <button type="button" className={btn} style={{ ...line, background: 'var(--color-ink)', color: 'var(--color-paper)' }} disabled={busy} onClick={submit} data-testid="card-edit-submit">
                {busy ? '提交中…' : '提交编辑'}
            </button>
        </span>
    );

    const setStaged = useCallback((field: string, ref: CardEditRef, st: Staged) => {
        setEdits((e) => ({ ...e, [field]: st }));
        setRefs((r) => (r[field] === ref ? r : { ...r, [field]: ref }));
    }, []);

    const renderField = useCallback((ref: CardEditRef, display: ReactNode): ReactNode => {
        if (!active || !specOf(ref.field)) return display;
        return <FieldEdit key={ref.field} refr={ref} staged={edits[ref.field]} onChange={(st) => setStaged(ref.field, ref, st)} />;
    }, [active, edits, setStaged]);

    return useMemo(() => ({ active, toolbar, renderField }), [active, toolbar, renderField]);
}

const TrashIcon = () => (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v6M14 11v6" />
    </svg>
);
const iconBtn = 'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-[15px]';

function FieldEdit({ refr, staged, onChange }: { refr: CardEditRef; staged?: Staged; onChange: (s: Staged) => void }) {
    const field = refr.field;
    const isList = LIST_FIELDS.has(field);
    if (!isList) {
        const draft = staged?.draft ?? valueToDraft(field, refr.value);
        return <span className="block" data-testid={`edit-${field}`}><MetaValueEditor field={field} draft={draft} onChange={(d) => onChange({ draft: d })} compact /></span>;
    }
    const rows: Row[] = staged?.rows ?? asList(refr.value).map((o) => ({ orig: o, draft: valueToDraft(field, o) }));
    const setRows = (rs: Row[]) => onChange({ rows: rs });
    return (
        <span className="flex flex-col gap-1" data-testid={`edit-${field}`}>
            {rows.map((r, i) => (
                <span key={i} className="flex items-start gap-1" style={r.removed ? { opacity: 0.4, textDecoration: 'line-through' } : undefined}>
                    <MetaValueEditor field={field} draft={r.draft} compact onChange={(d) => setRows(rows.map((x, j) => (j === i ? { ...x, draft: d } : x)))} />
                    <button type="button" className={iconBtn} title={r.orig === undefined ? '去掉' : r.removed ? '恢复' : '删去'} aria-label={r.orig === undefined ? '去掉这行' : r.removed ? '恢复' : '删去这项'}
                        onClick={() => setRows(r.orig === undefined ? rows.filter((_, j) => j !== i) : rows.map((x, j) => (j === i ? { ...x, removed: !x.removed } : x)))}>
                        {r.removed ? '↺' : <TrashIcon />}
                    </button>
                </span>
            ))}
            <button type="button" className={`${iconBtn} self-start border`} style={line} title="增加一项" aria-label="增加一项" onClick={() => setRows([...rows, { draft: {} }])}>＋</button>
        </span>
    );
}


