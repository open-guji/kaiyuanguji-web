'use client';

import { useId } from 'react';
import { specOf, type Draft, type Input } from '@/lib/metaForm';

const line = { borderColor: 'var(--color-tint-2)' } as const;

/** 目錄糾錯：按字段渲染的結構化編輯表單（責任者、年代、資源等各有各的輸入項）。值的轉換見 lib/metaForm.ts 的 buildValue。 */
export function MetaValueEditor({ field, draft, onChange, compact }: { field: string; draft: Draft; onChange: (d: Draft) => void; compact?: boolean }) {
    const spec = specOf(field);
    const uid = useId();
    if (!spec) return null;
    const set = (k: string, v: string | string[] | boolean) => onChange({ ...draft, [k]: v });
    const single = spec.shape !== 'struct' && spec.inputs.length === 1;
    return (
        <span className={compact ? 'flex flex-1 flex-wrap gap-1' : 'flex flex-wrap gap-x-4 gap-y-2'} data-testid={`meta-editor-${field}`}>
            {!compact && spec.itemHint && <span className="block w-full text-[12px]" style={{ color: 'var(--color-ink-3)' }}>{spec.itemHint}</span>}
            {spec.inputs.map((inp) => <Field key={inp.key} id={`${uid}-${inp.key}`} inp={inp} draft={draft} set={set} full={single || inp.kind === 'textarea'} compact={compact} />)}
        </span>
    );
}

function Field({ id, inp, draft, set, full, compact }: { compact?: boolean; id: string; inp: Input; draft: Draft; set: (k: string, v: string | string[] | boolean) => void; full: boolean }) {
    const val = draft[inp.key];
    const label = compact ? null : <span className="mb-0.5 block text-[12px]" style={{ color: 'var(--color-ink-3)' }}>{inp.label}{inp.required ? ' *' : ''}</span>;
    const wrap = full ? 'w-full' : compact ? 'min-w-[5.5rem] flex-1' : 'min-w-[9rem] flex-1';
    const pad = compact ? 'px-1.5 py-0.5' : 'px-2 py-1';
    if (inp.kind === 'select') {
        return (
            <label className={wrap}>{label}
                <select value={typeof val === 'string' ? val : ''} onChange={(e) => set(inp.key, e.target.value)} className={`w-full rounded border ${pad}`} style={line} aria-label={inp.label}>
                    <option value="">{compact ? inp.label : '請選擇'}</option>
                    {inp.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
            </label>
        );
    }
    if (inp.kind === 'multi') {
        const cur = Array.isArray(val) ? val : [];
        return (
            <span className={`${wrap} m-0 block border-0 p-0`}>
                {label && <span className="block p-0">{label}</span>}
                <span className="flex flex-wrap gap-x-3 gap-y-1">
                    {inp.options?.map((o) => (
                        <label key={o.value} className="inline-flex items-center gap-1 text-[13px]">
                            <input type="checkbox" checked={cur.includes(o.value)} onChange={(e) => set(inp.key, e.target.checked ? [...cur, o.value] : cur.filter((x) => x !== o.value))} />{o.label}
                        </label>
                    ))}
                </span>
            </span>
        );
    }
    if (inp.kind === 'bool') {
        return (
            <label className="inline-flex items-center gap-1 self-end text-[13px]">
                <input type="checkbox" checked={!!val} onChange={(e) => set(inp.key, e.target.checked)} />{inp.label}
            </label>
        );
    }
    if (inp.kind === 'textarea') {
        return (
            <label className={wrap}>{label}
                <textarea value={typeof val === 'string' ? val : ''} onChange={(e) => set(inp.key, e.target.value)} rows={4} maxLength={inp.max} placeholder={compact ? inp.label : inp.hint} title={inp.hint} className={`w-full rounded border ${pad}`} style={line} aria-label={inp.label} />
            </label>
        );
    }
    const listId = inp.suggest ? `${id}-dl` : undefined;
    return (
        <label className={wrap}>{label}
            <input
                value={typeof val === 'string' ? val : ''} onChange={(e) => set(inp.key, e.target.value)} maxLength={inp.max ?? 100}
                inputMode={inp.kind === 'int' ? 'numeric' : undefined} placeholder={compact ? inp.label : inp.hint} title={inp.hint} list={listId} className={`w-full rounded border ${pad}`} style={line} aria-label={inp.label}
            />
            {listId && <datalist id={listId}>{inp.suggest!.map((x) => <option key={x} value={x} />)}</datalist>}
        </label>
    );
}
