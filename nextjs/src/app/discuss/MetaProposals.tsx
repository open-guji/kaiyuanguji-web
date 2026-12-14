'use client';

import { useCallback, useEffect, useState } from 'react';
import {
    ACTION_LABEL, BASIS_LABEL, META_FIELDS, STATUS_LABEL, decideMeta, fieldLabel, listMeta, metaKeyOf, metaRecordType, proposeMeta, withdrawMeta,
    type MetaAction, type MetaBasis, type MetaItemView, type MetaProposal,
} from '@/lib/meta';
import { buildValue, formatValue, specOf, type Draft } from '@/lib/metaForm';
import { MetaValueEditor } from './MetaValueEditor';

const line = { borderColor: 'var(--color-tint-2)' } as const;
const btn = 'rounded border px-3 py-1 text-[13px]';

/** 元数据讨论页签里的「目录纠错」：读者提主张、看进展；目录团队（reviewer 以上）在这里裁决。 */
export function MetaProposals({ record, title }: { record: string; title: string }) {
    const [data, setData] = useState<{ items: MetaItemView[]; canDecide: boolean; canConfirm: boolean } | null | undefined>(undefined);
    const [adding, setAdding] = useState(false);
    const load = useCallback(() => { listMeta(record).then(setData); }, [record]);
    useEffect(() => { load(); }, [load]);
    const rt = metaRecordType(record);
    const canSuggest = !!rt && !rt.draft && (rt.type === 'work' || rt.type === 'book' || rt.type === 'collection');
    if (data === undefined) return null;
    if (data === null) return null; // 后端没就绪（Worker 还没建表）或暂时读不到：这一块先不显示，不影响下面的元数据反馈
    return (
        <section className="mb-4" data-testid="meta-proposals">
            <div className="mb-2 flex flex-wrap items-center gap-3">
                <h2 className="m-0 text-[16px]">书目信息纠错</h2>
                {canSuggest && <button type="button" className={btn} style={{ ...line, background: 'var(--color-ink)', color: 'var(--color-paper)' }} onClick={() => setAdding((v) => !v)} data-testid="meta-add">{adding ? '收起' : '提出纠错'}</button>}
                {!canSuggest && <span className="text-[12px]" style={{ color: 'var(--color-ink-3)' }}>这类条目暂不接收纠错，请用「提一条元数据反馈」。</span>}
            </div>
            {adding && rt && <SuggestForm record={record} title={title} type={rt.type} onDone={() => { setAdding(false); load(); }} />}
            {data.items.length === 0 && !adding && <p className="my-1 text-[13px]" style={{ color: 'var(--color-ink-3)' }}>这本书还没有纠错讨论。发现书名、责任者、年代、版本等写得不对，可以「提出纠错」，写明应改成什么、依据是什么。</p>}
            <ul className="m-0 flex list-none flex-col gap-3 p-0">
                {data.items.map((it) => <ItemCard key={it.id} it={it} canDecide={data.canDecide} onChanged={load} />)}
            </ul>
        </section>
    );
}

function SuggestForm({ record, title, type, onDone }: { record: string; title: string; type: string; onDone: () => void }) {
    const fields = META_FIELDS.filter((f) => (f.types as readonly string[]).includes(type));
    const [field, setField] = useState(fields[0]?.key ?? 'title');
    const f = META_FIELDS.find((x) => x.key === field) ?? fields[0];
    const [action, setAction] = useState<MetaAction>('set');
    const [draft, setDraft] = useState<Draft>({});
    const [basisType, setBasisType] = useState('catalog');
    const [basisRef, setBasisRef] = useState('');
    const [note, setNote] = useState('');
    const [contact, setContact] = useState('');
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState('');
    const record_ = field === '_record';
    const act: MetaAction = record_ ? 'report' : action;
    const submit = async () => {
        setErr('');
        const built = buildValue(field, act, draft);
        if ('error' in built) { setErr(built.error); return; }
        if (act === 'report' && !note.trim()) { setErr('请写一句说明：哪里不对'); return; }
        setBusy(true);
        const basis: MetaBasis[] = basisRef.trim() ? [{ type: basisType, ref: basisRef.trim(), note: '' }] : [];
        const r = await proposeMeta({ record, field, action: act, value: built.value, basis, note: note.trim(), title, contact: contact.trim() || undefined });
        setBusy(false);
        if (r.error) setErr(r.error); else onDone();
    };
    return (
        <div className="mb-3 rounded border p-3 text-[14px]" style={{ ...line, backgroundColor: 'var(--color-raise)' }} data-testid="meta-form">
            <div className="flex flex-wrap items-center gap-3">
                <label>哪里不对　
                    <select value={field} onChange={(e) => { setField(e.target.value); setDraft({}); if (e.target.value === '_record') setAction('report'); }} className="rounded border px-2 py-1" style={line} aria-label="字段">
                        {fields.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
                    </select>
                </label>
                {!record_ && (
                    <label>怎么改　
                        <select value={action} onChange={(e) => setAction(e.target.value as MetaAction)} className="rounded border px-2 py-1" style={line} aria-label="动作">
                            <option value="set">{ACTION_LABEL.set}</option>
                            {f?.list && <option value="add">{ACTION_LABEL.add}</option>}
                            {f?.list && <option value="remove">{ACTION_LABEL.remove}</option>}
                            <option value="report">{ACTION_LABEL.report}</option>
                        </select>
                    </label>
                )}
            </div>
            {act !== 'report' && specOf(field) && <div className="mt-2" data-testid="meta-value">{act === 'remove' && <div className="mb-1 text-[12px]" style={{ color: 'var(--color-ink-3)' }}>填写要删去的那一项，与现有内容一致</div>}<MetaValueEditor field={field} draft={draft} onChange={setDraft} /></div>}
            <div className="mt-2 flex flex-wrap items-center gap-2">
                <select value={basisType} onChange={(e) => setBasisType(e.target.value)} className="rounded border px-2 py-1" style={line} aria-label="依据类型">
                    {Object.entries(BASIS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
                <input value={basisRef} onChange={(e) => setBasisRef(e.target.value)} placeholder="依据出处（书名卷页、馆藏号或链接）" maxLength={300} className="min-w-[16rem] flex-1 rounded border px-2 py-1" style={line} aria-label="依据" />
            </div>
            <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={500} placeholder={act === 'report' ? '哪里不对（必填）' : '补充说明（可选）'} className="mt-2 w-full rounded border px-2 py-1" style={line} aria-label="说明" />
            <input value={contact} onChange={(e) => setContact(e.target.value)} placeholder="联系方式（可选，不公开）" maxLength={200} className="mt-2 w-full rounded border px-2 py-1" style={line} aria-label="联系方式" />
            {err && <p role="alert" className="my-1 text-[13px]" style={{ color: 'var(--color-red, #b00020)' }}>{err}</p>}
            <div className="mt-2"><button type="button" className={btn} style={{ ...line, background: 'var(--color-ink)', color: 'var(--color-paper)' }} disabled={busy} onClick={submit}>{busy ? '提交中…' : '提交'}</button></div>
        </div>
    );
}

function ItemCard({ it, canDecide, onChanged }: { it: MetaItemView; canDecide: boolean; onChanged: () => void }) {
    const open = it.status === 'open' || it.status === 'deferred';
    const [note, setNote] = useState('');
    const [editing, setEditing] = useState(false);
    const [mdraft, setMdraft] = useState<Draft>({});
    const modifiable = !!specOf(it.field);
    const [msg, setMsg] = useState('');
    const run = async (p: Promise<string | null>) => { const e = await p; if (e) setMsg(e); else { setMsg(''); onChanged(); } };
    return (
        <li className="rounded border p-3" style={{ ...line, backgroundColor: 'var(--color-raise)' }} data-testid="meta-item">
            <div className="text-[12px]" style={{ color: 'var(--color-ink-3)' }}>{fieldLabel(it.field)} · {STATUS_LABEL[it.status] ?? it.status} · {it.updatedAt.slice(0, 10)}</div>
            <ul className="m-0 mt-1 list-none p-0">
                {it.proposals.map((p) => <ProposalRow key={p.id} field={it.field} p={p} item={it} open={open} canDecide={canDecide} note={note} run={run} />)}
            </ul>
            {it.decisions.slice(-3).map((d) => (
                <p key={d.id} className="my-1 text-[13px]" style={{ color: 'var(--color-ink-2)' }}>
                    裁决：{({ adopt: '采纳', adopt_modified: '采纳（有修改）', reject: '不采纳', defer: '暂缓', route: '转交', reopen: '重开' } as Record<string, string>)[d.kind] ?? d.kind}
                    {d.kind.startsWith('adopt') && formatValue(it.field, d.value) ? <span data-no-convert>{`：${formatValue(it.field, d.value)}`}</span> : ''}
                    {d.note ? <span data-no-convert>{`——${d.note}`}</span> : ''}{d.kind.startsWith('adopt') ? (d.landed ? '（已写入目录）' : '（待写入目录）') : ''}
                </p>
            ))}
            {canDecide && open && (
                <div className="mt-2 flex flex-wrap items-center gap-2 text-[13px]" data-testid="meta-decide">
                    <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="给读者的一句话" maxLength={500} className="min-w-[12rem] flex-1 rounded border px-2 py-1" style={line} aria-label="裁决说明" />
                    {modifiable && <button type="button" className={btn} style={line} onClick={() => setEditing((v) => !v)} data-testid="meta-modify">{editing ? '不改写' : '改写后采纳'}</button>}
                    <button type="button" className={btn} style={line} onClick={() => run(decideMeta({ item: it.id, kind: 'reject', note }))}>不采纳</button>
                    <button type="button" className={btn} style={line} onClick={() => run(decideMeta({ item: it.id, kind: 'defer', note }))}>暂缓</button>
                    <button type="button" className={btn} style={line} onClick={() => run(decideMeta({ item: it.id, kind: 'route', to: 'resource', note }))}>转资源团队</button>
                </div>
            )}
            {canDecide && open && editing && modifiable && (
                <div className="mt-2 rounded border p-2" style={line} data-testid="meta-modify-form">
                    <MetaValueEditor field={it.field} draft={mdraft} onChange={setMdraft} />
                    <button type="button" className={`${btn} mt-2`} style={line} onClick={() => {
                        const act = it.proposals[0]?.action === 'remove' || it.proposals[0]?.action === 'add' ? it.proposals[0].action : 'set';
                        const built = buildValue(it.field, act, mdraft);
                        if ('error' in built) { setMsg(built.error); return; }
                        void run(decideMeta({ item: it.id, kind: 'adopt_modified', ref: it.proposals[0]?.id, value: built.value, note }));
                    }}>按此值采纳</button>
                </div>
            )}
            {msg && <p role="alert" className="my-1 text-[13px]" style={{ color: 'var(--color-red, #b00020)' }}>{msg}</p>}
        </li>
    );
}

function ProposalRow({ field, p, item, open, canDecide, note, run }: {
    field: string; p: MetaProposal; item: MetaItemView; open: boolean; canDecide: boolean; note: string; run: (p: Promise<string | null>) => Promise<void>;
}) {
    const mine = !!metaKeyOf(p.id) || !!p.mine;
    return (
        <li className="my-1 text-[14px]">
            <span style={{ color: 'var(--color-ink-3)' }}>{p.whoKind === 'member' ? `会员 ${p.who}` : '匿名'}：</span>
            {ACTION_LABEL[p.action]}{p.action !== 'report' ? `「${formatValue(field, p.value)}」` : ''}
            {p.note ? <span data-no-convert style={{ color: 'var(--color-ink-2)' }}>　{p.note}</span> : null}
            {p.basis.length > 0 && <span className="text-[12px]" style={{ color: 'var(--color-ink-3)' }}>　依据：{p.basis.map((b) => `${BASIS_LABEL[b.type] ?? b.type} ${b.ref || b.note}`).join('；')}</span>}
            {p.edited ? <span className="text-[12px]" style={{ color: 'var(--color-ink-3)' }}>（已修改）</span> : null}
            {p.adopted ? <span className="text-[12px]" style={{ color: 'var(--color-ink-3)' }}>（已采纳）</span> : null}
            {open && mine && !p.adopted && <button type="button" className="ml-2 text-[12px] underline" onClick={() => run(withdrawMeta(p.id))}>撤回</button>}
            {open && canDecide && p.action !== 'report' && !p.adopted && (
                <button type="button" className="ml-2 text-[12px] underline" onClick={() => run(decideMeta({ item: item.id, kind: 'adopt', ref: p.id, note }))} data-testid="meta-adopt">采纳</button>
            )}
        </li>
    );
}
