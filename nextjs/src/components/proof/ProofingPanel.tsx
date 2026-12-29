'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SubmitQueue } from '@/lib/submit-queue';
import { parseStackInput, parseStackKey, stackGroups, stackPosName } from '@/lib/stack-cell';
import Link from '@/components/common/SiteLink';
import { useRouter } from 'next/navigation';
import { createTextApi } from 'book-index-ui';
import ProofToc from '@/components/proof/ProofToc';
import { readerPath } from '@/lib/reader-route';
import { getTransport } from '@/lib/transport';
import { useSource } from '@/components/common/SourceContext';
import { getJson } from '@/lib/text-file';
import { loadFacsimile } from '@/lib/facsimile';
import { displayImageUrl } from '@/lib/commons-warp';
import CellCrop, { readingTierOf } from '@/components/proof/CellCrop';
import { SegControls, type SegVote } from '@/components/proof/segedit';
import type { Neighbor as SegNeighbor } from '@/components/proof/segedit/SegEditorDialog';
import { canShow, cpLabel, puaShown, shownZi } from '@/lib/zi-display';
import {
    isPlaceholder, isSegDefect, reasonGroupKey, reasonGroupLabel, actionGroupKey, actionGroupLabel, loadPendingDoc, contextAround, getAid, loadProofing, pageColOf, positionIndex, preselect, readDone, resolvePage, alignFacsToCord,
    refOpLabel, resolveCrop, pageNeighbors, cutConflict, type PendingSent, type SentMark, shownCandidates, candSourceWord, hardPairChoices, candsShownOf, ctxWorthShowing, isDianHint, isStaleDone, readDoneAt, writeDoneAt, submitReview, itemFields, whyLabels, writeDone,
    type Box, type CellContext, type CordIndex, type DoneMap, type PendingCell, type ReadSlot, type ReviewChoice, type ShownCand,
    loadProofIndexLive, canonicalProofVol, volTitle, proofState, versionKeys, chapterTitles, buildToc, chapterStems, isAllVol, mergedKey, rawA, type ProofingLoad, type TocEntry,
    ALT_SHOW, releasedGroup, type AltCand, pickFields, type Pick,
    QUICK_GROUPS, GROUP_CHARS, quickPick, readDefer, writeDefer, type AiAnalysis,
    sameCharGroups, pairGroups, viewGroups, cellNoteHint, groupPick, submitReviewBatch, REVIEW_BATCH_MAX, type ReviewDraft, type SameCharGroup, type PairGroup,
  type FrameGeom, type CellFmt, type CellCrop as CellCropInfo,
} from '@/lib/proofing';

/** 书影一页：阅读档、原图档地址与像素宽高 */
interface FacsPage { url: string; hires: string; width: number; height: number }

const PAGE_SIZE = 20;
const EMPTY_SET: Set<string> = new Set();

/** 一排带标签的字按钮（同组字、AI 文意候选外的字）：只提示，不预选；点了走相似字同一条提交路径 */
function CharRow({ testId, label, chars, busy, picked, onPick }: { testId: string; label: string; chars: string[]; busy: boolean; picked?: string; onPick: (c: string, pick: Pick) => void }) {
    return (
        <div data-testid={testId} style={{ marginTop: 8 }}>
            <div style={{ fontSize: 12, color: '#555', marginBottom: 4 }}>{label}</div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {chars.map((c, i) => (
                    <button key={c} type="button" disabled={busy} aria-pressed={picked === c} aria-label={`选「${c}」`} onClick={() => onPick(c, { src: 'alt', rank: i + 1 })} className={BTN_CLASS}
                        style={{ ...btnStyle('small', picked === c, busy), fontSize: 18 }}>{shownZi(c)}</button>
                ))}
            </div>
        </div>
    );
}

/** 一册装进来的数据（合审时各册各一份） */
interface VolInfo {
    cells: PendingCell[];
    released: { u: number; book?: string; ai: AiAnalysis }[];
    cord: CordIndex | null;
    order: ReadSlot[];
    pos: Map<string, number>;
    pendingFile: string;
    chapterTitle?: string;
    versionKey: string;
    /** 该册待审格的原格号（上下文里标「也在待审」用） */
    rawSet: Set<string>;
    /** 暂时收起的张数（字格编号对不上，见 holdConflicts） */
    held: number;
}
const BOOK_RE = /^[A-Za-z0-9_-]{1,64}$/;

// 右上角单选组（用户 2026-10-25）：正常字符／非字／错误、特殊字符（五小项），只能选一个，缺省正常字符。
// 选「正常字符」：点字直接交；选别的：点字只记下，右下角「确认」时和备注、图形说明一起交。
// 「jiazhu」下游写的是「小注被当成正文切了」的切分缺陷（web_opinions.py），所以「小注或其他格式」映射到它（GUJI-683，调研 A C1）；
// 「破损、阙字」是新档 damaged，下游落阙字方框 □（带字时那个字记作「最像的字」）；「其他」仍走 unsure，进异常清单。
interface KindOpt { choice: ReviewChoice; label: string; title: string; key: string; sub?: boolean; legacy?: string[] }
const KIND_OPTS: KindOpt[] = [
    { choice: 'char', label: '正常字符', title: '图上是一个清楚的字：点下面的字直接提交（快捷键 r）', key: 'r' },
    // 「非字」发的是 ai_confirm_none，不是已停用的 none（2026-12-12 起下游收到 none 就丢，条目永远结算不了）：
    // 下游落成人的 nochar_ack（level=human）——条目结案，不写 □、不删格；和下面「字框切分错误」（图上有字、切错了）是两回事（Sheldon 12-20）
    { choice: 'ai_confirm_none', label: '非字', title: '这一格是空白、污渍、框线或印章，不是字（快捷键 n）；图上其实有字、只是切错了，请选「字框切分错误」', key: 'n', legacy: ['图上没有字'] },
    { choice: 'cut', label: '字框切分错误', title: '这一格切得不对：字只切到一半，或混进了别的字；字外的框线（八角书名框、边栏、虚线）不算，字是完整的就选正常字符；看出是什么字可以同时选上（快捷键 c）', key: 'c', sub: true, legacy: ['切分错了'] },
    { choice: 'jiazhu', label: '小注或其他格式', title: '这里其实是双行小注（却被当成一个大字切了），或别的特殊版式（快捷键 z）', key: 'z', sub: true, legacy: ['小注被当成正文切了'] },
    // 图形（char v0.3 图片格，GUJI-742）：不是字、Unicode 也没有对应字的图形；选中后可写图形说明（可空）。不能和字同交
    { choice: 'figure', label: '符号、篆字等', title: '这一格刻的是个符号或篆字之类，没有对应的字（快捷键 g）；是字但认不出请选「认不出的字」', key: 'g', sub: true, legacy: ['是图形，不是字'] },
    // 无法识别字（char v0.5 unk，2026-11-13）：图上是个字，认不出、Unicode 也没有；备注框里写部件描述（如「左王右旦」），阅读页暂显示「？」。不能和字同交
    { choice: 'unrec', label: '认不出的字', title: '图上是个字，但认不出、也查不到对应的字：在备注框里写它的部件，如“左王右旦”，阅读页先显示「？」（快捷键 u）', key: 'u', sub: true },
    { choice: 'damaged', label: '破损、阙字', title: '原刻破损或缺字，看不出是什么字，录成阙字方框 □；能猜出最像的字可以同时选上（快捷键 d）', key: 'd', sub: true },
    { choice: 'unsure', label: '其他', title: '以上都不是，或图太模糊判断不了；请在备注里说明（快捷键 o）', key: 'o', sub: true, legacy: ['看不清'] },
];
const FLAG_OPTS = KIND_OPTS.filter(o => o.choice !== 'char');

/** 抬头格（格号末段 -1，框外上方）：只提供正常字符、非字、认不出的字；切分、小注、符号等对它没有意义 */
const isHeaderCell = (cell: { a: string }): boolean => /:-1[a-z]?(?:\.[1-9])?$/.test(rawA(cell.a));
const HEADER_KINDS: ReadonlySet<ReviewChoice> = new Set<ReviewChoice>(['char', 'ai_confirm_none', 'unrec']);
/** 这一格卡上提供的单选项 */
const kindOptsOf = (cell: { a: string }): KindOpt[] => isHeaderCell(cell) ? KIND_OPTS.filter(o => HEADER_KINDS.has(o.choice)) : KIND_OPTS;

/**
 * 快捷键（调研 A D1）：1–9 选当前卡的第几个候选，r／n／c／z／g／d／o 选单选组里的一项（只选中，不提交），j／k 下一张／上一张。
 * 输入框里打字时不触发。按键落到「当前选中的卡」上带 data-hotkey 的按钮或单选框，等于点它。
 */
export function hotkeyTarget(key: string): string | null {
    if (/^[1-9]$/.test(key)) return key;
    return KIND_OPTS.some(o => o.key === key) ? key : null;
}

/** 按钮外观：都有边框和底色，一眼看得出能点；选中的绿框绿底 */
type BtnKind = 'cand' | 'act' | 'primary' | 'small';
function btnStyle(kind: BtnKind, on = false, disabled = false): React.CSSProperties {
    const base: React.CSSProperties = {
        border: '1px solid #b8ad9a', borderRadius: 6, background: '#fff', color: '#333', cursor: disabled ? 'default' : 'pointer',
        padding: '3px 10px', fontSize: 14, lineHeight: 1.4, boxShadow: '0 1px 0 rgba(0,0,0,0.06)', opacity: disabled ? 0.45 : 1,
    };
    if (kind === 'cand') Object.assign(base, { fontSize: 22, padding: '2px 10px', minWidth: 52, background: '#fffdf7' });
    if (kind === 'primary') Object.assign(base, { background: '#7a3b1d', borderColor: '#7a3b1d', color: '#fff' });
    if (kind === 'small') Object.assign(base, { fontSize: 12, padding: '1px 8px' });
    if (on) Object.assign(base, { border: '2px solid #2a7', background: '#e6f5ec', color: '#1b6b44' });
    return base;
}
/** 卡上「字」的字体（上下文、候选、现字） */
const ZI_FONT = "'KygZi', 'Noto Serif SC', 'Source Han Serif SC', 'Songti SC', serif";
const CHIP: React.CSSProperties = { fontSize: 12, lineHeight: '20px', padding: '0 8px', borderRadius: 10, fontWeight: 500 };
const NO_IMG: React.CSSProperties = { width: 104, height: 104, boxSizing: 'border-box', border: '1px dashed #d8ccb6', borderRadius: 6, background: '#faf7f2', fontSize: 12, color: '#8a7a66', display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center', padding: 6, lineHeight: '16px' };
/** 底部单选项：小圆角按钮，选中的深底白字 */
function pillStyle(on: boolean, busy: boolean): React.CSSProperties {
    return { position: 'relative', display: 'inline-flex', alignItems: 'center', height: 28, boxSizing: 'border-box', padding: '0 10px', borderRadius: 14, fontSize: 12, whiteSpace: 'nowrap',
        border: `1px solid ${on ? '#44403c' : '#ddd0b9'}`, background: on ? '#44403c' : '#fff', color: on ? '#fff' : '#57534e', cursor: busy ? 'default' : 'pointer' };
}
const BTN_CLASS = 'hover:brightness-95 active:brightness-90 disabled:hover:brightness-100';

interface CellRowProps {
    cell: PendingCell;
    imageUrl: string | null;
    crop: CellCropInfo | null;
    /** 同页邻格的框（精细调整切分的对话框里做参照） */
    neighbors?: () => SegNeighbor[];
    /** 没有框，但这一页在书影里（整页可看） */
    pageOnly?: boolean;
    done?: string;
    /** 后台提交最终失败的错误（该格已恢复为待审） */
    failedErr?: string;
    /** advance：提交后自动跳下一张（正常字符选字、或非正常字符点「确认」才跳） */
    onSubmit: (cell: PendingCell, choice: ReviewChoice, char?: string, pick?: Pick, note?: string, advance?: boolean, alt?: string, worn?: boolean, fmt?: CellFmt, variant?: boolean, seg?: SegVote) => Promise<string | null>;
    context: CellContext | null;
    pendingSet: Set<string>;
    selected: boolean;
    onSelect: (a: string) => void;
    /** 卡片底部的附加内容（讨论区在这里挂「同意／有不同看法／回复」） */
    extra?: React.ReactNode;
}

// 向下取整：0.997 写 99%，不写成 100% 让人以为机器很有把握
const pct = (n: number) => `${Math.floor(n * 100)}%`;

/** 一个字：本站字体显示不出来（私用区、Unicode 18 以后的新字等）就显示码位 U+XXXXX，悬停看原字（lib/zi-display） */
function Zi({ c, near, ids }: { c: string; near?: string; ids?: string }) {
    // 我们自己的第 16 平面私用码（草稿区／正式区）：最近字加虚框，草稿区加「草」小标（GM4 PUA 流程）
    const pua = puaShown(c, near, ids);
    if (pua) {
        return (
            <span data-testid="zi-pua" data-zone={pua.zone} title={pua.title}
                style={{ position: 'relative', display: 'inline-block', border: '1px dashed #a8a29e', borderRadius: 2, padding: '0 1px', ...(pua.from === 'ids' ? { fontSize: '0.5em' } : {}) }}>
                {pua.text}
                {pua.zone === 'draft' && <sup aria-hidden style={{ position: 'absolute', right: -2, top: -4, fontSize: '0.4em', color: '#c2410c' }}>草</sup>}
            </span>
        );
    }
    if (canShow(c)) return <>{c}</>;
    return <span data-testid="zi-cp" title={c} style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '0.55em', letterSpacing: 0 }}>{cpLabel(c)}</span>;
}
/** 一串字里显示不出来的逐个换成码位（拼进句子、提示里用） */
const zis = (s: string) => [...s].map(shownZi).join('');

function CandButton({ cd, busy, picked, onPick, hotkey, word }: { cd: ShownCand; busy: boolean; picked: boolean; onPick: (c: string) => void; hotkey?: string; word?: string }) {
    const fromRef = cd.src?.includes('ref');
    const tip = [fromRef ? `参校本这里作「${shownZi(cd.c)}」` : '', cd.score !== undefined ? `和本书别处的「${shownZi(cd.c)}」字形相似 ${pct(cd.score)}` : ''].filter(Boolean).join('；') || `选「${shownZi(cd.c)}」`;
    return (
        <button type="button" disabled={busy} aria-pressed={picked} aria-label={canShow(cd.c) ? cd.c : `选「${cd.c}」`} onClick={() => onPick(cd.c)}
            title={hotkey ? `${tip}（快捷键 ${hotkey}）` : tip} className={BTN_CLASS} data-hotkey={hotkey} style={candStyle(picked, busy)}>
            {hotkey && <span aria-hidden style={{ position: 'absolute', left: 4, top: 1, fontSize: 11, color: '#a8a29e' }}>{hotkey}</span>}
            <span style={{ fontSize: 30, lineHeight: '36px' }}><Zi c={cd.c} /></span>
            {word ? <small data-testid={fromRef ? 'cand-ref' : undefined} style={{ fontSize: 11, lineHeight: '14px', color: picked ? 'inherit' : '#78716c', whiteSpace: 'nowrap' }}>{word}</small> : null}
        </button>
    );
}

/** 候选按钮：方格，字 30、来源小词 11（用户 11-27 定稿样稿） */
function candStyle(picked: boolean, busy: boolean): React.CSSProperties {
    return {
        position: 'relative', minWidth: 58, height: 62, padding: '0 6px', border: picked ? '2px solid #2a7' : '1px solid #cdbfa6', borderRadius: 8,
        background: picked ? '#e6f5ec' : '#fff', color: picked ? '#1b6b44' : '#1c1917', display: 'inline-flex', flexDirection: 'column',
        alignItems: 'center', justifyContent: 'center', cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.45 : 1,
    };
}

/** 字形比对一句话：拿本书别处已认定的字来比 */
function shapeSentence(cell: PendingCell): string | null {
    const top = cell.libTop ?? [];
    const v = cell.lib?.verdict;
    if (!top.length && !v) return null;
    const [a, b] = top;
    if (v === 'same' && a) return `和本书别处的「${shownZi(a.c)}」写法一致`;
    if (v === 'diff') return a ? `和本书别处已认出的字都不太像，最接近「${shownZi(a.c)}」` : '和本书别处已认出的字都不太像';
    if (a && b && b.s >= a.s - 0.05) return `和本书别处的「${shownZi(a.c)}」「${shownZi(b.c)}」都很像，分不出是哪个`;
    return a ? `最像本书别处的「${shownZi(a.c)}」，但把握不大` : null;
}

const AI_K_LABEL = { high: '把握大', mid: '把握中', low: '把握小' } as const;
const AI_R_COLOR: Record<string, string> = { 同字: '#2e7d32', 异字: '#b23b1d', 查无: '#888', 取不到: '#888', 无检索: '#888' };

/** AI 倾向（常显一句话）＋「AI 分析」折叠（详情、查证日志、来源）；AI 只是参考，请以图为准 */
function AiSummary({ ai }: { ai: AiAnalysis }) {
    const hasMore = !!(ai.d || ai.log?.length || ai.refs?.length);
    return (
        <div data-testid="ai-summary">
            <div data-testid="ai-line">
                <b>AI 倾向</b>：{ai.nc ? <span data-testid="ai-nochar" style={{ color: '#8a3d06' }}>判这一格没有字</span> : ai.c ? <>「{zis(ai.c)}」{ai.k ? <span style={{ color: '#888' }}>（{AI_K_LABEL[ai.k]}）</span> : null}</> : '暂无倾向字'}
                {' '}{ai.s}
                {ai.oot && <span data-testid="ai-oot" style={{ color: '#b23b1d' }}>　候选里没有这个字</span>}
                {ai.st === 'released' && <span style={{ color: '#2e7d32' }}>　已放行</span>}
            </div>
            {hasMore && (
                <details data-testid="ai-detail" style={{ marginTop: 2 }}>
                    <summary style={{ cursor: 'pointer', color: '#7a3b1d' }}>AI 分析</summary>
                    {ai.d && <div style={{ margin: '4px 0', whiteSpace: 'pre-wrap' }}>{ai.d}</div>}
                    {ai.log?.length ? (
                        <ul data-testid="ai-log" style={{ margin: '4px 0', paddingLeft: 18 }}>
                            {ai.log.map((l, i) => (
                                <li key={i}>
                                    {l.src ? <span style={{ color: '#888' }}>{l.src}　</span> : null}
                                    <span style={{ color: AI_R_COLOR[l.r] ?? '#888' }}>{l.r}</span>
                                    {'　'}{l.u ? <a href={l.u} target="_blank" rel="noopener noreferrer nofollow" style={{ textDecoration: 'underline' }}>{l.t}</a> : l.t}
                                </li>
                            ))}
                        </ul>
                    ) : null}
                    {ai.refs?.length ? (
                        <div data-testid="ai-refs"><b>来源</b>：{ai.refs.map((r, i) => <span key={r.u}>{i ? '　' : ''}<a href={r.u} target="_blank" rel="noopener noreferrer nofollow" style={{ textDecoration: 'underline' }}>{r.t}</a></span>)}</div>
                    ) : null}
                </details>
            )}
        </div>
    );
}

/** 机器怎么看这一格：两句话常显，其余收在「更多机器判断」里。全用大白话，不出现术语、缩写和英文 */
function Evidence({ cell }: { cell: PendingCell }) {
    const summary: React.ReactNode[] = [];
    const shape = shapeSentence(cell);
    if (cell.ref) { const how = cell.ref.op ? refOpLabel(cell.ref.op) : ''; summary.push(<div key="ref" data-testid="ref-line">{`参校本作「${zis(cell.ref.c)}」`}{how ? <span style={{ color: '#b45309' }}>（{how}）</span> : null}</div>); }
    if (shape) summary.push(<div key="lib"><b>比字形</b>：{shape}</div>);
    const ai = cell.ai;
    if (ai) summary.push(<AiSummary key="ai" ai={ai} />);
    if (ai) { /* 有 ai 摘要时，旧的点校倾向／查证备注／来源不再重复显示 */ }
    else if (cell.ctx && isDianHint(cell)) summary.push(<div key="ctx" data-testid="dian-hint"><b>点校时通读全段，倾向</b>：「{zis(cell.ctx.c)}」{cell.ctx.why ? <span style={{ color: '#888' }}>（{cell.ctx.why}）</span> : null}</div>);
    else if (cell.ctx && ctxWorthShowing(cell)) summary.push(<div key="ctx"><b>文意猜测</b>：{cell.ctx.c ? `应是「${zis(cell.ctx.c)}」` : '看不出是哪个字'}</div>);
    if (cell.dianNote && !ai) summary.push(<div key="dnote" data-testid="dian-note"><b>点校查证</b>：{cell.dianNote}</div>);
    if (cell.refs?.length && !ai) summary.push(<div key="refs" data-testid="dian-refs"><b>来源</b>：{cell.refs.map((r, i) => <span key={r.u}>{i ? '　' : ''}<a href={r.u} target="_blank" rel="noopener noreferrer nofollow" style={{ textDecoration: 'underline' }}>{r.t}</a></span>)}</div>);
    if (cell.ocr?.length) summary.push(<div key="ocr"><b>文字识别</b>：读作{cell.ocr.map(o => `「${zis(o.c)}」`).join('')}</div>);
    const rows: [string, React.ReactNode][] = [];
    if (cell.libTop?.length) rows.push(['字形最像的几个字（相似度，不是把握）', cell.libTop.filter(x => x.s > 0).map(x => `「${zis(x.c)}」${pct(x.s)}`).join('　')]);
    if (cell.stale) rows.push(['以前的判断', `${cell.stale.ts ? `${cell.stale.ts.slice(0, 10)} ` : ''}判为「${zis(cell.stale.c)}」，${cell.stale.state === 'withdrawn' ? '后来发现判错了位置，已撤回' : '后来切字有变动，需要重新确认'}`]);
    if (cell.occ) rows.push(['遮挡', cell.occ.refBlank ? '被印章或污渍遮住，参校本这里没有字' : `被印章或污渍遮住${cell.occ.c ? `，参校本作「${zis(cell.occ.c)}」` : ''}`]);
    if (!summary.length && !rows.length) return null;
    return (
        <div data-testid="evidence" style={{ fontSize: 13, color: '#44403c', lineHeight: '20px' }}>
            {summary}
            {rows.length > 0 && (
                <details style={{ marginTop: 2 }}>
                    <summary style={{ cursor: 'pointer', color: '#7a3b1d' }}>更多机器判断</summary>
                    <table style={{ borderCollapse: 'collapse', marginTop: 4 }}>
                        <tbody>
                            {rows.map(([k, v]) => (
                                <tr key={k}>
                                    <th style={{ textAlign: 'left', fontWeight: 'normal', color: '#888', padding: '2px 12px 2px 0', whiteSpace: 'nowrap', verticalAlign: 'top' }}>{k}</th>
                                    <td style={{ padding: '2px 0' }}>{v}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </details>
            )}
        </div>
    );
}

/** 点校标出的标点、专名号句子：本格标红框，待审的其他格标橙色，专名下划线（虚线＝候选未挂库）；句子对不上的在解析时已丢弃 */
function SentLine({ sent, at }: { sent: PendingSent; at: string }) {
    const chars = Array.from(sent.t);
    const puncts = sent.marks.filter((m): m is Extract<SentMark, { kind: 'punct' }> => m.kind === 'punct');
    const ents = sent.marks.filter((m): m is Extract<SentMark, { kind: 'entity' }> => m.kind === 'entity');
    const assumed = new Set(sent.assumedCells ?? []);
    const out: React.ReactNode[] = [];
    for (let i = 0; i <= chars.length; i++) {
        puncts.filter(p => p.pos === i).forEach((p, k) => out.push(<span key={`p${i}-${k}`} style={{ color: '#a33' }}>{p.ch}</span>));
        if (i === chars.length) break;
        const a = sent.cells[i];
        const ent = ents.find(e => i >= e.start && i < e.end);
        const style: React.CSSProperties = {};
        if (ent) Object.assign(style, { textDecoration: 'underline', textDecorationStyle: ent.status === 'matched' || ent.status === 'matched_multi' ? 'solid' : 'dashed', textUnderlineOffset: 4 });
        let node: React.ReactNode = <span key={`c${i}`} style={style} title={ent ? `专名：${ent.type}` : undefined}><Zi c={chars[i]} /></span>;
        if (a === at) node = <mark key={`c${i}`} data-testid="sent-at" style={{ background: 'none', border: '2px solid #d33', padding: '0 2px', color: 'inherit' }}>{node}</mark>;
        else if (assumed.has(a)) node = <span key={`c${i}`} title={`格 ${a} 也在待审，此处按机器字标点`} style={{ color: '#c70' }}>{node}</span>;
        out.push(node);
    }
    return (
        <div data-testid="sent" style={{ fontSize: 20, lineHeight: '30px', fontFamily: ZI_FONT }}>
            <span style={{ fontSize: 12, color: '#888', letterSpacing: 0, marginRight: 8 }}>标点</span>
            {out}
        </div>
    );
}

/** 上下文里的标点：不加字距，颜色略淡，不抢字的眼 */
const PUNCT_STYLE: React.CSSProperties = { letterSpacing: 0, color: '#78716c' };

/** 本位前后各十个字（跨列、跨页；这章已标点就带上标点）。本位标红框；也在待审的字标橙色；换列处留一道细线 */
function ContextLine({ ctx, at, atChar, pendingSet }: { ctx: CellContext; at: string; atChar?: string; pendingSet: Set<string> }) {
    const colKey = (a: string) => pageColOf(a)?.join(':') ?? '';
    const pieces: React.ReactNode[] = [];
    let prev: string | null = null;
    const push = (slot: ReadSlot, isAt: boolean) => {
        const key = colKey(slot.a);
        if (prev !== null && key !== prev) pieces.push(<span key={`sep-${slot.a}`} aria-hidden style={{ display: 'inline-block', width: 1, height: '1em', background: '#ccc', margin: '0 4px', verticalAlign: 'middle' }} />);
        prev = key;
        if (slot.pre) pieces.push(<span key={`pre-${slot.a}`} data-testid="ctx-punct" style={PUNCT_STYLE}>{slot.pre}</span>);
        if (isAt) {
            pieces.push(<mark key={slot.a} data-testid="ctx-at" style={{ background: 'none', border: '2px solid #d33', padding: '0 2px', color: 'inherit' }}>{!isPlaceholder(slot.c) ? <Zi c={slot.c} /> : '？'}</mark>);
        } else if (pendingSet.has(slot.a)) {
            pieces.push(<span key={slot.a} title={`格 ${slot.a} 也在待审`} style={{ color: '#c70' }}>{!isPlaceholder(slot.c) ? <Zi c={slot.c} /> : '？'}</span>);
        } else {
            pieces.push(<span key={slot.a} title={`格 ${slot.a}`}>{slot.c ? <Zi c={slot.c} /> : '□'}</span>);
        }
        if (slot.post) pieces.push(<span key={`post-${slot.a}`} data-testid="ctx-punct" style={PUNCT_STYLE}>{slot.post}</span>);
    };
    ctx.before.forEach(s => push(s, false));
    push({ ...(ctx.self ?? {}), a: at, c: atChar ?? '' }, true);
    ctx.after.forEach(s => push(s, false));
    return (
        <div data-testid="context" style={{ fontSize: 20, lineHeight: '30px', fontFamily: ZI_FONT }}>
            <span style={{ fontSize: 12, color: '#888', letterSpacing: 0, marginRight: 8 }}>上下文</span>
            {pieces}
        </div>
    );
}

/**
 * 相似字（以字找字）：近似字的异体族按这格字图排好的前几名，直接显示字（扩展区字靠本站网页字体 KygZi，显示不出的显示码位）。
 * 缺省展开 ALT_SHOW 个，其余点「再看」。点一个就提交，和候选按钮一样。数据在出待审单时算好，这里只显示。
 */
function AltGrid({ alt, busy, picked: pickedChar, onPick }: {
    alt: AltCand[]; busy: boolean; picked?: string; onPick: (c: string, pick: Pick) => void;
}) {
    const [all, setAll] = useState(false);
    const shown = all ? alt : alt.slice(0, ALT_SHOW);
    return (
        <div data-testid="alt-grid" style={{ marginTop: 8 }}>
            <div style={{ fontSize: 12, color: '#555', marginBottom: 4 }}>相似字（按和这格字图的相像程度排，点一个就提交）</div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {shown.map((a, i) => {
                    const picked = pickedChar === a.c;
                    const tip = [a.p && a.p !== a.c ? `从「${shownZi(a.p)}」查到` : '', a.s !== undefined ? `像 ${pct(a.s)}` : '', canShow(a.c) ? '' : cpLabel(a.c)].filter(Boolean).join('，') || `选「${a.c}」`;
                    return (
                        <button key={a.c} type="button" disabled={busy} aria-pressed={picked} aria-label={`选「${a.c}」`} title={tip}
                            onClick={() => onPick(a.c, { src: 'alt', rank: i + 1, ...(a.p ? { pivot: a.p } : {}) })} className={BTN_CLASS}
                            style={{ ...btnStyle('cand', picked, busy), display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: 4, minWidth: 48, minHeight: 48 }}>
                            <span style={{ fontSize: 24, lineHeight: '40px' }}><Zi c={a.c} /></span>
                        </button>
                    );
                })}
                {alt.length > ALT_SHOW && (
                    <button type="button" onClick={() => setAll(v => !v)} aria-expanded={all} className={BTN_CLASS} style={btnStyle('small')}>
                        {all ? '收起' : `再看 ${alt.length - ALT_SHOW} 个`}
                    </button>
                )}
            </div>
        </div>
    );
}

type FmtKind = 'none' | 'circle' | 'shuming' | 'square' | 'other';
const FMT_OPTS: { kind: FmtKind; label: string }[] = [
    { kind: 'none', label: '无' }, { kind: 'circle', label: '圈' }, { kind: 'shuming', label: '八角书名框' }, { kind: 'square', label: '方框' }, { kind: 'other', label: '其他' },
];
/** cord 框几何种类 → 格式（cv frame_detect：k=c 圈、k=s 八角书名框）；没有框几何＝无 */
function fmtKindOfFrame(f?: FrameGeom): FmtKind { return f?.k === 'c' ? 'circle' : f?.k === 's' ? 'shuming' : 'none'; }
/** 要随票交的格式：选了框就交；选「无」只在 cv 找到了框时才交（撤误检）；其余不交 */
function buildFmt(kind: FmtKind, machine: FmtKind, role: '' | 'stroke_count' | 'zeng', span: number, note: string): CellFmt | undefined | 'need_note' {
    if (kind === 'none') return machine !== 'none' ? { kind: 'none' } : undefined;
    const n = note.trim();
    if (kind === 'other' && !n) return 'need_note';
    return { kind, ...(kind === 'circle' && role ? { role } : {}), ...(kind !== 'circle' && span > 1 ? { span } : {}), ...(kind === 'other' ? { note: n } : {}) };
}

const I_ICON: React.CSSProperties = { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 13, height: 13, borderRadius: '50%', border: '1px solid #b8a898', fontSize: 9, fontStyle: 'italic', color: '#8a7a68', cursor: 'help' };

function CellRow({ cell, imageUrl, crop, neighbors, pageOnly, done, failedErr, onSubmit, context, pendingSet, selected, onSelect, extra }: CellRowProps) {
    const [custom, setCustom] = useState('');
    const [note, setNote] = useState('');
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState<string | null>(null);
    const [showMore, setShowMore] = useState(false);
    const [noteOpen, setNoteOpen] = useState(false);
    // 「磨损、污渍」（可选勾选，Sheldon 12-15）：字认得出、可以定，但图被磨损或污渍弄脏，不适合入字形库；随票交 no_glyph_lib
    const [worn, setWorn] = useState(false);
    // 「异体字形」（可选勾选，Sheldon 12-25）：字认得出，但这个字形 Unicode 没收，所选的是最相近的字；随票交 approx（沿用 manager 的「近似字」标记）
    const [variant, setVariant] = useState(false);
    // 格式（Sheldon 12-20：判字分「识字＋识格式」，两件事各自独立，字和格式可同时有值）：字外面有没有线框（圈、八角书名框、方框）。
    // 缺省按 cv 找到的框预选（cord 框几何 k=c 圈、k=s 八角框），读者认可或改；选「无」＝认为没有框（撤 cv 的误检）
    const machineFmt = fmtKindOfFrame(crop?.frame);
    const [fmtKind, setFmtKind] = useState<FmtKind>(machineFmt);
    const [fmtRole, setFmtRole] = useState<'' | 'stroke_count' | 'zeng'>('');
    const [fmtSpan, setFmtSpan] = useState(1);
    const [fmtNote, setFmtNote] = useState('');
    const [sentNote, setSentNote] = useState<string | null>(null);
    // 调整切分（Sheldon 12-29，docs/审阅卡切分调整-设计.md）：和选字各自独立，改过就随这张票交 seg；非字（ai_confirm_none）不带
    const [seg, setSeg] = useState<SegVote | undefined>(undefined);
    const lastPick = useRef<Pick | undefined>(undefined);
    const pre = useMemo(() => preselect(cell), [cell]);
    // 已提交的回应＝一个字（可无）＋单选组里的一项＋备注；每次提交把它们合起来重交一票（同格同人覆盖旧票）
    const { char: doneChar, flag: doneFlag } = parseDone(done);
    // 单选组当前项（缺省正常字符）与非正常字符时先记下、等「确认」才交的字
    const [kind, setKind] = useState<ReviewChoice>(doneFlag && kindOptsOf(cell).some(o => o.choice === doneFlag) ? doneFlag : 'char');
    const [draftChar, setDraftChar] = useState<string | undefined>(doneFlag ? doneChar : undefined);
    const go = async (choice: ReviewChoice, char?: string, pick?: Pick, advance = false) => {
        setBusy(true);
        setErr(null);
        const n = note.trim();
        const noChar = choice === 'figure' || choice === 'unrec' || choice === 'ai_confirm_none';   // 图形、认不出的字、非字：不带字
        const wornOk = !noChar && choice !== 'unsure' && choice !== 'released_unsure';   // 这些档本来就不进字形库／不定字，勾了也不交
        const a = choice === 'figure' || choice === 'unrec' ? [...n].slice(0, 60).join('') : '';   // 图形说明／认不出字的部件描述就写在下面的备注框里
        const fmt = choice === 'ai_confirm_none' ? undefined : buildFmt(fmtKind, machineFmt, fmtRole, fmtSpan, fmtNote);
        if (fmt === 'need_note') { setBusy(false); setErr('格式选了「其他」，请写一句是什么框'); return; }
        const e = await onSubmit(cell, choice, noChar ? undefined : char, noChar ? undefined : pick, n || undefined, advance, a || undefined, wornOk && worn ? true : undefined, fmt, wornOk && variant ? true : undefined, choice === 'ai_confirm_none' ? undefined : seg);
        setBusy(false);
        if (e) setErr(e);
        else setSentNote(n);
    };
    /** 选一个字：正常字符直接交并跳下一张；别的项只记下这个字，等点「确认」 */
    const pickChar = (c: string, pick?: Pick) => {
        lastPick.current = pick;
        if (kind !== 'char') { setDraftChar(c); return; }
        return go('char', c, pick, true);
    };
    /** 「确认」：当前项＋记下的字（没选过就用「另写一字」框里的字）＋备注＋图形说明，一起交，交完跳下一张 */
    const confirmKind = () => {
        const c = draftChar ?? ([...custom].length === 1 ? custom : undefined);
        return go(kind, c, c === draftChar ? lastPick.current : c ? { src: 'custom' } : undefined, true);
    };
    const shownChar = kind !== 'char' ? draftChar : doneChar;
    const isPicked = (c: string) => (kind !== 'char' ? draftChar === c : done ? doneChar === c : c === preCand);
    // 己已巳／日曰卡：候选只给这一组的字（不给库前几名、相似字、「还有 N 个」）；手写、备注、错误类型照旧
    const hard = hardPairChoices(cell);
    const { top, more } = hard ? { top: hard.map(c => ({ c })), more: [] } : shownCandidates(cell);
    const preCand = pre?.choice === 'char' ? pre.char : undefined;
    const why = cell.pendingReason ? [reasonGroupLabel(reasonGroupKey(cell)).name] : whyLabels(cell.why);
    // 切坏格（GUJI-624）：字块图不完整，卡片先给书影裁图（带四周），提示直接写字
    const segDefect = isSegDefect(cell);
    const noteWide = noteOpen || note.length > 0;
    // 已提交且没选中：收成一行（用户 11-27 定稿样稿 F），点「改」或这一行就展开
    if (done && !selected) {
        const flagLabel = doneFlag ? FLAG_OPTS.find(o => o.choice === doneFlag)?.label : undefined;
        const what = flagLabel ? `${flagLabel}${doneChar ? `「${zis(doneChar)}」` : ''}` : `「${zis(doneChar ?? done)}」`;
        return (
            <li data-no-convert="" id={`cell-${cell.a}`} data-testid="cell-card" data-collapsed="1"
                onClickCapture={() => onSelect(cell.a)} onFocusCapture={() => onSelect(cell.a)}
                style={{ border: '1px solid #e3d8c4', borderRadius: 10, padding: '8px 14px', marginBottom: 8, listStyle: 'none', background: '#fffdf8', opacity: 0.75, scrollMarginTop: 96, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', fontSize: 13, color: '#6b5a48' }}>
                <span>{cellPlace(cell.a)}</span>
                <span data-testid="done-badge" title={`已提交：${zis(doneShown(done))}`} style={{ ...CHIP, background: '#e3f3e8', color: '#166534' }}>已提交{what}</span>
                {sentNote ? <span style={{ flex: '1 1 160px', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: '#78716c' }}>备注：{sentNote}</span> : <span style={{ flex: 1 }} />}
                <button type="button" onClick={() => onSelect(cell.a)} className={BTN_CLASS} style={pillStyle(false, false)}>改</button>
            </li>
        );
    }
    return (
        <li data-no-convert="" id={`cell-${cell.a}`} data-testid="cell-card" data-selected={selected ? '1' : undefined}
            onClickCapture={() => onSelect(cell.a)} onFocusCapture={() => onSelect(cell.a)}
            style={{ position: 'relative', border: selected ? '2px solid #c2410c' : '1px solid #e3d8c4', borderRadius: 10, padding: selected ? '11px 13px' : '12px 14px', marginBottom: 12, listStyle: 'none', background: '#fffdf8', opacity: done && !selected ? 0.6 : 1, scrollMarginTop: 96, display: 'flex', flexDirection: 'column', gap: 10 }}>
            {/* 头一行：位置、原因、复审、已提交（用户 11-27 定稿样稿：字号只留四档，信息排成一行） */}
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 13, color: '#6b5a48' }}>
                <span>{cellPlace(cell.a)}</span>
                {(cell.why?.some(w => w !== 'none') || !!cell.cls || !!cell.pendingReason) && (
                    <span data-testid="why" style={{ ...CHIP, background: '#fdebd3', color: '#8a3d06' }}>原因：{why.join('；')}</span>
                )}
                {(cell.note || cell.prior) && <span style={{ ...CHIP, background: '#e8eefc', color: '#1e3a8a' }}>复审</span>}
                {done && <span data-testid="done-badge" title={`已提交：${zis(doneShown(done))}，想改再点别的`} style={{ ...CHIP, background: '#e3f3e8', color: '#166534' }}>已提交</span>}
            </div>
            {cell.note && <div data-testid="recheck-note" style={{ fontSize: 13, color: '#44403c', marginTop: -4 }}><b>再看一次</b>：{cell.note}</div>}
            {cell.prior && <div data-testid="recheck-prior" style={{ fontSize: 13, color: '#44403c', marginTop: -4 }}><b>已有判断</b>：{cell.prior.ts ? `${cell.prior.ts.slice(0, 10)} ` : ''}判为「{zis(cell.prior.c)}」。这次提交的选择会替代它</div>}
            <div style={{ display: 'flex', gap: 14, alignItems: 'flex-start', flexWrap: 'wrap' }}>
                <div style={{ flexShrink: 0 }}>
                    {segDefect && imageUrl && crop ? <SegControls src={imageUrl} crop={{ ...crop, estimated: false }} neighbors={neighbors} disabled={busy} onChange={setSeg} />
                        : imageUrl && crop ? <div>
                            <SegControls src={imageUrl} crop={crop} neighbors={neighbors} disabled={busy} onChange={setSeg} />
                            {crop.stale && <div data-testid="crop-stale" style={{ fontSize: 11, color: '#a60', maxWidth: 160 }}>框可能已过期（切分已更新），请以原图为准。</div>}
                            {crop.estimated && <div data-testid="crop-estimated" style={{ fontSize: 11, color: '#a60', maxWidth: 160 }}>这一格没有自己的坐标，橙色虚线是按同列相邻字推算的位置，仅供参考</div>}
                        </div>
                        : pageOnly ? <div data-testid="page-only" style={{ ...NO_IMG, color: '#a60' }}>这一格没有坐标，请在左侧整页上找{cellPlace(cell.a).replace(/第 \d+ 字.*$/, '')}</div>
                        : <div style={NO_IMG}>这格没有页图</div>}
                    <label data-testid="worn-box" title="磨损、污渍（不影响识别文字、但不计入标准字形）：字能认出来，但图被磨损或污渍弄脏了；这一格照样定字，只是不拿它进字形库、不当训练样本（可选）"
                        style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 6, fontSize: 12, color: worn ? '#8a3d06' : '#6b5a48', cursor: busy ? 'default' : 'pointer' }}>
                        <input type="checkbox" checked={worn} disabled={busy} onChange={e => setWorn(e.target.checked)} />磨损、污渍
                        <span aria-hidden style={I_ICON}>i</span>
                    </label>
                    <label data-testid="variant-box" title="异体字形（本字形 Unicode 未收，已选择最相近的字符）：字能认出来，但这个写法 Unicode 里没有，上面选的是最接近的字；正文照记所选的字，同时记下这是异体写法，不当作所选字的标准字形（可选）"
                        style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 4, fontSize: 12, color: variant ? '#8a3d06' : '#6b5a48', cursor: busy ? 'default' : 'pointer' }}>
                        <input type="checkbox" checked={variant} disabled={busy} onChange={e => setVariant(e.target.checked)} />异体字形
                        <span aria-hidden style={I_ICON}>i</span>
                    </label>
                    <div data-testid="fmt-box" title="格式和认字是两件事：字外面刻着线框（圈、八角书名框、方框）就在这里标出；字照常按上面定，不用因为带框改选别的项（可选）"
                        style={{ marginTop: 8, fontSize: 12, color: '#6b5a48', display: 'flex', flexDirection: 'column', gap: 4, maxWidth: 170 }}>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>字外的框
                            <select data-testid="fmt-kind" value={fmtKind} disabled={busy} onChange={e => { setFmtKind(e.target.value as FmtKind); setFmtSpan(1); }} style={{ fontSize: 12, padding: '1px 2px' }}>
                                {FMT_OPTS.map(o => <option key={o.kind} value={o.kind}>{o.label}</option>)}
                            </select>
                        </label>
                        {fmtKind !== 'none' && fmtKind === machineFmt && <span data-testid="fmt-machine" style={{ ...CHIP, background: '#e8eefc', color: '#1e3a8a', alignSelf: 'flex-start' }}>机器识别，请核对</span>}
                        {fmtKind === 'circle' && (
                            <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>圈里是
                                <select data-testid="fmt-role" value={fmtRole} disabled={busy} onChange={e => setFmtRole(e.target.value as '' | 'stroke_count' | 'zeng')} style={{ fontSize: 12, padding: '1px 2px' }}>
                                    <option value="">字（自动判）</option><option value="stroke_count">笔画数</option><option value="zeng">「增」</option>
                                </select>
                            </label>
                        )}
                        {(fmtKind === 'shuming' || fmtKind === 'square' || fmtKind === 'other') && (
                            <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>从本格起框
                                <input data-testid="fmt-span" type="number" min={1} max={8} value={fmtSpan} disabled={busy} onChange={e => setFmtSpan(Math.max(1, Math.min(8, Number(e.target.value) || 1)))} style={{ width: 40, fontSize: 12 }} />格
                            </label>
                        )}
                        {fmtKind === 'other' && <input data-testid="fmt-note" value={fmtNote} disabled={busy} placeholder="是什么框（必填）" onChange={e => setFmtNote(e.target.value)} style={{ fontSize: 12 }} />}
                    </div>
                </div>
                <div style={{ flex: '1 1 260px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {cell.sent && <SentLine sent={cell.sent} at={rawA(cell.a)} />}
                    {context && !cell.sent && <ContextLine ctx={context} at={rawA(cell.a)} atChar={cell.c} pendingSet={pendingSet} />}
                    {!cell.sent && !context && (cell.c
                        ? <div style={{ fontSize: 13, color: '#6b5a48' }}>机器读作 <span style={{ fontSize: 30, lineHeight: '36px', fontFamily: ZI_FONT, color: '#1c1917', verticalAlign: 'middle' }}><Zi c={cell.c} /></span></div>
                        : null)}
                    {/* 机器没定出字时不放大「？」，免得和下面「比字形：最像 X」打架（GUJI-683） */}
                    {!cell.c && <div data-testid="no-machine-char" style={{ fontSize: 13, color: '#8a7a66' }}>机器没定出字，请看图从下面选或写</div>}
                    {cell.glyphOcr1 && (
                        <div data-testid="glyph-ocr1" style={{ fontSize: 13, color: '#6b5a48' }}>
                            单字识别首位：<span style={{ fontSize: 20, fontFamily: ZI_FONT, color: '#1c1917' }}><Zi c={cell.glyphOcr1.c} /></span>
                            （把握 {cell.glyphOcr1.s.toFixed(2)}）{cell.glyphOcr1.s < 0.5 && <span data-testid="glyph-ocr1-low" style={{ ...CHIP, background: '#fdebd3', color: '#8a3d06', marginLeft: 4 }}>低</span>}
                        </div>
                    )}
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                        {top.map((cd, i) => <CandButton key={cd.c} cd={cd} word={candSourceWord(cd, cell)} busy={busy} hotkey={String(i + 1)} picked={isPicked(cd.c)} onPick={c => pickChar(c, { src: 'cand', rank: i + 1 })} />)}
                        {showMore && more.map((cd, i) => <CandButton key={cd.c} cd={cd} word={candSourceWord(cd, cell)} busy={busy} hotkey={top.length + i + 1 <= 9 ? String(top.length + i + 1) : undefined} picked={isPicked(cd.c)} onPick={c => pickChar(c, { src: 'cand', rank: top.length + i + 1 })} />)}
                        {more.length > 0 && (
                            <button type="button" onClick={() => setShowMore(v => !v)} aria-expanded={showMore} className={BTN_CLASS}
                                style={{ minWidth: 58, height: 62, border: '1px dashed #cdbfa6', borderRadius: 8, background: 'transparent', fontSize: 13, color: '#6b5a48', cursor: 'pointer' }}>{showMore ? '收起' : `还有 ${more.length} 个`}</button>
                        )}
                        {!hard && cell.c && !top.some(cd => cd.c === cell.c) && !more.some(cd => cd.c === cell.c) && (
                            <button type="button" disabled={busy} aria-label={canShow(cell.c) ? cell.c : `选「${cell.c}」`} onClick={() => pickChar(cell.c!, { src: 'machine' })} className={BTN_CLASS} style={candStyle(isPicked(cell.c), busy)}>
                                <span style={{ fontSize: 30, lineHeight: '36px' }}><Zi c={cell.c} /></span><small style={{ fontSize: 11, lineHeight: '14px', color: '#78716c' }}>现字</small>
                            </button>
                        )}
                        <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center', marginLeft: 4 }}>
                            <input value={custom} onChange={e => setCustom(e.target.value)} placeholder={segDefect ? '看书影写字' : '另写一字'} aria-label="另写一字"
                                style={{ width: 96, height: 40, boxSizing: 'border-box', fontSize: 14, padding: '0 10px', border: '1px solid #cdbfa6', borderRadius: 8, background: '#fff' }} />
                            <button type="button" disabled={busy || [...custom].length !== 1} onClick={() => pickChar(custom, { src: 'custom' })} className={BTN_CLASS}
                                style={{ ...btnStyle('primary', false, busy || [...custom].length !== 1), height: 40, borderRadius: 8 }}>{kind === 'char' ? '提交这个字' : '选这个字'}</button>
                        </span>
                    </div>
                    {kind === 'cut' && <div data-testid="cut-hint" style={{ fontSize: 12, color: '#8a3d06' }}>提示：字外的框线（八角书名框、边栏、虚线）不算切坏；图上的字是完整的，就选「正常字符」。</div>}
                    {kind !== 'char' && shownChar && <div data-testid="kind-draft" style={{ fontSize: 13, color: '#44403c' }}>已选：{FLAG_OPTS.find(o => o.choice === kind)?.label} ＋ 字「{zis(shownChar)}」，点「确认提交」才交</div>}
                    {preCand && !done && (
                        <div data-testid="preselect" style={{ fontSize: 13 }}>
                            以前有人判为「{zis(preCand)}」，后来切字有变动，请看图再确认
                            <button type="button" disabled={busy} onClick={() => pickChar(preCand, { src: 'preselect' })} className={BTN_CLASS} style={{ ...btnStyle('small', false, busy), marginLeft: 8 }}>是「{zis(preCand)}」</button>
                        </div>
                    )}
                    <Evidence cell={cell} />
                </div>
            </div>
            {!hard && cell.grp && <CharRow testId="grp-row" label="同组字（形近一组，不预选）" chars={cell.grp.m} busy={busy} picked={shownChar} onPick={pickChar} />}
            {cell.dout && <CharRow testId="dout-row" label="AI 文意（候选外，不预选）" chars={cell.dout} busy={busy} picked={shownChar} onPick={pickChar} />}
            {!hard && !cell.cands && cell.alt && cell.alt.length > 0 && <AltGrid alt={cell.alt} busy={busy} picked={shownChar} onPick={pickChar} />}
            {/* 底部一排：正常字／不是正常字的几种（单选，样子是小圆角按钮）＋备注；备注一输入就另起一行（用户 11-27） */}
            <fieldset data-testid="kind-group" style={{ margin: 0, padding: '8px 0 0', border: 0, borderTop: '1px dashed #e3d8c4', display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                <legend style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>这一格是</legend>
                {kindOptsOf(cell).map((o, i) => (
                    <React.Fragment key={o.choice}>
                        {i === 1 && <span aria-hidden style={{ fontSize: 12, color: '#8a7a66', margin: '0 2px 0 6px' }}>不是正常字</span>}
                        <label title={o.title} style={pillStyle(kind === o.choice, busy)}>
                            <input type="radio" name={`kind-${cell.a}`} value={o.choice} checked={kind === o.choice} disabled={busy} data-hotkey={o.key}
                                onChange={() => setKind(o.choice)} style={{ position: 'absolute', opacity: 0, width: 1, height: 1, margin: 0 }} />
                            {o.label}
                        </label>
                    </React.Fragment>
                ))}
                <textarea value={note} onChange={e => setNote(e.target.value.slice(0, 500))} maxLength={500} aria-label="备注" rows={1}
                    onFocus={() => setNoteOpen(true)} onBlur={() => setNoteOpen(false)}
                    placeholder={kind === 'unrec' ? '备注（选填）：写出部件，如「左王右旦」' : kind === 'figure' ? '备注（选填）：图形说明' : '备注（选填）'}
                    style={noteWide
                        ? { flex: '1 0 100%', boxSizing: 'border-box', minHeight: 56, fontSize: 13, lineHeight: '20px', padding: '6px 10px', border: '1px solid #cdbfa6', borderRadius: 8, background: '#fff', resize: 'vertical', fontFamily: 'inherit' }
                        : { flex: '1 1 140px', minWidth: 120, boxSizing: 'border-box', height: 28, fontSize: 12, lineHeight: '18px', padding: '4px 12px', border: '1px solid #e3d8c4', borderRadius: 14, background: '#fff', resize: 'none', overflow: 'hidden', fontFamily: 'inherit' }} />
                {/* 交过之后改备注：照原来的字和选项再交一次（用户 10-21：备注永远可以填、可以交） */}
                {done && note.trim() !== (sentNote ?? '') && (
                    <button type="button" disabled={busy} onClick={() => go(doneFlag ?? 'char', doneChar, doneChar ? lastPick.current : undefined)} className={BTN_CLASS}
                        style={{ ...btnStyle('small', false, busy), height: 28, borderRadius: 14 }}>{sentNote === null ? '提交备注' : '更新备注'}</button>
                )}
                {kind !== 'char' && (
                    <button type="button" data-testid="kind-confirm" disabled={busy} onClick={confirmKind} className={BTN_CLASS}
                        style={{ ...btnStyle('primary', false, busy), height: 28, borderRadius: 14, marginLeft: 'auto' }}>确认提交</button>
                )}
            </fieldset>
            {(err || failedErr) && <div role="alert" data-testid="cell-error" style={{ color: '#c33' }}>{err ?? `刚才这一格没交上，已恢复为待审，请再点一次：${failedErr}`}</div>}
            {extra}
        </li>
    );
}

const QUICK_PAGE = 30;

/**
 * 快速确认（用户 2026-10-24）：机器把握较大的格按类排成小图网格，一格一图一字。
 * 缺省都按小字确认；拿不准的点一下格子标「存疑」，确认时存疑的挪到下面逐格细看。
 */
function QuickReview({ groups, cropOf, onConfirm }: {
    groups: { key: string; name: string; hint: string; items: { cell: PendingCell; char: string }[] }[];
    /** 这格的原页图地址与坐标（书影还没取到或没有坐标给 null） */
    cropOf: (cell: PendingCell) => { src: string; crop: { box: [number, number, number, number]; canvasWidth: number; estimated?: boolean } } | null;
    /** 逐格提交 ok，存疑的挪走；返回出错文案（已交的照样算） */
    onConfirm: (ok: { cell: PendingCell; char: string }[], doubt: string[], onProgress: (n: number) => void) => Promise<string | null>;
}) {
    const [gk, setGk] = useState<string | null>(null);
    const [doubt, setDoubt] = useState<Set<string>>(new Set());
    const [busy, setBusy] = useState(false);
    const [prog, setProg] = useState(0);
    const [err, setErr] = useState<string | null>(null);
    const live = groups.filter(g => g.items.length > 0);
    if (!live.length) return null;
    const g = live.find(x => x.key === gk) ?? live[0];
    const page = g.items.slice(0, QUICK_PAGE);
    const okItems = page.filter(it => !doubt.has(it.cell.a));
    const doubtHere = page.filter(it => doubt.has(it.cell.a)).map(it => it.cell.a);
    const toggle = (a: string) => setDoubt(prev => { const n = new Set(prev); if (n.has(a)) n.delete(a); else n.add(a); return n; });
    const confirm = async () => {
        setBusy(true);
        setErr(null);
        setProg(0);
        const e = await onConfirm(okItems, doubtHere, setProg);
        setBusy(false);
        if (e) setErr(e);
        setDoubt(new Set());
    };
    return (
        <section data-testid="quick-review" style={{ border: '1px solid #e2d6bf', borderRadius: 8, padding: 12, marginBottom: 16, background: '#fffdf7' }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
                <b style={{ fontSize: 16 }}>快速确认</b>
                <span style={{ fontSize: 12, color: '#666' }}>每格下面的小字是建议的字。都对就点「确认」；觉得不对或拿不准的，点一下那格标「存疑」，它会挪到下面逐格细看。刻的是图形（圈、点、符号）不是字的，也标「存疑」，到下面那格选「符号、篆字等」。</span>
            </div>
            {live.length > 1 && (
                <div data-testid="quick-groups" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                    {live.map(x => (
                        <button key={x.key} type="button" aria-pressed={x.key === g.key} disabled={busy} onClick={() => { setGk(x.key); setDoubt(new Set()); }}
                            className={BTN_CLASS} style={btnStyle('small', x.key === g.key, busy)}>{x.name} {x.items.length}</button>
                    ))}
                </div>
            )}
            <div style={{ fontSize: 12, color: '#7a3b1d', marginTop: 6 }}>{g.name}：{g.hint}（本类还有 {g.items.length} 格{g.items.length > QUICK_PAGE ? `，每次 ${QUICK_PAGE} 格` : ''}）</div>
            <ul data-testid="quick-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(76px, 1fr))', gap: 6, padding: 0, margin: '8px 0' }}>
                {page.map(({ cell, char }) => {
                    const on = doubt.has(cell.a);
                    const cr = cropOf(cell);
                    return (
                        <li data-no-convert="" key={cell.a} style={{ listStyle: 'none' }}>
                            <button type="button" data-testid="quick-tile" aria-pressed={on} disabled={busy} onClick={() => toggle(cell.a)}
                                title={`${cellPlace(cell.a)}：建议「${shownZi(char)}」${on ? '（已标存疑，再点取消）' : '（点一下标存疑）'}`}
                                style={{ width: '100%', padding: 3, borderRadius: 6, cursor: busy ? 'default' : 'pointer', position: 'relative',
                                    border: on ? '2px solid #d33' : '1px solid #ddd', background: on ? '#fdecec' : '#fff', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                                {cr
                                    ? <CellCrop src={cr.src} crop={cr.crop} estimated={cr.crop.estimated} size={64} />
                                    : <span style={{ width: 67, height: 67, fontSize: 11, color: '#999', display: 'flex', alignItems: 'center' }}>没有图</span>}
                                <span style={{ fontSize: 22, lineHeight: 1.2, color: on ? '#c33' : '#222' }}><Zi c={char} /></span>
                                {on && <small style={{ position: 'absolute', top: 2, right: 2, fontSize: 10, lineHeight: 1.4, padding: '0 3px', borderRadius: 3, color: '#fff', background: '#d33' }}>存疑</small>}
                            </button>
                        </li>
                    );
                })}
            </ul>
            <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                <button type="button" data-testid="quick-confirm" disabled={busy || (!okItems.length && !doubtHere.length)} onClick={confirm} className={BTN_CLASS}
                    style={btnStyle('primary', false, busy || (!okItems.length && !doubtHere.length))}>
                    {okItems.length ? `确认这 ${okItems.length} 格` : '把存疑的挪去细看'}{okItems.length && doubtHere.length ? `，${doubtHere.length} 格存疑挪去细看` : ''}
                </button>
                {busy && <span style={{ fontSize: 12, color: '#666' }}>正在提交 {prog} / {okItems.length}</span>}
                {err && <span role="alert" style={{ fontSize: 12, color: '#c33' }}>{err}</span>}
            </div>
        </section>
    );
}

const GROUP_PAGE = 40;
const flaggedCell = (c: PendingCell): boolean => cellNoteHint(c).flag;
/** 整簇点选可撤销的分钟数：下游 land-web 对 via=pair 的票按点选时刻缓 60 分钟才落书文，网页留 5 分钟余量，55 分钟后收起撤销按钮（GM4 12-24）；说明再留 PAIR_NOTE_H 小时 */
const PAIR_UNDO_MIN = 55;
const PAIR_NOTE_H = 6;
/** 同字归并的组按钮最多先摆几个 */
const CHIP_SHOW = 14;

/**
 * 同字归并（Sheldon 12-22：待审页加批量确认）：建议是同一个字的格排成一组，一格一张裁图；
 * 不是这个字的点一下「剔除」，剩下的一次确认。确认后每格各记一票（和逐格点那个字一样），只是一次发出。
 * 剔除的格不动，仍在下面逐格细看。一组一次最多 GROUP_PAGE 格，确认完接着下一批。
 */
function SameCharReview({ groups, cropOf, onConfirm, view = false }: {
    groups: (SameCharGroup & { key?: string; vol?: string })[];
    cropOf: (cell: PendingCell) => { src: string; crop: { box: [number, number, number, number]; canvasWidth: number; estimated?: boolean } } | null;
    /** 交这批（乐观，立刻返回）；返回交不了的格数 */
    onConfirm: (items: { cell: PendingCell; char: string }[], meta?: { grp: string; shown: string[]; via: 'group' }) => number;
    /** 同字逐图确认组（KX 12-24）：备注摆在每张图下，格更大，标题不同；其余同同字归并 */
    view?: boolean;
}) {
    const [gc, setGc] = useState<string | null>(null);
    const [out, setOut] = useState<Set<string>>(new Set());      // 本批剔除的格
    const [passed, setPassed] = useState<Set<string>>(new Set());   // 已剔除过、不再进归并的格（留在下面逐格看）
    const [err, setErr] = useState<string | null>(null);
    const [allChips, setAllChips] = useState(false);
    const [ready, setReady] = useState<Set<string>>(new Set());   // 逐图确认组：裁图已画好的格；没图、还在载入的格不算、不被确认
    const [noImg, setNoImg] = useState<Set<string>>(new Set());
    const [back, setBack] = useState<Set<string>>(new Set());     // 逐图确认组：备注提示可能是别的字、本来默认剔除，读者看过图后又点回来的格
    const [other, setOther] = useState('');                       // 逐图确认组：「都是别的字」填的字
    // 逐图确认组：备注提示别的字的格（默认剔除）与没提示的格各算一堆，两堆里至少一堆有 2 格才成组（默认剔除后只剩 1 格的不成组，KX 12-24）
    const bucketOk = (items: PendingCell[]) => items.filter(c => flaggedCell(c)).length >= 2 || items.filter(c => !flaggedCell(c)).length >= 2;
    const live = groups.map(g => ({ ...g, items: g.items.filter(c => !passed.has(c.a)) })).filter(g => (view ? bucketOk(g.items) && g.items.length >= 2 : g.items.length >= 2));
    if (!live.length) return null;
    const gid = (x: { char: string; key?: string }) => x.key ?? x.char;
    const g = live.find(x => gid(x) === gc) ?? live[0];
    // 组太多时只摆前 CHIP_SHOW 个（格多的在前），其余折起来；选中的组始终摆出来
    const chips = allChips || live.length <= CHIP_SHOW ? live : live.filter((x, i) => i < CHIP_SHOW || gid(x) === gid(g));
    const page = g.items.slice(0, GROUP_PAGE);
    // 逐图确认组：备注写了「文意读作」「图上像」「看图像」「原图是」「不符」之类、提示图上可能是别的字的格，默认剔除（读者看过图再点回来）
    const isOut = (c: PendingCell) => out.has(c.a) || (view && flaggedCell(c) && !back.has(c.a));
    const okItems = page.filter(c => !isOut(c) && (!view || ready.has(c.a)));
    const waiting = view ? page.filter(c => !isOut(c) && !ready.has(c.a) && !noImg.has(c.a)).length : 0;
    const outCount = page.filter(isOut).length;
    // 「都是別的字」作用于备注提示别的字、默认剔除且没被读者另行剔除的格；按备注里指的那个字分堆（上组：5 格像「去」、1 格像「土」不能混成一堆），
    // 备注没指出字的格单独一堆，由读者自己填字（KX 12-24）
    const pool = view ? page.filter(c => flaggedCell(c) && !back.has(c.a) && !out.has(c.a)) : [];
    const altBuckets = new Map<string, PendingCell[]>();
    const freeItems: PendingCell[] = [];
    for (const c of pool) { const alt = cellNoteHint(c).alt; if (alt && alt !== g.char) altBuckets.set(alt, [...(altBuckets.get(alt) ?? []), c]); else freeItems.push(c); }
    const readyOf = (items: PendingCell[]) => items.filter(c => ready.has(c.a));
    const stillLoading = (items: PendingCell[]) => items.some(c => !ready.has(c.a) && !noImg.has(c.a));
    const toggle = (cell: PendingCell) => {
        const a = cell.a;
        if (isOut(cell)) { setOut(prev => { const n = new Set(prev); n.delete(a); return n; }); setBack(prev => new Set(prev).add(a)); }
        else { setOut(prev => new Set(prev).add(a)); setBack(prev => { const n = new Set(prev); n.delete(a); return n; }); }
    };
    const resetPick = () => { setOut(new Set()); setBack(new Set()); setOther(''); };
    const otherTrim = other.trim();
    const otherCh = [...otherTrim].length === 1 ? otherTrim : '';
    const otherTooLong = [...otherTrim].length > 1;
    // 同字归并（!view）：从当前待确认格的候选字／机器字中提取常见异形候选（至少半数格出现，最多 3 个），一键切换目标字
    const altSuggestions = (() => {
        if (view || !okItems.length) return [];
        const cnt = new Map<string, number>();
        for (const c of okItems) {
            const seen = new Set<string>();
            if (c.c && c.c !== g.char) seen.add(c.c);
            const { top, more } = shownCandidates(c);
            for (const x of [...top, ...more].slice(0, 4)) {
                if (x?.c && x.c !== g.char) seen.add(x.c);
            }
            for (const ch of seen) cnt.set(ch, (cnt.get(ch) ?? 0) + 1);
        }
        const minHits = Math.max(1, Math.ceil(okItems.length / 2));
        return [...cnt.entries()]
            .filter(([, n]) => n >= minHits)
            .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
            .slice(0, 3)
            .map(([ch]) => ch);
    })();
    const targetCh = !view && otherCh ? otherCh : g.char;
    const confirm = (char: string = targetCh, items: PendingCell[] = okItems) => {
        const rejected = onConfirm(items.map(cell => ({ cell, char })), view ? { grp: `${g.char}${g.char}`, shown: page.map(c => rawA(c.a)), via: 'group' } : undefined);
        setErr(rejected ? `有 ${rejected} 格交不了（缺條目編號或字格編號衝突），已留在下面逐格處理` : null);
        setPassed(prev => new Set([...prev, ...page.filter(c => (view ? out.has(c.a) : isOut(c)) && !items.includes(c) || noImg.has(c.a)).map(c => c.a)]));
        resetPick();
    };
    return (
        <section data-testid={view ? 'view-char-review' : 'same-char-review'} style={{ border: '1px solid #e2d6bf', borderRadius: 8, padding: 12, marginBottom: 16, background: '#fffdf7' }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
                <b style={{ fontSize: 16 }}>{view ? '同字逐圖確認' : '同字歸並'}</b>
                <span style={{ fontSize: 12, color: '#666' }}>{view
                    ? '現字就是識別首位、但有備註或證據不全的格，同一冊同一個字排在一起。請逐張看圖（備註在圖下），不是這個字的點一下剔除，其餘整組確認一次；備註提示「文意讀作」「圖上像」之類可能是別的字的格默認剔除。備註指出是別的字的格按那個字分開，各有一個按鈕；備註沒指出字的格可自己填字。不想算進去的格先點一下剔除。剔除的格留在下面逐格細看。'
                    : '建議是同一個字的格排在一起。對著圖看一遍，不是這個字的點一下剔除，其餘一次確認；若整批都是另一個字，可選候補字或自己填字後一起確認。'}</span>
            </div>
            <div data-testid={view ? 'view-char-groups' : 'same-char-groups'} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                {chips.map(x => (
                    <button key={gid(x)} type="button" aria-pressed={gid(x) === gid(g)} onClick={() => { setGc(gid(x)); resetPick(); setErr(null); }}
                        className={BTN_CLASS} style={btnStyle('small', gid(x) === gid(g))}>
                        <span data-no-convert="" style={{ fontFamily: ZI_FONT, fontSize: 16 }}><Zi c={x.char} /></span> {x.items.length}{view && x.vol ? <small style={{ color: '#8a7a66' }}> {x.vol}</small> : null}
                    </button>
                ))}
                {live.length > CHIP_SHOW && (
                    <button type="button" data-testid={view ? 'view-char-more' : 'same-char-more'} aria-expanded={allChips} onClick={() => setAllChips(v => !v)} className={BTN_CLASS} style={{ ...btnStyle('small'), borderStyle: 'dashed' }}>
                        {allChips ? '收起' : `還有 ${live.length - chips.length} 組（每組不多）`}
                    </button>
                )}
            </div>
            <div style={{ fontSize: 12, color: '#7a3b1d', marginTop: 6 }}>
                {view ? '現字' : '建議'}為「<span data-no-convert="" style={{ fontFamily: ZI_FONT }}>{zis(g.char)}</span>」的格共 {g.items.length} 個{g.items.length > GROUP_PAGE ? `，每次 ${GROUP_PAGE} 格` : ''}
                {GROUP_CHARS.has(g.char) && <span data-testid="same-char-near" style={{ color: '#b23b1d' }}>　這個字有形近字或異體字，請逐格看圖，不是的務必剔除</span>}
            </div>
            <ul data-testid={view ? 'view-char-grid' : 'same-char-grid'} style={{ display: 'grid', gridTemplateColumns: `repeat(auto-fill, minmax(${view ? 120 : 76}px, 1fr))`, gap: 6, padding: 0, margin: '8px 0' }}>
                {page.map(cell => {
                    const on = isOut(cell);
                    const cr = cropOf(cell);
                    return (
                        <li key={cell.a} data-no-convert="" style={{ listStyle: 'none' }}>
                            <button type="button" data-testid={view ? 'view-char-tile' : 'same-char-tile'} aria-pressed={on} onClick={() => toggle(cell)}
                                title={`${cellPlace(cell.a)}${on ? (view && flaggedCell(cell) && !out.has(cell.a) ? '（備註提示可能是別的字，已默認剔除；看過圖確認是這個字再點一下收回）' : '（已剔除，再點取消）') : '（點一下剔除）'}`}
                                style={{ width: '100%', padding: 3, borderRadius: 6, cursor: 'pointer', position: 'relative',
                                    border: on ? '2px solid #d33' : '1px solid #ddd', background: on ? '#fdecec' : '#fff', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                                {cr
                                    ? <CellCrop src={cr.src} crop={cr.crop} estimated={cr.crop.estimated} size={view ? 96 : 64}
                                        {...(view ? { onResult: (ok: boolean) => (ok ? setReady : setNoImg)(prev => (prev.has(cell.a) ? prev : new Set(prev).add(cell.a))) } : {})} />
                                    : <span style={{ width: 67, height: 67, fontSize: 11, color: '#999', display: 'flex', alignItems: 'center' }}>沒有圖</span>}
                                <span style={{ fontSize: 10, lineHeight: 1.4, color: on ? '#c33' : '#8a7a66' }}>{rawA(cell.a)}</span>
                                {view && cell.note && <span data-testid="view-char-note" style={{ fontSize: 11, lineHeight: 1.4, color: '#7a3b1d', textAlign: 'left', wordBreak: 'break-all', maxHeight: '6.4em', overflow: 'hidden' }}>{cell.note}</span>}
                                {on && <small style={{ position: 'absolute', top: 2, right: 2, fontSize: 10, lineHeight: 1.4, padding: '0 3px', borderRadius: 3, color: '#fff', background: '#d33' }}>{view && flaggedCell(cell) && !out.has(cell.a) ? '默認剔除' : '剔除'}</small>}
                            </button>
                        </li>
                    );
                })}
            </ul>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <button type="button" data-testid={view ? 'view-char-confirm' : 'same-char-confirm'} disabled={!okItems.length || waiting > 0 || (!view && otherTooLong)} onClick={() => confirm()} className={BTN_CLASS} style={btnStyle('primary', false, !okItems.length || waiting > 0 || (!view && otherTooLong))}>
                    {okItems.length ? <>確認這 {okItems.length} 格都是「<span data-no-convert="" style={{ fontFamily: ZI_FONT }}>{zis(targetCh)}</span>」{outCount ? `，${outCount} 格剔除` : ''}</> : '這批全剔除了，點上面的格可以取消剔除'}
                </button>
                {!view && okItems.length > 0 && (
                    <span data-testid="same-char-other" style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 12, color: '#666' }}>或改為：</span>
                        {altSuggestions.map(ch => (
                            <button key={ch} type="button" data-testid="same-char-alt-chip" data-char={ch} aria-pressed={otherCh === ch}
                                onClick={() => setOther(otherCh === ch ? '' : ch)} className={BTN_CLASS} style={btnStyle('small', otherCh === ch)}>
                                <span data-no-convert="" style={{ fontFamily: ZI_FONT, fontSize: 15 }}>{zis(ch)}</span>
                            </button>
                        ))}
                        <input data-testid="same-char-other-input" value={other} onChange={e => setOther(e.target.value)} maxLength={4}
                            placeholder={altSuggestions[0] ? `如 ${altSuggestions[0]}` : '其他字'} aria-label="改為其他字"
                            style={{ width: 68, padding: '2px 6px', border: otherTooLong ? '1px solid #c33' : '1px solid #ccc', borderRadius: 4, fontFamily: ZI_FONT, fontSize: 16 }} />
                        {otherCh && otherCh !== g.char && (
                            <button type="button" data-testid="same-char-other-reset" onClick={() => setOther('')} className={BTN_CLASS} style={btnStyle('small')}>
                                改回「<span data-no-convert="" style={{ fontFamily: ZI_FONT }}>{zis(g.char)}</span>」
                            </button>
                        )}
                        {otherTooLong && <span data-testid="same-char-other-warn" style={{ fontSize: 12, color: '#c33' }}>請填單個字</span>}
                    </span>
                )}
                {!okItems.length && <button type="button" data-testid={view ? 'view-char-skip' : 'same-char-skip'} onClick={() => { setPassed(prev => new Set([...prev, ...page.map(c => c.a)])); resetPick(); }} className={BTN_CLASS} style={btnStyle('small')}>這批都留給逐格細看</button>}
                {view && altBuckets.size > 0 && (
                    <span data-testid="view-char-other" style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 12, color: '#666' }}>備註指出是別的字：</span>
                        {[...altBuckets.entries()].map(([alt, items]) => {
                            const dis = !readyOf(items).length || stillLoading(items);
                            return (
                                <button key={alt} type="button" data-testid="view-char-other-confirm" data-alt={alt} disabled={dis} onClick={() => confirm(alt, readyOf(items))} className={BTN_CLASS} style={btnStyle('small', false, dis)}>
                                    {`這 ${items.length} 格（默認剔除的）都是「`}<span data-no-convert="">{zis(alt)}</span>」
                                </button>
                            );
                        })}
                    </span>
                )}
                {view && freeItems.length > 0 && (
                    <span data-testid="view-char-free" style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                        <span style={{ fontSize: 12, color: '#666' }}>{`${freeItems.length} 格備註沒指出是哪個字，若看圖都是同一個字：`}</span>
                        <input data-testid="view-char-other-input" value={other} onChange={e => setOther(e.target.value)} maxLength={4} placeholder="填一個字" aria-label="都是別的字"
                            style={{ width: 64, padding: '2px 6px', border: '1px solid #ccc', borderRadius: 4, fontFamily: ZI_FONT, fontSize: 16 }} />
                        <button type="button" data-testid="view-char-free-confirm" disabled={!readyOf(freeItems).length || stillLoading(freeItems) || !otherCh} onClick={() => confirm(otherCh, readyOf(freeItems))} className={BTN_CLASS}
                            style={btnStyle('small', false, !readyOf(freeItems).length || stillLoading(freeItems) || !otherCh)}>
                            {otherCh ? <>{`這 ${freeItems.length} 格都是「`}<span data-no-convert="">{zis(otherCh)}</span>」</> : '填字後確認'}
                        </button>
                    </span>
                )}
                {view && (waiting > 0 || noImg.size > 0) && <span data-testid="view-char-pending" style={{ fontSize: 12, color: '#8a7a66' }}>{waiting > 0 ? `${waiting} 格的圖還在載入，載入好才能確認。` : ''}{noImg.size > 0 ? '沒有圖的格不會被確認，留在下面逐格處理。' : ''}</span>}
                {err && <span role="alert" style={{ fontSize: 12, color: '#c33' }}>{err}</span>}
            </div>
        </section>
    );
}

/**
 * 字对整簇（Sheldon 12-24 两次提出：审字时要能一下把整簇都选了）：同一对（图上要认的字 X、书文现在的字 Y）的格排成一簇，
 * 全部格图摊开，不对的点一下剔除，剩下的一次确认成 X，或一次确认成 Y（书文不改）。确认后每格各记一票（via=pair，带簇键与当时展示的格），
 * 和逐格点那个字一样落库；剔除的格留在下面逐格看。一次最多 GROUP_PAGE 格，确认完接着下一批。
 */
function PairReview({ groups, cropOf, onConfirm }: {
    groups: PairGroup[];
    cropOf: (cell: PendingCell) => { src: string; crop: { box: [number, number, number, number]; canvasWidth: number; estimated?: boolean } } | null;
    onConfirm: (items: { cell: PendingCell; char: string }[], meta: { grp: string; shown: string[] }) => number;
}) {
    const [gk, setGk] = useState<string | null>(null);
    const [out, setOut] = useState<Set<string>>(new Set());
    const [passed, setPassed] = useState<Set<string>>(new Set());
    const [err, setErr] = useState<string | null>(null);
    const [ready, setReady] = useState<Set<string>>(new Set());   // 裁图已画好的格；没图、还在载入的格不算进「這 N 格」
    const [noImg, setNoImg] = useState<Set<string>>(new Set());
    const live = groups.map(g => ({ ...g, items: g.items.filter(c => !passed.has(c.a)) })).filter(g => g.items.length >= 2);
    if (!live.length) return null;
    const idOf = (x: PairGroup) => `${x.key}${x.no ? `#${x.no}` : ''}`;
    const g = live.find(x => idOf(x) === gk) ?? live[0];
    const page = g.items.slice(0, GROUP_PAGE);
    const okItems = page.filter(c => !out.has(c.a) && ready.has(c.a));
    const waiting = page.filter(c => !out.has(c.a) && !ready.has(c.a) && !noImg.has(c.a)).length;
    const toggle = (a: string) => setOut(prev => { const n = new Set(prev); if (n.has(a)) n.delete(a); else n.add(a); return n; });
    const confirm = (char: string) => {
        const rejected = onConfirm(okItems.map(cell => ({ cell, char })), { grp: g.key, shown: page.map(c => rawA(c.a)) });
        setErr(rejected ? `有 ${rejected} 格交不了（缺條目編號或字格編號衝突），已留在下面逐格處理` : null);
        setPassed(prev => new Set([...prev, ...page.filter(c => out.has(c.a) || noImg.has(c.a)).map(c => c.a)]));
        setOut(new Set());
    };
    const Z = ({ c }: { c: string }) => <span data-no-convert="" style={{ fontFamily: ZI_FONT }}>{zis(c)}</span>;
    return (
        <section data-testid="pair-review" style={{ border: '1px solid #d9c7a6', borderRadius: 8, padding: 12, marginBottom: 16, background: '#fff9ec' }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
                <b style={{ fontSize: 16 }}>異體字整簇</b>
                <span style={{ fontSize: 12, color: '#666' }}>同一對字的格排在一起。對著圖看一遍，不是這一對的點一下剔除，其餘一次確認成其中一個字；剔除的格留在下面逐格細看。</span>
            </div>
            <div data-testid="pair-groups" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                {live.map(x => (
                    <button key={idOf(x)} type="button" aria-pressed={idOf(x) === idOf(g)} onClick={() => { setGk(idOf(x)); setOut(new Set()); setErr(null); }}
                        className={BTN_CLASS} style={btnStyle('small', idOf(x) === idOf(g))}>
                        <span data-no-convert="" style={{ fontFamily: ZI_FONT, fontSize: 16 }}><Zi c={x.ask} />／<Zi c={x.cur} /></span> {x.items.length}
                    </button>
                ))}
            </div>
            <div data-testid="pair-head" style={{ fontSize: 13, color: '#7a3b1d', marginTop: 6 }}>
                圖上是「<Z c={g.ask} />」還是「<Z c={g.cur} />」？{g.opts ? '' : <>（書文現為「<Z c={g.cur} />」）</>}共 {g.items.length} 格{g.items.length > GROUP_PAGE ? `，每次 ${GROUP_PAGE} 格` : ''}。這一簇可能混著兩種刻形，請逐圖看過。
            </div>
            <ul data-testid="pair-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(76px, 1fr))', gap: 6, padding: 0, margin: '8px 0' }}>
                {page.map(cell => {
                    const on = out.has(cell.a);
                    const cr = cropOf(cell);
                    const bad = noImg.has(cell.a);
                    return (
                        <li key={cell.a} style={{ listStyle: 'none' }}>
                            <button type="button" data-testid="pair-tile" aria-pressed={on} onClick={() => toggle(cell.a)}
                                title={`${cellPlace(cell.a)}${on ? '（已剔除，再點取消）' : '（點一下剔除）'}`}
                                style={{ width: '100%', padding: 3, borderRadius: 6, cursor: 'pointer', position: 'relative',
                                    border: on ? '2px solid #d33' : '1px solid #ddd', background: on ? '#fdecec' : '#fff', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                                {cr
                                    ? <CellCrop src={cr.src} crop={cr.crop} estimated={cr.crop.estimated} size={64}
                                        onResult={ok => (ok ? setReady : setNoImg)(prev => (prev.has(cell.a) ? prev : new Set(prev).add(cell.a)))} />
                                    : <span style={{ width: 67, height: 67, fontSize: 11, color: '#999', display: 'flex', alignItems: 'center' }}>沒有圖</span>}
                                <span style={{ fontSize: 10, lineHeight: 1.4, color: on ? '#c33' : '#8a7a66' }}>{rawA(cell.a)}</span>
                                {bad && <small style={{ position: 'absolute', top: 2, right: 2, fontSize: 10, lineHeight: 1.4, padding: '0 3px', borderRadius: 3, color: '#fff', background: '#999' }}>無圖</small>}
                                {on && <small style={{ position: 'absolute', top: 2, right: 2, fontSize: 10, lineHeight: 1.4, padding: '0 3px', borderRadius: 3, color: '#fff', background: '#d33' }}>剔除</small>}
                            </button>
                        </li>
                    );
                })}
            </ul>
            <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                <button type="button" data-testid="pair-confirm-ask" disabled={!okItems.length} onClick={() => confirm(g.ask)} className={BTN_CLASS} style={btnStyle('primary', false, !okItems.length)}>
                    {okItems.length ? <>{`這 ${okItems.length} 格都是「`}<Z c={g.ask} />」{out.size ? `，${out.size} 格剔除` : ''}</> : '這批全剔除了，點上面的格可以取消剔除'}
                </button>
                <button type="button" data-testid="pair-confirm-cur" disabled={!okItems.length} onClick={() => confirm(g.cur)} className={BTN_CLASS} style={btnStyle('small', false, !okItems.length)}>
                    {`這 ${okItems.length} 格都是「`}<Z c={g.cur} />」{g.opts ? '' : '（書文不改）'}
                </button>
                {!okItems.length && <button type="button" data-testid="pair-skip" onClick={() => { setPassed(prev => new Set([...prev, ...page.map(c => c.a)])); setOut(new Set()); }} className={BTN_CLASS} style={btnStyle('small')}>這批都留給逐格看</button>}
                {(waiting > 0 || noImg.size > 0) && <span data-testid="pair-pending" style={{ fontSize: 12, color: '#8a7a66' }}>{waiting > 0 ? `${waiting} 格的圖還在載入，載入好才會算進去。` : ''}{noImg.size > 0 ? `沒有圖的格不會被確認（${noImg.size} 格），留在下面逐格處理。` : ''}</span>}
                {err && <span role="alert" style={{ fontSize: 12, color: '#c33' }}>{err}</span>}
            </div>
        </section>
    );
}

interface StackMember {
    cell: PendingCell;
    crop: CellRowProps['crop'];
    imageUrl: string | null;
    done?: string;
    failedErr?: string;
}

/**
 * 叠格卡（char v0.8，圈十五＝27:7:5.1 十、27:7:5.2 五）：同一格号里上下叠着几个字，每个字是各自的待审条目；
 * 并成一张卡，一个输入框自上而下一次写完（十五），自动拆成 .1／.2 两票，每票仍是单字、各走各的条目。
 * 拆不干净（数目不对）不让交；想一个一个看，点「分开审」退回逐格卡。
 */
function StackRow({ members, onSubmit, selected, onSelect, onSplit }: {
    members: StackMember[];
    onSubmit: CellRowProps['onSubmit'];
    selected: boolean;
    onSelect: (a: string) => void;
    onSplit: () => void;
}) {
    const n = members.length;
    const first = members[0].cell;
    const baseKey = parseStackKey(first.a)!.base;
    const [text, setText] = useState('');
    const [note, setNote] = useState('');
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState<string | null>(null);
    const parsed = useMemo(() => parseStackInput(text, n), [text, n]);
    const allDone = members.every(m => !!m.done);
    const doneText = members.map(m => parseDone(m.done).char ?? '？').join('');
    const failed = members.map(m => m.failedErr).find(Boolean);
    const submit = async () => {
        if (!parsed.chars || busy) return;
        setBusy(true);
        setErr(null);
        // 按序号逐个交：每一票都是普通的单字票（choice=char），服务端与落地不用懂叠格；全部交完才跳下一张
        for (let i = 0; i < n; i++) {
            const e = await onSubmit(members[i].cell, 'char', parsed.chars[i], { src: 'custom' }, note.trim() || undefined, true);
            if (e) { setErr(`${stackPosName(i + 1, n)}「${parsed.chars[i]}」没交上：${e}`); break; }
        }
        setBusy(false);
    };
    const anchors = members.slice(1).map(m => <span key={m.cell.a} id={`cell-${m.cell.a}`} aria-hidden style={{ position: 'absolute', top: 0 }} />);
    if (allDone && !selected) {
        return (
            <li data-no-convert="" id={`cell-${first.a}`} data-testid="stack-card" data-collapsed="1"
                onClickCapture={() => onSelect(first.a)} onFocusCapture={() => onSelect(first.a)}
                style={{ position: 'relative', border: '1px solid #e3d8c4', borderRadius: 10, padding: '8px 14px', marginBottom: 8, listStyle: 'none', background: '#fffdf8', opacity: 0.75, scrollMarginTop: 96, display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', fontSize: 13, color: '#6b5a48' }}>
                {anchors}
                <span>{cellPlace(baseKey)}</span>
                <span data-testid="done-badge" title={`已提交：${zis(doneText)}`} style={{ ...CHIP, background: '#e3f3e8', color: '#166534' }}>已提交叠格「{zis(doneText)}」</span>
                <span style={{ flex: 1 }} />
                <button type="button" onClick={() => onSelect(first.a)} className={BTN_CLASS} style={pillStyle(false, false)}>改</button>
            </li>
        );
    }
    return (
        <li data-no-convert="" id={`cell-${first.a}`} data-testid="stack-card" data-selected={selected ? '1' : undefined}
            onClickCapture={() => onSelect(first.a)} onFocusCapture={() => onSelect(first.a)}
            style={{ position: 'relative', border: selected ? '2px solid #c2410c' : '1px solid #e3d8c4', borderRadius: 10, padding: selected ? '11px 13px' : '12px 14px', marginBottom: 12, listStyle: 'none', background: '#fffdf8', scrollMarginTop: 96, display: 'flex', flexDirection: 'column', gap: 10 }}>
            {anchors}
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 13, color: '#6b5a48' }}>
                <span>{cellPlace(baseKey)}</span>
                <span data-testid="stack-chip" style={{ ...CHIP, background: '#e8eefc', color: '#1e3a8a' }}>叠格：一格里上下叠着 {n} 个字</span>
                {allDone && <span data-testid="done-badge" style={{ ...CHIP, background: '#e3f3e8', color: '#166534' }}>已提交「{zis(doneText)}」，想改再写</span>}
            </div>
            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'flex-start' }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {members.map((m, i) => (
                        <div key={m.cell.a} data-testid="stack-member" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                            <span style={{ ...CHIP, background: '#f1ece2', color: '#57534e', minWidth: 20, textAlign: 'center' }}>{stackPosName(i + 1, n)}</span>
                            {m.imageUrl && m.crop ? <CellCrop src={m.imageUrl} crop={m.crop} estimated={m.crop.estimated} size={96} /> : <div style={{ ...NO_IMG, width: 72, height: 72 }}>{m.crop ? '这格没有页图' : '没有坐标'}</div>}
                            {m.cell.c && <span style={{ fontSize: 13, color: '#6b5a48' }}>机器读作 <span style={{ fontSize: 24, fontFamily: ZI_FONT, color: '#1c1917' }}><Zi c={m.cell.c} /></span></span>}
                        </div>
                    ))}
                </div>
                <div style={{ flex: '1 1 240px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                        <input value={text} onChange={e => { setText(e.target.value); setErr(null); }} aria-label={`自上而下写这一格里的 ${n} 个字`} placeholder={`自上而下一次写 ${n} 个字`}
                            onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void submit(); } }}
                            style={{ width: 168, height: 40, boxSizing: 'border-box', fontSize: 16, padding: '0 10px', border: '1px solid #cdbfa6', borderRadius: 8, background: '#fff', fontFamily: ZI_FONT }} />
                        <button type="button" disabled={busy || !parsed.chars} onClick={() => void submit()} className={BTN_CLASS}
                            style={{ ...btnStyle('primary', false, busy || !parsed.chars), height: 40, borderRadius: 8 }}>提交这 {n} 个字</button>
                        <button type="button" disabled={busy} onClick={onSplit} className={BTN_CLASS} title="一个字一个字分别审（有的字要选「非字」「切分错误」等，就用这个）" style={btnStyle('small')}>分开审</button>
                    </div>
                    <div data-testid="stack-preview" style={{ fontSize: 13, minHeight: 20, color: parsed.error && text ? '#b45309' : '#44403c' }}>
                        {parsed.chars
                            ? members.map((m, i) => <span key={m.cell.a} style={{ marginRight: 10 }}>{stackPosName(i + 1, n)}「<span style={{ fontFamily: ZI_FONT, fontSize: 16 }}>{zis(parsed.chars![i])}</span>」<small style={{ color: '#8a7a66' }}>＝.{parseStackKey(m.cell.a)?.n}</small></span>)
                            : text ? parsed.error : `例：圈十五，上「十」下「五」，写「十五」`}
                    </div>
                    <textarea value={note} onChange={e => setNote(e.target.value.slice(0, 500))} maxLength={500} aria-label="备注" rows={1} placeholder="备注（选填）"
                        style={{ width: '100%', boxSizing: 'border-box', fontSize: 13, padding: '6px 10px', border: '1px solid #cdbfa6', borderRadius: 8, background: '#fff', resize: 'vertical' }} />
                    {(err || failed) && <span role="alert" data-testid="stack-err" style={{ fontSize: 12, color: '#c33' }}>{err ?? failed}</span>}
                </div>
            </div>
        </li>
    );
}

/** 「第 9 页 第 7 列第 17 字」；夹注半格带「（夹注右/左）」 */
function cellPlace(key: string): string {
    const a = rawA(key);
    const m = /^(\d+):(\d+):(-?\d+)([a-z]?)(?:\.([1-9]))?$/.exec(a);
    if (!m) return `格 ${a}`;
    const half = (m[4] === 'a' ? '（夹注右行）' : m[4] === 'b' ? '（夹注左行）' : '') + (m[5] ? `（叠格第 ${m[5]} 字，自上而下）` : '');
    if (Number(m[3]) < 0) return `第 ${Number(m[1])} 页 第 ${Number(m[2])} 列抬头${half}`;
    return `第 ${Number(m[1])} 页 第 ${Number(m[2])} 列第 ${Number(m[3])} 字${half}`;
}

const ZOOMS = [1, 2, 4] as const;

/** 左栏：选中格所在的整页影印，红框框出正在审的字；同页其他待审格虚线框，点一下切过去 */
function PagePanel({ page, pageNo, canvasW, canvasH, boxes, selected, onSelect, fitHeight, estimatedSel, selPlace }: {
    page: FacsPage | null;
    pageNo: number | null;
    canvasW: number;
    canvasH: number;
    boxes: { a: string; box: Box }[];
    selected: string | null;
    onSelect: (a: string) => void;
    fitHeight: string;
    /** 选中格的框是推算的，画虚线并注明 */
    estimatedSel?: boolean;
    /** 选中格没有框时，提示它在第几列 */
    selPlace?: string;
}) {
    const [zoom, setZoom] = useState<(typeof ZOOMS)[number]>(1);
    const [loaded, setLoaded] = useState<string | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const scroller = useRef<HTMLDivElement>(null);
    const W = canvasW || page?.width || 0;
    const H = canvasH || page?.height || 0;
    const rawSrc = page ? (zoom === 1 ? page.url : page.hires) : null;
    // Commons 书影要先摆正（displayImageUrl）；本站图原样。摆正完成前显示「书影加载中」，不画未摆正的大页
    const [resolved, setResolved] = useState<{ raw: string; url: string } | null>(null);
    useEffect(() => {
        if (!rawSrc) return;
        let cancelled = false;
        displayImageUrl(rawSrc).then(url => { if (!cancelled) setResolved({ raw: rawSrc, url }); });
        return () => { cancelled = true; };
    }, [rawSrc]);
    const src = rawSrc && resolved?.raw === rawSrc ? resolved.url : null;
    const sel = boxes.find(b => b.a === selected) ?? null;
    // 放大时把选中的字滚到视口中间
    useEffect(() => {
        const el = scroller.current;
        if (!el || !sel || !W || !H) return;
        const [x, y, w, h] = sel.box;
        const cw = el.scrollWidth;
        const ch = el.scrollHeight;
        el.scrollLeft = Math.max(0, ((x + w / 2) / W) * cw - el.clientWidth / 2);
        el.scrollTop = Math.max(0, ((y + h / 2) / H) * ch - el.clientHeight / 2);
    }, [sel, zoom, W, H, loaded]);
    if (pageNo === null) return <div style={{ color: '#999', fontSize: 13, padding: 12 }}>这一格没有整页坐标，只能看卡片上的裁图。</div>;
    const pad = 0.12;
    const pct = (b: Box) => {
        const [x, y, w, h] = b;
        return { left: `${((x - w * pad) / W) * 100}%`, top: `${((y - h * pad) / H) * 100}%`, width: `${((w * (1 + 2 * pad)) / W) * 100}%`, height: `${((h * (1 + 2 * pad)) / H) * 100}%` };
    };
    return (
        <div data-testid="page-panel">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#555', marginBottom: 6, flexWrap: 'wrap' }}>
                <b>第 {pageNo} 页</b>
                {sel && <span>{estimatedSel ? '橙色虚线（推算位置）：' : '红框：'}{cellPlace(sel.a)}</span>}
                {!sel && selPlace && <span data-testid="page-no-box" style={{ color: '#a60' }}>这一格没有坐标：{selPlace}</span>}
                <span style={{ marginLeft: 'auto', display: 'flex', gap: 4 }}>
                    {ZOOMS.map(z => (
                        <button key={z} type="button" aria-pressed={zoom === z} onClick={() => setZoom(z)} className={BTN_CLASS} style={btnStyle('small', zoom === z)}>
                            {z === 1 ? '整页' : `放大 ${z} 倍`}
                        </button>
                    ))}
                </span>
            </div>
            <div ref={scroller} style={{ overflow: 'auto', height: fitHeight, background: '#f4f1ea', border: '1px solid #ddd', borderRadius: 4 }}>
                {!page || !W || !H || (rawSrc && !src) ? (
                    <div style={{ color: '#999', fontSize: 13, padding: 12 }}>{page && (!W || !H) ? '这一页缺尺寸，画不了框。' : '书影加载中…'}</div>
                ) : (
                    <div style={{ position: 'relative', margin: '0 auto', width: zoom === 1 ? `min(100%, calc(${fitHeight} * ${W / H}))` : `${zoom * 100}%` }}>
                        {src && failed !== src
                            ? <img src={src} alt={`第 ${pageNo} 页书影`} onLoad={() => setLoaded(src)} onError={() => { const r = readingTierOf(src); if (r && rawSrc) setResolved({ raw: rawSrc, url: r }); else setFailed(src); }} style={{ display: 'block', width: '100%', height: 'auto' }} />
                            : <div style={{ paddingTop: `${(H / W) * 100}%`, color: '#999', fontSize: 13 }}>书影加载失败</div>}
                        {boxes.map(b => {
                            const on = b.a === selected;
                            return (
                                <button key={b.a} type="button" data-testid="page-box" data-selected={on ? '1' : undefined}
                                    aria-label={`${cellPlace(b.a)}${on ? '（正在审）' : ''}`} title={cellPlace(b.a)} onClick={() => onSelect(b.a)}
                                    style={{ position: 'absolute', ...pct(b.box), padding: 0, background: 'transparent', cursor: 'pointer',
                                        border: on ? (estimatedSel ? '3px dashed #e80' : '3px solid #e00') : '2px dashed rgba(230,140,0,0.8)', boxShadow: on ? '0 0 0 2px rgba(255,255,255,0.8)' : undefined, zIndex: on ? 2 : 1 }} />
                            );
                        })}
                    </div>
                )}
            </div>
        </div>
    );
}

/** 已提交的记法（存 localStorage）：「字」、项名、或「字」＋项名（字和单选组里的非正常字符项可以同时交，用户 10-21） */
const doneLabel = (choice: ReviewChoice, char?: string) => {
    // 「非字」存 choice 名而不是「非字」：旧版 none 票存的是「非字」，读出时要能和现在的 ai_confirm_none 分开（见 isRetiredNoneDone）
    const flag = choice === 'char' ? '' : choice === 'ai_confirm_none' ? choice : FLAG_OPTS.find(o => o.choice === choice)?.label ?? choice;
    return char ? `「${char}」${flag ? `＋${flag}` : ''}` : flag;
};

/** 本机记法 → 给人看的字样（`ai_confirm_none` 显示成「非字」） */
const doneShown = (done: string): string => done.replace('ai_confirm_none', '非字');

/** doneLabel 反解：字、单选组里的一项（旧记录只有其中一样、或用旧按钮名，照样认） */
function parseDone(done?: string): { char?: string; flag?: ReviewChoice } {
    if (!done) return {};
    const m = /^「(.)」(?:＋(.+))?$/u.exec(done);
    const label = m ? m[2] : done;
    const flag = label ? FLAG_OPTS.find(o => o.label === label || o.choice === label || o.legacy?.includes(label))?.choice : undefined;
    return { ...(m ? { char: m[1] } : {}), ...(flag ? { flag } : {}) };
}

/**
 * 面板顶部的基本信息条：册名、文本版本、回应进度，右边「返回阅读」与「条目页」。
 * 书名与页签由讨论区自己出，这里不重复。
 */
function ProofBar({ book, vol, chapterTitle, versionKey, total, done }: { book: string; vol: string; chapterTitle?: string; versionKey?: string; total: number; done: number }) {
    const back = readerPath(book, { key: versionKey, chapter: /^\d{3}$/.test(vol) ? vol : undefined });
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
    return (
        <div data-testid="proofing-bar" className="mb-3 mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 rounded-lg px-4 py-2.5 text-[14px]"
            style={{ backgroundColor: 'var(--color-raise)', border: '1px solid var(--color-tint-2)', color: 'var(--color-ink-2)' }}>
            <span className="font-semibold" style={{ color: 'var(--color-ink)' }}>{chapterTitle || volTitle(vol)}</span>
            {versionKey && <span>版本 {versionKey}</span>}
            {total > 0 && (
                <span className="inline-flex items-center gap-2" title="本机已回应的格数">
                    您已回应 {done} / {total}
                    <span className="inline-block h-1.5 w-20 overflow-hidden rounded-full align-middle" style={{ backgroundColor: 'var(--color-tint-2)' }} role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} aria-label="回应进度">
                        <span className="block h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: '#2a7' }} />
                    </span>
                </span>
            )}
            <span className="ml-auto inline-flex items-center gap-4">
                <Link href={`/item/${book}`} className="text-[13px] underline" style={{ color: 'var(--color-ink-3)' }}>条目页</Link>
                <Link href={back} className="og-ph-back" data-testid="proofing-back">
                    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3 5 8l5 5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
                    返回阅读
                </Link>
            </span>
        </div>
    );
}

/** 合审页一次最多载入的待审格数（太多会又慢又卡） */
const MERGED_CELL_LIMIT = 200;

/**
 * 讨论区（/discuss）书内「文本讨论」里的校对面板：目录｜整页图｜卡片。
 * 讨论区自己有书名页头与页签，这里不再套站点外壳与页头；目录链接与册号规整后的跳转走 `hrefOf`，卡片底部可经 `renderExtra` 挂讨论。
 * 原独立的 /proofing/<书>/<册> 页已并入讨论区（12-19），旧地址服务端 308 到 /discuss。
 */
export function ProofingPanel({ book, vol, hrefOf, renderExtra }: { book: string; vol: string; hrefOf: (vol: string) => string; renderExtra?: (cell: PendingCell) => React.ReactNode }) {
    const { source } = useSource();
    const transport = useMemo(() => getTransport(source), [source]);
    const merged = isAllVol(vol);
    const router = useRouter();
    const routerRef = useRef(router);
    routerRef.current = router;
    const [state, setState] = useState<'loading' | 'none' | 'error' | 'unpublished' | 'ok'>('loading');
    // 一册一份：待审格、cord、阅读顺序、版本号等（单册页只有一份；合审是各册各一份，按目录顺序拼起来）
    const [loaded, setLoaded] = useState<Record<string, VolInfo>>({});
    const [volOrder, setVolOrder] = useState<string[]>([]);
    const [pendingMore, setPendingMore] = useState(0);
    // 合审待审太多时只载前 MERGED_CELL_LIMIT 格：skipped＝没去载的册数、total＝总表里的待审格总数
    const [capped, setCapped] = useState<{ skipped: number; total: number } | null>(null);
    // 合审：接着载入后面的册（载完后为 null）
    const loadMoreRef = useRef<(() => Promise<void>) | null>(null);
    // 点完手上这份待审列表时，只重取一次，看有没有新挂的格（KX 12-25：22:03Z 之后挂的格，早开的页签里看不到）
    const refetchRef = useRef<((known: Set<string>) => Promise<number>) | null>(null);
    const [reloadTick, setReloadTick] = useState(0);
    const [freshN, setFreshN] = useState(0);
    const freshChecked = useRef('');
    const freshSkip = useRef(-1);   // 点了「載入」后、整页重载完成之前不再重取
    const [toc, setToc] = useState<TocEntry[]>([]);
    const [clsFilter, setClsFilter] = useState<string | null>(null);
    const [images, setImages] = useState<Map<string, FacsPage>>(new Map());
    const [done, setDone] = useState<DoneMap>({});
    const [page, setPage] = useState(0);
    const [sel, setSel] = useState<string | null>(null);
    // 「只看还没回应的」缺省勾上（用户 10-24）。藏的是已回应的格：打开页面时已回应的，以及这次选字／点「确认」交上的（10-26 起马上收起；
    // 想改就取消勾选再找回来）。只更新备注不收
    const [onlyOpen, setOnlyOpen] = useState(true);
    const [hiddenDone, setHiddenDone] = useState<Set<string>>(new Set());
    // 快速确认里标了存疑、挪去逐格细看的格
    const [deferred, setDeferred] = useState<string[]>([]);
    // 整页图开关（桌面也可关：不看原图的快速校对）；记在本机，下次进来沿用
    const [panelOpen, setPanelOpenRaw] = useState(true);
    useEffect(() => { try { if (localStorage.getItem('kyg-proof-nopage') === '1') setPanelOpenRaw(false); } catch { /* 无存储就默认开 */ } }, []);
    const setPanelOpen = useCallback((f: (v: boolean) => boolean) => {
        setPanelOpenRaw((v) => { const n = f(v); try { localStorage.setItem('kyg-proof-nopage', n ? '0' : '1'); } catch { /* 存不了就算了 */ } return n; });
    }, []);
    const keyOf = useCallback((v: string, a: string) => (merged ? mergedKey(v, a) : a), [merged]);
    // 打开页面时就已回应过的格（合审用）：排到后面，免得前 MERGED_CELL_LIMIT 格全是点过的（11-25 用户实测）。只在载入时定一次，之后点掉的格不会跳位
    const initDone = useRef<Set<string>>(new Set());
    const cells = useMemo(() => {
        const all = volOrder.flatMap(v => loaded[v]?.cells ?? []);
        if (!merged) return all;
        const open = all.filter(c => !initDone.current.has(c.a)), old = all.filter(c => initDone.current.has(c.a));
        return [...open, ...old];
    }, [volOrder, loaded, merged]);
    const volOf = useCallback((cell: { vol?: string }) => cell.vol ?? vol, [vol]);
    const first = loaded[volOrder[0] ?? vol];
    const chapterTitle = merged ? '全部册合审' : first?.chapterTitle;
    const versionKey = merged ? undefined : first?.versionKey;

    // 书文章目录里已发的册（各版本章目录的并集）：判「上没上站」以它为准，不看待审总表有没有列这一册；读不到给 null
    const shippedVols = useCallback(async (): Promise<ReadonlySet<string> | null> => {
        try {
            const api = createTextApi(transport);
            const keys = versionKeys(await api.getManifest(book));
            const all = new Set<string>();
            for (const key of keys) {
                try { for (const f of chapterStems(await api.getIndex(book, key)) ?? []) all.add(f); } catch { /* 这个版本读不到就跳过 */ }
            }
            return all.size ? all : null;
        } catch { return null; }
    }, [book, transport]);

    // 目录：总表（各册剩余）＋章目录里的册名。取不到就不显示目录
    useEffect(() => {
        if (!BOOK_RE.test(book)) return;
        let cancelled = false;
        const api = createTextApi(transport);
        (async () => {
            const index = await loadProofIndexLive(book, shippedVols);
            let titles: Map<string, string> | undefined;
            try {
                const key = versionKeys(await api.getManifest(book))[0];
                if (key) titles = chapterTitles(await api.getIndex(book, key));
            } catch { /* 目录退回册号 */ }
            if (!cancelled) setToc(buildToc(index, book, titles));
        })().catch(() => { /* 没有目录就没有 */ });
        return () => { cancelled = true; };
    }, [book, transport, shippedVols]);

    useEffect(() => {
        if (!BOOK_RE.test(book) || !BOOK_RE.test(vol)) return setState('none');
        let cancelled = false;
        setState('loading'); setLoaded({}); setVolOrder([]); setDone({}); setHiddenDone(new Set()); setDeferred([]); setSel(null); setPage(0); setImages(new Map()); setPendingMore(0); setCapped(null); loadMoreRef.current = null; initDone.current = new Set();
        const api = createTextApi(transport);
        const deps = { getManifest: (id: string) => api.getManifest(id), getIndex: (id: string, key: string) => api.getIndex(id, key), getFile: (id: string, key: string, file: string) => getJson(transport, id, key, file), getCosPending: (b: string, v: string) => loadPendingDoc(b, v) };
        // 装一册进来：待审格（合审时格号换成「册|格」组合键）、该册本机已回应／存疑
        const ingest = (v: string, res: Extract<ProofingLoad, { status: 'ok' }>) => {
            const cs = merged ? res.pending.cells.map(c => ({ ...c, a: mergedKey(v, c.a), vol: v })) : res.pending.cells;
            const info: VolInfo = { cells: cs, released: res.pending.released, cord: res.cord, order: res.order ?? [], pos: positionIndex(res.order ?? []), pendingFile: res.pendingFile,
                chapterTitle: res.chapterTitle, versionKey: res.versionKey, rawSet: new Set(res.pending.cells.map(c => c.a)), held: res.pending.held ?? 0 };
            const k = (a: string) => (merged ? mergedKey(v, a) : a);
            // 本机状态按条目存：条目 id → 这一格现在的位置
            const stored = readDone(book, v);
            const storedAt = readDoneAt(book, v);
            const d = Object.fromEntries(res.pending.cells.flatMap(c => (c.item && stored[c.item] && !isStaleDone(stored[c.item], c, storedAt[c.item]) ? [[k(c.a), stored[c.item]] as [string, string]] : [])));
            for (const a of Object.keys(d)) initDone.current.add(a);
            setLoaded(prev => ({ ...prev, [v]: info }));
            setDone(prev => ({ ...prev, ...d }));
            setHiddenDone(prev => new Set([...prev, ...Object.keys(d)]));
            const deferIds = new Set(readDefer(book, v));
            setDeferred(prev => [...new Set([...prev, ...res.pending.cells.filter(c => c.item && deferIds.has(c.item)).map(c => k(c.a))])]);
        };
        refetchRef.current = merged ? null : async (known: Set<string>) => {
            const res = await loadProofing(deps, book, vol);
            return res.status === 'ok' ? res.pending.cells.filter(c => !!c.item && !known.has(c.item)).length : 0;
        };
        (async () => {
            const index = await loadProofIndexLive(book, shippedVols);
            // 地址里的册号位数与总表不同（/1、/01 而总表是 001）：换成总表的写法再载，投票、待审单都按同一个册号（用户 11-27 册号位数统一）
            const canon = merged ? vol : canonicalProofVol(index, book, vol);
            if (canon !== vol) {
                if (!cancelled) routerRef.current.replace(hrefOf(canon));
                return;
            }
            // 合审默认不并入书文还没上站的册（目录里标「未上站」，单册进去照常能点）
            const allVols = merged ? buildToc(index, book).filter(e => e.n > 0 && e.released !== false) : [];
            let vols = merged ? allVols.map(e => e.vol) : [vol];
            let extra: typeof allVols = [];   // 合审：先按各册剩余格数凑够 MERGED_CELL_LIMIT 就停；若其中不少已回应过，再往后补载，直到有 MERGED_CELL_LIMIT 个没回应的格或册载完
            if (merged) {
                let sum = 0, cut = allVols.length;
                for (let i = 0; i < allVols.length; i++) { sum += allVols[i].n; if (sum >= MERGED_CELL_LIMIT) { cut = i + 1; break; } }
                vols = allVols.slice(0, cut).map(e => e.vol);
                extra = allVols.slice(cut);
            }
            const totalPending = allVols.reduce((n, e) => n + e.n, 0);
            if (merged && !vols.length) { if (!cancelled) setState(index ? 'none' : 'unpublished'); return; }
            let ready = false;
            let ended = false;   // 单册页已经给出终态（none／error／unpublished）
            let failed = 0;
            let openCount = 0;   // 合审：已载入且打开页面时没回应过的格数
            const loadBatch = async (batch: string[]) => {
                if (!cancelled) setVolOrder(prev => [...prev, ...batch]);
                let remaining = batch.length;
                setPendingMore(remaining);
                const queue = [...batch];
                const worker = async () => {
                    for (let v = queue.shift(); v !== undefined; v = queue.shift()) {
                        const res = await loadProofing(deps, book, v);
                        if (cancelled) return;
                        remaining--;
                        setPendingMore(remaining);
                        if (res.status !== 'ok') {
                            failed++;
                            if (!merged) { ended = true; return setState(res.status); }
                            continue;
                        }
                        // 0 格只在总表明确列了这一章（n=0）时才算「已校完」；总表没列＝待审单还没发布，别骗人
                        if (!merged && res.pending.cells.length === 0 && proofState(index, book, v) === 'unknown') { ended = true; return setState('unpublished'); }
                        ingest(v, res);
                        if (merged) openCount += res.pending.cells.filter(c => !initDone.current.has(mergedKey(v, c.a))).length;
                        if (!ready) { ready = true; setState('ok'); }
                    }
                };
                await Promise.all(Array.from({ length: merged ? 4 : 1 }, worker));
            };
            let target = MERGED_CELL_LIMIT;
            const fill = async () => {
                while (merged && !cancelled && openCount < target && extra.length) {
                    let sum = 0, cut = extra.length;
                    for (let i = 0; i < extra.length; i++) { sum += extra[i].n; if (sum >= target - openCount) { cut = i + 1; break; } }
                    await loadBatch(extra.slice(0, cut).map(e => e.vol));
                    extra = extra.slice(cut);
                }
                if (merged && !cancelled) setCapped(extra.length ? { skipped: extra.length, total: totalPending } : null);
            };
            await loadBatch(vols);
            await fill();
            let busy = false;
            if (merged && extra.length && !cancelled) {
                loadMoreRef.current = async () => {
                    if (busy || !extra.length) return;
                    busy = true; target = openCount + MERGED_CELL_LIMIT;
                    try { await fill(); } finally { busy = false; }
                };
            }
            if (!cancelled && !ready && !ended) setState(failed ? 'error' : 'none');
        })().catch(() => { if (!cancelled) setState('error'); });
        return () => { cancelled = true; };
    }, [book, vol, merged, transport, reloadTick, shippedVols]);

    // 书影（IIIF manifest）：整页和裁图都要用；按册懒取，只取「选中格和当前页卡片」所在的册。失败不影响看字和提交
    const facsAsked = useRef<Set<string>>(new Set());
    useEffect(() => { facsAsked.current = new Set(); }, [book, vol]);
    const imgKey = (v: string, seq: string) => `${v}|${seq}`;

    // 快速确认的方块：用整页图＋坐标裁出这一格（和卡片同一条路）
    const cropOf = useCallback((cell: PendingCell) => {
        const v = volOf(cell);
        const crop = resolveCrop(cell, loaded[v]?.cord ?? null);
        const src = crop ? images.get(imgKey(v, crop.seq))?.hires ?? null : null;
        return crop && src ? { src, crop } : null;
    }, [loaded, volOf, images]);

    // 本机已回应／存疑落盘：按册、按条目 id 一份（单册页与合审共用同一份存储）
    const persist = useCallback((v: string, info: VolInfo | null | undefined, nextDone: DoneMap | null, nextDefer: string[] | null) => {
        if (!info) return;
        const mine = (k: string) => (merged ? k.startsWith(`${v}|`) : true);
        const itemOf = new Map(info.cells.flatMap(c => (c.item ? [[c.a, c.item] as [string, string]] : [])));
        if (nextDone) writeDone(book, v, Object.fromEntries(Object.entries(nextDone).filter(([k]) => mine(k) && itemOf.has(k)).map(([k, x]) => [itemOf.get(k)!, x])));
        if (nextDefer) writeDefer(book, v, nextDefer.filter(k => mine(k) && itemOf.has(k)).map(k => itemOf.get(k)!));
    }, [merged, book]);

    type SubmitFields = { choice: ReviewChoice; char?: string; alt?: string; note?: string; pick?: Pick; worn?: boolean; variant?: boolean; fmt?: CellFmt; seg?: SegVote; t?: number; via?: 'group' | 'pair' | 'pair_undo'; grp?: string; grp_n?: number; grp_shown?: string };
    /** 一格的提交内容；这格交不了（缺条目、字格编号与框冲突）返回错误文案 */
    const buildDraft = useCallback((cell: PendingCell, fields: SubmitFields): { draft: ReviewDraft } | { error: string } => {
        if (!cell.item) return { error: '这一格缺少条目编号，请刷新页面后再提交' };
        const info = loaded[volOf(cell)];
        const cut = info ? cutConflict(cell, info.order, info.pos) : { conflict: false };
        if (cut.conflict) return { error: '这一格的字格编号与框不是同一次切分的，已标为冲突、没有提交，请告知整理组' };
        const { choice, char, alt, note, pick, worn, variant, fmt, seg, t, via, grp, grp_n, grp_shown } = fields;
        // 点的 cands 候选当时是否外显（非折叠）：与卡片同口径（己已巳卡给全部组内字，其余取 shownCandidates 的 top）
        const hardChars = hardPairChoices(cell);
        const hardN = hardChars?.length;
        const shownN = hardN ?? shownCandidates(cell).top.length;
        const pickShown = pick?.rank !== undefined ? pick.rank <= shownN : undefined;
        const candsShown = candsShownOf(hardChars ?? shownCandidates(cell).top.map(x => x.c));
        return { draft: { book, vol: volOf(cell), a: rawA(cell.a), ...itemFields(cell), ...(cut.uBox ? { u_box: cut.uBox } : {}), choice, ...(char ? { char } : {}), ...(choice === 'figure' && alt ? { alt } : {}), ...(choice === 'unrec' && alt ? { unk: alt } : {}), ...(cell.c ? { shown: cell.c } : {}),
            ...(t ? { t } : {}), ...(candsShown ? { cands_shown: candsShown } : {}), ...(via ? { via } : {}), ...(grp ? { grp } : {}), ...(grp_n ? { grp_n } : {}), ...(grp_shown ? { grp_shown } : {}),
            ...(note ? { note } : {}), ...(worn ? { no_glyph_lib: true } : {}), ...(variant ? { approx: true } : {}), ...(fmt ? { fmt } : {}), ...(seg ? { seg } : {}), ...(char ? pickFields(pick, cell.cands?.by, pickShown) : {}) } };
    }, [book, volOf, loaded]);
    const submitCell = useCallback((cell: PendingCell, fields: SubmitFields) => {
        const b = buildDraft(cell, fields);
        return 'error' in b ? Promise.resolve(b.error) : submitReview(b.draft, getAid(), undefined, undefined, 3000);
    }, [buildDraft]);

    // 乐观提交：点完先在本地记下、马上收起这一格跳下一张，接口在后台排队慢慢发；最终失败再把这一格恢复为待审并报错。
    // 本机存档（localStorage）只记服务端已确认的，没发完就刷新的格回到待审，不会假装交过。
    const queue = useRef<SubmitQueue | null>(null);
    if (!queue.current) queue.current = new SubmitQueue(3, n => setInflight(n));
    const [inflight, setInflight] = useState(0);
    const [failed, setFailed] = useState<Record<string, string>>({});
    const [toast, setToast] = useState<{ n: number; msg: string } | null>(null);    // 右下角错误浮窗：5 秒自动关，可手动关
    useEffect(() => {
        if (!toast) return;
        const t = setTimeout(() => setToast(null), 5000);
        return () => clearTimeout(t);
    }, [toast]);
    const acked = useRef(new Map<string, string | null>());       // 每格服务端最后确认的回应（回滚用）
    const doneRef = useRef(done);
    doneRef.current = done;

    /** 一格的乐观提交：先在本地记下，任务（单发或批量里的一格）在后台排队；最终失败再把这一格恢复为待审并报错 */
    const enqueueCell = useCallback((cell: PendingCell, label: string, task: () => Promise<string | null>) => {
        const v = volOf(cell);
        const itemId = cell.item!;
        const q = queue.current!;
        if (!q.has(cell.a)) acked.current.set(cell.a, doneRef.current[cell.a] ?? null);
        setFailed(prev => { if (!(cell.a in prev)) return prev; const n = { ...prev }; delete n[cell.a]; return n; });
        setDone(prev => ({ ...prev, [cell.a]: label }));
        void q.enqueue(cell.a, task).then(({ err, latest, skipped }) => {
            if (skipped) return;
            if (!err) {
                acked.current.set(cell.a, label);
                writeDone(book, v, { ...readDone(book, v), [itemId]: label });
                writeDoneAt(book, v, itemId, Date.now());
                return;
            }
            if (!latest) return;                                    // 后面还有更新的提交，由它定终局
            const back = acked.current.get(cell.a) ?? null;
            setDone(prev => { const n = { ...prev }; if (back) n[cell.a] = back; else delete n[cell.a]; return n; });
            setHiddenDone(prev => { if (!prev.has(cell.a)) return prev; const n = new Set(prev); n.delete(cell.a); return n; });
            setFailed(prev => ({ ...prev, [cell.a]: err }));
            setToast(prev => ({ n: (prev?.n ?? 0) + 1, msg: `没交上（${err}），已恢复为待审` }));
        });
    }, [book, volOf]);

    const submitOptimistic = useCallback((cell: PendingCell, fields: Omit<SubmitFields, 't' | 'via' | 'grp' | 'grp_n' | 'grp_shown'>): string | null => {
        if (!cell.item) return '这一格缺少条目编号，请刷新页面后再提交';
        const clickT = Date.now();   // 点选时刻：排队发送可能晚几秒到几分钟，以点下去的这一刻为准
        enqueueCell(cell, doneLabel(fields.choice, fields.char), () => submitCell(cell, { ...fields, t: clickT }));
        return null;
    }, [submitCell, enqueueCell]);

    /** 批量请求一块一块顺序发（同时只有一个在路上）：每块 ≤ REVIEW_BATCH_MAX 票，边缘函数一个请求写太多票会超时 */
    const sendChain = useRef<Promise<unknown>>(Promise.resolve());
    const sendSeq = useCallback((drafts: ReviewDraft[]): Promise<(string | null)[]> => {
        const p = sendChain.current.then(() => submitReviewBatch(drafts, getAid()));
        sendChain.current = p.catch(() => undefined);
        return p;
    }, []);

    /**
     * 同字归并整组确认：每格一张普通的单字票（带各自候选名次、item、u、page_sha 与同一个点选时刻 t），打包成请求一块一块顺序发出（每块最多 REVIEW_BATCH_MAX 票）。
     * 乐观：先全部记为已确认，请求在后台发；某票失败只恢复那一格。返回已发出的格号与交不了的格数（缺条目、字格编号冲突）。
     */
    const submitGroupOptimistic = useCallback((items: { cell: PendingCell; char: string }[], pair?: { grp: string; shown: string[]; via?: 'group' | 'pair' }): { sent: string[]; rejected: number } => {
        const clickT = Date.now();
        let rejected = 0;
        const sent: string[] = [];
        // 整簇结果汇总：多块发完后，部分没存上时给一句「已存 X／Y 格」，用户知道再点一次只会重发没存的
        const tally = { total: 0, ok: 0, bad: 0 };
        const settle = (err: string | null) => {
            if (err) tally.bad++; else tally.ok++;
            if (pair && tally.ok + tally.bad === tally.total && tally.bad > 0) {
                setToast(prev => ({ n: (prev?.n ?? 0) + 1, msg: `已存 ${tally.ok}／${tally.total} 格，其餘 ${tally.bad} 格沒存上，已回到待審，請再點一次` }));
            }
        };
        for (let from = 0; from < items.length; from += REVIEW_BATCH_MAX) {
            const chunk = items.slice(from, from + REVIEW_BATCH_MAX);
            const built = chunk.map(({ cell, char }) => buildDraft(cell, { choice: 'char', char, pick: groupPick(cell, char), t: clickT, ...(pair ? { via: pair.via ?? 'pair' as const, grp: pair.grp, grp_n: pair.shown.length, grp_shown: pair.shown.join(',') } : { via: 'group' as const }) }));
            const drafts = built.flatMap(b => ('draft' in b ? [b.draft] : []));
            // 整批只发一次：第一格的任务轮到时发请求，其余格等同一个结果
            let req: Promise<(string | null)[]> | null = null;
            const send = () => (req ??= sendSeq(drafts));
            let k = 0;
            chunk.forEach(({ cell, char }, i) => {
                const b = built[i];
                if ('error' in b) { rejected++; setFailed(prev => ({ ...prev, [cell.a]: b.error })); return; }
                const mine = k++;
                sent.push(cell.a);
                tally.total++;
                enqueueCell(cell, doneLabel('char', char), async () => { const e = (await send())[mine]; settle(e); return e; });
            });
        }
        return { sent, rejected };
    }, [buildDraft, enqueueCell, sendSeq]);

    // 离开页面前还有没发完的提交：浏览器弹确认
    useEffect(() => {
        if (inflight <= 0) return;
        const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
        window.addEventListener('beforeunload', h);
        return () => window.removeEventListener('beforeunload', h);
    }, [inflight]);

    const onSubmit = useCallback(async (cell: PendingCell, choice: ReviewChoice, char?: string, pick?: Pick, note?: string, advance?: boolean, alt?: string, worn?: boolean, fmt?: CellFmt, variant?: boolean, seg?: SegVote) => {
        const e = submitOptimistic(cell, { choice, char, alt, note, pick, worn, variant, fmt, seg });
        if (e) return e;
        // 「只看还没回应的」勾着时，刚交上的这一张马上收起（用户 10-26）；在跳走之前先收，下一张照算
        if (advance) { setHiddenDone(prev => (prev.has(cell.a) ? prev : new Set(prev).add(cell.a))); setAdvanceFrom(cell.a); }   // 选了字或点「确认」自动跳到下一张没回应的（调研 A D1）
        return null;
    }, [submitOptimistic]);

    // 按类筛（GUJI-624「切坏格」一类）：单子里有两类以上才显示
    const classCounts = useMemo(() => {
        const m = new Map<string, number>();
        for (const c of cells) m.set(actionGroupKey(c), (m.get(actionGroupKey(c)) ?? 0) + 1);
        // 按格数从多到少，「其他/复审」永远放最后
        return [...m.entries()].sort((a, b) => (a[0] === 'other' ? 1 : b[0] === 'other' ? -1 : b[1] - a[1]));
    }, [cells]);
    // 快速确认：还没回应、没标存疑、合条件的格按类分组；这些格先不进下面的逐格卡片
    const quickGroups = useMemo(() => {
        const defer = new Set(deferred);
        return QUICK_GROUPS.map(g => ({ ...g, items: cells.flatMap(cell => {
            if (done[cell.a] || defer.has(cell.a)) return [];
            const q = quickPick(cell);
            return q && q.group === g.key ? [{ cell, char: q.char }] : [];
        }) }));
    }, [cells, done, deferred]);
    const quickSet = useMemo(() => new Set(quickGroups.flatMap(g => g.items.map(it => it.cell.a))), [quickGroups]);
    // 同字归并：还没回应、没挪去细看、不在快速确认里的格，按建议的字分组（≥2 格的组才有）；这些格仍照常出现在下面逐格卡片里
    const { same: sameGroups, pairs: pairClusters, views: viewClusters } = useMemo(() => {
        const defer = new Set(deferred);
        // 没有自己的框（没有坐标、或只是按同列推算的位置）、或这页书影取不到的格不进组：读者对着没有图或不准的图没法一眼核对（书影还在取时组先不出现）
        const viewable = (c: PendingCell) => { const v = volOf(c); const cr = resolveCrop(c, loaded[v]?.cord ?? null); return !!cr && !cr.estimated && !!images.get(imgKey(v, cr.seq))?.hires; };
        const skip = (c: PendingCell) => !!done[c.a] || defer.has(c.a) || quickSet.has(c.a) || (!!clsFilter && actionGroupKey(c) !== clsFilter) || !viewable(c);
        const pairs = pairGroups(cells, skip);
        const inPair = new Set(pairs.flatMap(g => g.items.map(c => c.a)));
        const same = sameCharGroups(cells, c => inPair.has(c.a) || skip(c));
        const inSame = new Set(same.flatMap(g => g.items.map(c => c.a)));
        // 同字逐图确认组：不在整簇、也不在同字归并里的格（有备注、识别无参校等被挡的），现字＝识别首位，同册同字成组
        return { same, pairs, views: viewGroups(cells, c => inPair.has(c.a) || inSame.has(c.a) || skip(c), volOf) };
    }, [cells, done, deferred, quickSet, clsFilter, loaded, volOf, images]);
    // 「只看未回应」：藏起 hiddenDone 里的格（关掉就回来）；存疑挪来的排在最后
    const shown = useMemo(() => {
        const defer = new Set(deferred);
        const list = cells.filter(c => !quickSet.has(c.a) && (!clsFilter || actionGroupKey(c) === clsFilter) && (!onlyOpen || !hiddenDone.has(c.a)));
        return [...list.filter(c => !defer.has(c.a)), ...list.filter(c => defer.has(c.a))];
    }, [cells, quickSet, clsFilter, onlyOpen, hiddenDone, deferred]);

    const onQuickConfirm = useCallback(async (ok: { cell: PendingCell; char: string }[], doubt: string[], onProgress: (n: number) => void) => {
        if (ok.some(({ cell }) => !cell.item)) return '有格缺少条目编号，请刷新页面后再提交';
        if (doubt.length) setDeferred(prev => {
            const next = [...new Set([...prev, ...doubt])];
            for (const v of new Set(doubt.map(k => (merged ? k.slice(0, k.indexOf('|')) : vol)))) persist(v, loaded[v], null, next);
            return next;
        });
        // 乐观：先全部记为已确认、从快速确认里收起，接口在后台逐格排队发；哪格最终失败，哪格恢复为待审并报错
        const sent: string[] = [];
        for (const { cell, char } of ok) {
            if (submitOptimistic(cell, { choice: 'char', char, pick: groupPick(cell, char) })) continue;   // 名次按这个字在这张卡候选里的位置查（候选先后可以调，不再假定参校本字排第一）
            sent.push(cell.a);
        }
        if (sent.length) setHiddenDone(prev => new Set([...prev, ...sent]));   // 快速确认过的不再到下面露面
        onProgress(sent.length);
        return null;
    }, [submitOptimistic, persist, loaded, volOf, merged, vol]);
    const onGroupConfirm = useCallback((items: { cell: PendingCell; char: string }[]): number => {
        const { sent, rejected } = submitGroupOptimistic(items);
        if (sent.length) setHiddenDone(prev => new Set([...prev, ...sent]));   // 确认过的收起，和快速确认一样
        return rejected;
    }, [submitGroupOptimistic]);
    // 刚确认的整簇（最近 3 次），供「撤銷這一簇」：撤销＝给每格补一张 unsure 票（按条目＋投票人取最新，盖过选字票），本机把这些格恢复为待审
    // 本机留 PAIR_UNDO_MIN 分钟（刷新页面也在；落字前才撤得掉：整簇票下游缓 60 分钟再落书文）；刷新后按格号对回仍在待审单上的格，已被落字的格不在单上、就不列
    type PairLogEntry = { id: number; ts: number; char: string; cells: PendingCell[]; grp: string; shown: string[]; state: 'idle' | 'busy' | 'err' };
    const [pairLog, setPairLog] = useState<PairLogEntry[]>([]);
    const pairSeq = useRef(0);
    const pairKey = `kyg-pair-log:${book}:${vol}`;
    const pairRestored = useRef(false);
    useEffect(() => {
        if (pairRestored.current || !cells.length) return;
        pairRestored.current = true;
        try {
            const raw = JSON.parse(localStorage.getItem(pairKey) ?? '[]') as { id: number; ts: number; char: string; grp: string; shown: string[]; keys: string[] }[];
            const byA = new Map(cells.map(c => [c.a, c]));
            const back = (Array.isArray(raw) ? raw : []).filter(x => Date.now() - x.ts < PAIR_NOTE_H * 3600000)
                .map(x => ({ id: x.id, ts: x.ts, char: x.char, grp: x.grp, shown: x.shown, cells: x.keys.flatMap(k => (byA.has(k) ? [byA.get(k)!] : [])), state: 'idle' as const }))
                .filter(x => x.cells.length > 0);
            if (back.length) {
                pairSeq.current = Math.max(pairSeq.current, ...back.map(x => x.id));
                setPairLog(prev => [...back, ...prev].slice(-3));
            }
        } catch { /* 坏存档当没有 */ }
    }, [cells, pairKey]);
    // 提交没成功的格（已恢复为待审）不该留在撤销名单里：整簇里哪格失败就把哪格从名单拿掉，拿空了整条去掉
    useEffect(() => {
        const bad = Object.keys(failed);
        if (!bad.length) return;
        setPairLog(prev => {
            if (!prev.some(x => x.cells.some(c => bad.includes(c.a)))) return prev;
            return prev.map(x => ({ ...x, cells: x.cells.filter(c => !bad.includes(c.a)) })).filter(x => x.cells.length > 0);
        });
    }, [failed]);
    useEffect(() => {
        if (!pairRestored.current) return;
        try { localStorage.setItem(pairKey, JSON.stringify(pairLog.map(x => ({ id: x.id, ts: x.ts, char: x.char, grp: x.grp, shown: x.shown, keys: x.cells.map(c => c.a) })))); } catch { /* 存不了就算了 */ }
    }, [pairLog, pairKey]);
    const undoPair = useCallback(async (id: number) => {
        const ent = pairLog.find(x => x.id === id);
        if (!ent || ent.state === 'busy') return;
        setPairLog(prev => prev.map(x => (x.id === id ? { ...x, state: 'busy' } : x)));
        const clickT = Date.now();
        const built = ent.cells.map(cell => buildDraft(cell, { choice: 'unsure', note: '撤销整簇点选', t: clickT, via: 'pair_undo', grp: ent.grp, grp_n: ent.shown.length, grp_shown: ent.shown.join(',') }));
        const items = ent.cells.map((cell, i) => ({ cell, b: built[i] })).filter((x): x is { cell: PendingCell; b: { draft: ReviewDraft } } => 'draft' in x.b);
        const errs: (string | null)[] = [];
        // 走同一个提交队列：排在这几格上一次选字票之后，没发完的先发完再撤
        const q = queue.current!;
        for (let from = 0; from < items.length; from += REVIEW_BATCH_MAX) {
            const chunk = items.slice(from, from + REVIEW_BATCH_MAX);
            let req: Promise<(string | null)[]> | null = null;
            const send = () => (req ??= sendSeq(chunk.map(x => x.b.draft)));
            const res = await Promise.all(chunk.map(({ cell }, k) => q.enqueue(cell.a, async () => (await send())[k]).then(r => (r.skipped ? null : r.err))));
            errs.push(...res);
        }
        const okCells = items.filter((_, i) => !errs[i]).map(x => x.cell);
        const bad = ent.cells.length - okCells.length;
        if (okCells.length) {
            const keys = new Set(okCells.map(c => c.a));
            for (const c of okCells) acked.current.set(c.a, null);
            setDone(prev => { const n = { ...prev }; for (const k of keys) delete n[k]; return n; });
            setHiddenDone(prev => { const n = new Set(prev); for (const k of keys) n.delete(k); return n; });
            for (const v of new Set(okCells.map(c => volOf(c)))) {
                const gone = new Set(okCells.filter(c => volOf(c) === v).map(c => c.item));
                const cur = readDone(book, v);
                writeDone(book, v, Object.fromEntries(Object.entries(cur).filter(([item]) => !gone.has(item))));
            }
        }
        setPairLog(prev => bad ? prev.map(x => (x.id === id ? { ...x, cells: ent.cells.filter(c => !okCells.includes(c)), state: 'err' } : x)) : prev.filter(x => x.id !== id));
        if (bad) setToast(prev => ({ n: (prev?.n ?? 0) + 1, msg: `有 ${bad} 格没撤销成功，可以再点一次「撤銷」` }));
    }, [pairLog, buildDraft, volOf, book, sendSeq]);
    const onPairConfirm = useCallback((items: { cell: PendingCell; char: string }[], meta: { grp: string; shown: string[]; via?: 'group' | 'pair' }): number => {
        const { sent, rejected } = submitGroupOptimistic(items, meta);
        if (sent.length) {
            setHiddenDone(prev => new Set([...prev, ...sent]));
            const ss = new Set(sent);
            setPairLog(prev => [...prev, { id: ++pairSeq.current, ts: Date.now(), char: items[0].char, cells: items.map(i => i.cell).filter(c => ss.has(c.a)), grp: meta.grp, shown: meta.shown, state: 'idle' as const }].slice(-3));
        }
        return rejected;
    }, [submitGroupOptimistic]);
    const pages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
    const cur = Math.min(page, pages - 1);
    const slice = useMemo(() => shown.slice(cur * PAGE_SIZE, (cur + 1) * PAGE_SIZE), [shown, cur]);
    const selected = sel && slice.some(c => c.a === sel) ? sel : slice[0]?.a ?? null;
    // 叠格（圈十五）：同一格号下序号 1..k 齐全的并成一张卡；点「分开审」的那组退回逐格卡
    const [splitStacks, setSplitStacks] = useState<Set<string>>(() => new Set());
    const stackOf = useMemo(() => {
        const m = new Map<string, PendingCell[]>();
        for (const g of stackGroups(slice)) {
            if (splitStacks.has(parseStackKey(g[0].a)!.base)) continue;
            for (const c of g) m.set(c.a, g);
        }
        return m;
    }, [slice, splitStacks]);
    const selCell = selected ? cells.find(c => c.a === selected) ?? null : null;
    const selVol = selCell ? volOf(selCell) : vol;
    const cord = loaded[selVol]?.cord ?? null;
    const selCrop = selCell ? resolveCrop(selCell, cord) : null;
    const selPageInfo = selCell ? resolvePage(selCell, cord) : null;
    const selPageNo = selCell ? pageColOf(selCell.a)?.[0] ?? null : null;
    const pageBoxes = useMemo(() => {
        if (selPageNo === null) return [];
        return cells.flatMap(c => {
            if (volOf(c) !== selVol || pageColOf(c.a)?.[0] !== selPageNo) return [];
            const cr = resolveCrop(c, cord);
            return cr && (!cr.estimated || c.a === selected) ? [{ a: c.a, box: cr.box }] : [];   // 推算的框只画选中那一格
        });
    }, [cells, cord, selVol, volOf, selPageNo, selected]);

    // 书影按册懒取：选中格和当前页卡片所在的册
    const needFacs = useMemo(() => [...new Set([selVol, ...slice.map(volOf), ...quickGroups.flatMap(g => g.items.slice(0, QUICK_PAGE).map(it => volOf(it.cell))), ...sameGroups.flatMap(g => g.items.slice(0, GROUP_PAGE).map(volOf))])].filter(v => loaded[v]), [selVol, slice, volOf, loaded, quickGroups, sameGroups]);
    // 取书影的请求被后一轮 effect 取消时（滚到某格、册载入完，需要的册集合变了）：旧请求返回后把册从「已请求」里去掉，
    // 但此时没有谁再触发 effect，这一册的书影就永远取不到，整页卡片都显示「这格没有页图」（带 ?u= 深链、6 册 25 页复现）。
    // 所以去掉后要拨一下 facsTick 让 effect 重跑一次。
    const [facsTick, setFacsTick] = useState(0);
    useEffect(() => {
        if (state !== 'ok') return;
        let cancelled = false;
        for (const v of needFacs) {
            if (facsAsked.current.has(v)) continue;
            facsAsked.current.add(v);
            loadFacsimile(book, loaded[v]?.cord?.iiifVol ?? v).then(facs => {
                if (cancelled) { facsAsked.current.delete(v); setFacsTick(t => t + 1); return; }
                if (!facs) return;
                setImages(prev => new Map([...prev, ...[...alignFacsToCord(facs, loaded[v]?.cord ?? null)].map(([seq, f]) => [imgKey(v, seq), { url: f.url, hires: f.hiresUrl ?? f.url, width: f.width ?? 0, height: f.height ?? 0 }] as [string, FacsPage])]));
            }).catch(() => { facsAsked.current.delete(v); /* 没有书影就只看字 */ });
        }
        return () => { cancelled = true; };
    }, [state, book, needFacs, loaded, facsTick]);

    // 提前下载：选中格后面三个格子对应的整页图。用面板实际显示的同一地址（Commons 书影先摆正），浏览器缓存命中
    const prefetched = useRef<Set<string>>(new Set());
    useEffect(() => {
        if (!selected) return;
        const start = shown.findIndex(c => c.a === selected);
        if (start < 0) return;
        const curKey = selCrop || selPageInfo ? imgKey(selVol, (selCrop ?? selPageInfo)!.seq) : '';
        const wanted = new Set<string>();
        for (const c of shown.slice(start + 1, start + 4)) {
            const v = volOf(c);
            const info = loaded[v];
            const p = resolveCrop(c, info?.cord ?? null) ?? resolvePage(c, info?.cord ?? null);
            if (!p) continue;
            const key = imgKey(v, p.seq);
            if (key !== curKey) wanted.add(key);
        }
        for (const key of wanted) {
            const url = images.get(key)?.url;
            if (!url || prefetched.current.has(url)) continue;
            prefetched.current.add(url);
            displayImageUrl(url).then(u => { new Image().src = u; });
        }
    }, [selected, shown, selVol, selCrop, selPageInfo, loaded, images, volOf]);

    const goTo = useCallback((a: string) => {
        const idx = shown.findIndex(c => c.a === a);
        if (idx < 0) return;
        setPage(Math.floor(idx / PAGE_SIZE));
        setSel(a);
        setTimeout(() => document.getElementById(`cell-${a}`)?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }), 0);
    }, [shown]);

    // 合审时点目录里的册：滚到该册第一张没回应的卡（该册还没载入或已清空就不动）
    const jumpToVol = useCallback((v: string) => {
        const hit = shown.find(c => volOf(c) === v) ?? cells.find(c => volOf(c) === v && !done[c.a]);
        if (hit) selectFromPageRef.current(hit.a);
    }, [shown, cells, done, volOf]);
    const selectFromPageRef = useRef<(a: string) => void>(() => {});

    // 从读者意见页带 ?u=<字格永久编号> 来：载入后滚到那一格（只做一次）
    const uFocused = useRef(false);
    useEffect(() => {
        if (uFocused.current || !cells.length) return;
        uFocused.current = true;
        const u = Number(new URLSearchParams(window.location.search).get('u'));
        const hit = Number.isInteger(u) && u > 0 ? cells.find(c => c.u === u) : undefined;
        if (hit) goTo(hit.a);
    }, [cells, goTo]);

    // 回应后跳到下一张还没回应的卡；后面都回应过了就留在原地
    const [advanceFrom, setAdvanceFrom] = useState<string | null>(null);
    useEffect(() => {
        if (!advanceFrom) return;
        setAdvanceFrom(null);
        const all = cells.filter(c => !clsFilter || actionGroupKey(c) === clsFilter);
        const i = all.findIndex(c => c.a === advanceFrom);
        const next = all.slice(i + 1).find(c => !done[c.a]);
        if (next && shown.some(c => c.a === next.a)) goTo(next.a);
    }, [advanceFrom, cells, clsFilter, done, shown, goTo]);

    // 快捷键：输入框里不触发；1–9／n／u／c／z 点当前卡上对应的按钮，j／k 换卡
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            const t = e.target as HTMLElement | null;
            if (e.ctrlKey || e.metaKey || e.altKey || (t && ((t.tagName === 'INPUT' && (t as HTMLInputElement).type !== 'radio') || t.tagName === 'TEXTAREA' || t.isContentEditable))) return;
            if (!selected) return;
            if (e.key === 'j' || e.key === 'k') {
                const i = shown.findIndex(c => c.a === selected);
                const nb = shown[i + (e.key === 'j' ? 1 : -1)];
                if (nb) { e.preventDefault(); goTo(nb.a); }
                return;
            }
            const hk = hotkeyTarget(e.key);
            if (!hk) return;
            const btn = document.getElementById(`cell-${selected}`)?.querySelector<HTMLElement>(`[data-hotkey="${hk}"]`);
            if (btn && !(btn as HTMLButtonElement).disabled) { e.preventDefault(); btn.click(); }
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [selected, shown, goTo]);

    // 在整页上点了别的待审格：翻到它所在的那一页卡片并滚过去
    const selectFromPage = useCallback((a: string) => {
        let idx = shown.findIndex(c => c.a === a);
        if (idx < 0) {                       // 点到筛掉的那类：回到全部
            idx = cells.findIndex(c => c.a === a);
            if (idx < 0) return;
            setClsFilter(null);
        }
        setPage(Math.floor(idx / PAGE_SIZE));
        setSel(a);
        setTimeout(() => document.getElementById(`cell-${a}`)?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }), 0);
    }, [cells, shown]);

    selectFromPageRef.current = selectFromPage;
    // 目录里已载入的册：剩余＝现读待审单里还没回应的格
    const liveLeft = useMemo(() => {
        const m: Record<string, number> = {};
        for (const v of Object.keys(loaded)) m[v] = 0;
        for (const c of cells) if (!done[c.a]) m[volOf(c)] = (m[volOf(c)] ?? 0) + 1;
        return m;
    }, [loaded, cells, done, volOf]);
    // 合审：还没载入的册里剩多少（总表发布值扣本机已回应）；右上总数＝已载入格＋这部分，与左侧目录同口径
    const unloadedLeft = useMemo(() => toc.reduce((n, e) => n + (loaded[e.vol] ? 0 : Math.max(0, e.n - Object.keys(readDone(book, e.vol)).length)), 0), [book, toc, loaded]);
    // 合审：眼前没回应的格快审完时，自动接着载后面的册
    const openLeft = useMemo(() => cells.filter(c => !done[c.a]).length, [cells, done]);
    const doneCount = cells.length - openLeft;
    // 手上这份点完了（没有还在发的提交）：重取一次待审，有新挂的格就提示载入，没有才算完成
    useEffect(() => {
        if (state === 'loading') freshSkip.current = -1;
        if (merged || state !== 'ok' || !cells.length || openLeft > 0 || inflight > 0 || !refetchRef.current || freshSkip.current === reloadTick) return;
        const key = `${book}|${vol}|${reloadTick}|${cells.length}`;
        if (freshChecked.current === key) return;
        freshChecked.current = key;
        const known = new Set(cells.flatMap(c => (c.item ? [c.item] : [])));
        void refetchRef.current(known).then(n => setFreshN(n)).catch(() => undefined);
    }, [merged, state, cells, openLeft, inflight, book, vol, reloadTick]);
    useEffect(() => {
        if (merged && capped && pendingMore === 0 && openLeft < 30) void loadMoreRef.current?.();
    }, [merged, capped, pendingMore, openLeft]);
    const heldCount = volOrder.reduce((n, v) => n + (loaded[v]?.held ?? 0), 0);
    const header = <ProofBar book={book} vol={vol} chapterTitle={chapterTitle} versionKey={versionKey} total={merged ? cells.length + unloadedLeft : cells.length} done={doneCount} />;
    const note = (t: string) => <>{header}<div className="mx-auto max-w-[1400px] px-4 py-8" style={{ color: 'var(--color-ink-2)' }}>{t}</div></>;
    if (state === 'loading') return note('加载中…');
    if (state === 'none') return note('这一章暂时没有待校对的字。');
    if (state === 'unpublished') return note('这一章的待校对名单还没有发布，请稍后再来。');
    if (state === 'error') return note('待校对的字暂时取不到，请稍后再试。');

    const tocTitle = new Map(toc.map(e => [e.vol, e.title]));
    const panelPage = selCrop ? images.get(imgKey(selVol, selCrop.seq)) ?? null : selPageInfo ? images.get(imgKey(selVol, selPageInfo.seq)) ?? null : null;
    return (
        <>
        {header}
        <div className="mx-auto max-w-[1400px] px-4 py-6">
            <div className="xl:flex xl:items-start xl:gap-5">
            <ProofToc book={book} vol={vol} toc={toc} live={liveLeft} onPickVol={merged ? jumpToVol : undefined} hrefOf={hrefOf} />
            <div className="min-w-0 flex-1">
            {toast && (
                <div role="alert" data-testid="sync-failed" className="fixed bottom-4 right-4 z-50 flex max-w-[min(22rem,calc(100vw-2rem))] items-start gap-2 rounded-md px-3 py-2 text-[13px] shadow-lg"
                    style={{ border: '1px solid #e0b4b4', background: '#fdf3f3', color: '#a33' }}>
                    <span className="min-w-0 flex-1">{toast.msg}</span>
                    <button type="button" aria-label="关闭提示" onClick={() => setToast(null)} className="shrink-0 cursor-pointer border-0 bg-transparent p-0 text-[16px] leading-none" style={{ color: '#a33' }}>×</button>
                </div>
            )}
            {merged && pendingMore > 0 && <p data-testid="merged-loading" style={{ color: 'var(--color-ink-3)', fontSize: 13 }}>还在载入待审单…</p>}
            {merged && capped && pendingMore === 0 && (
                <p data-testid="merged-capped" style={{ color: 'var(--color-ink-3)', fontSize: 13 }}>
                    先载入了前 {MERGED_CELL_LIMIT} 格，余下 {capped.skipped} 册快审完自动载入。
                    <button type="button" data-testid="merged-more" onClick={() => void loadMoreRef.current?.()} className={BTN_CLASS} style={{ ...btnStyle('small', false, false), marginLeft: 4 }}>现在载入</button>
                </p>
            )}
            {freshN > 0 && (
                <p data-testid="fresh-pending" style={{ border: '1px solid #e2d6bf', background: '#fffdf7', borderRadius: 8, padding: '8px 12px', fontSize: 13 }}>
                    又有 {freshN} 格待審。
                    <button type="button" data-testid="fresh-load" onClick={() => { freshSkip.current = reloadTick + 1; setFreshN(0); setReloadTick(t => t + 1); }} className={BTN_CLASS} style={{ ...btnStyle('small', false, false), marginLeft: 6 }}>點這裡載入</button>
                </p>
            )}
            {heldCount > 0 && (
                <p data-testid="held-note" style={{ color: 'var(--color-ink-3)', fontSize: 13 }}>
                    另有 {heldCount} 格的字格编号还没和书文对上，暂时收起，整理组处理好后会自动回来。
                </p>
            )}
            {cells.length === 0 && heldCount === 0 && <p>这一章的字都已校完，谢谢！</p>}
            {cells.length > 0 && (
                <div className="lg:flex lg:items-start lg:gap-6">
                    <aside className={`sticky top-[var(--nav-h)] z-10 mb-4 bg-[var(--color-paper)] py-2 [--proof-page-h:38vh] lg:top-[calc(var(--nav-h)+1rem)] lg:[--proof-page-h:calc(100vh-var(--nav-h)-6rem)] lg:mb-0 ${panelOpen ? 'lg:w-[46%]' : 'lg:w-auto'} lg:shrink-0 lg:py-0`}>
                        <button type="button" className={BTN_CLASS} data-testid="toggle-page-panel" onClick={() => setPanelOpen(v => !v)} aria-expanded={panelOpen} style={{ ...btnStyle('small'), marginBottom: 4 }}>
                            {panelOpen ? '不看原图（快速）' : '显示整页图'}
                        </button>
                        <div className={panelOpen ? '' : 'hidden'}>
                            <PagePanel page={panelPage} pageNo={selCrop || selPageInfo ? selPageNo : null} canvasW={selCrop?.canvasWidth ?? selPageInfo?.width ?? 0} canvasH={selCrop?.canvasHeight ?? selPageInfo?.height ?? 0}
                                estimatedSel={!!selCrop?.estimated} selPlace={!selCrop && selCell ? cellPlace(selCell.a) : undefined}
                                boxes={pageBoxes} selected={selected} onSelect={selectFromPage} fitHeight="var(--proof-page-h)" />
                        </div>
                    </aside>
                    <div className="min-w-0 lg:flex-1">
                        <QuickReview groups={quickGroups} cropOf={cropOf} onConfirm={onQuickConfirm} />
                        {pairLog.some(x => Date.now() - x.ts < PAIR_NOTE_H * 3600000) && (
                            <div data-testid="pair-log" style={{ border: '1px solid #d9c7a6', borderRadius: 8, padding: '8px 12px', marginBottom: 12, background: '#fffdf4', fontSize: 13 }}>
                                {pairLog.filter(x => Date.now() - x.ts < PAIR_NOTE_H * 3600000).map(x => (
                                    <div key={x.id} data-testid="pair-log-item" style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', padding: '2px 0' }}>
                                        <span>{`剛才把 ${x.cells.length} 格定成「`}<span data-no-convert="" style={{ fontFamily: ZI_FONT }}>{zis(x.char)}</span>」{x.state === 'err' ? '（有格沒撤銷成功）' : ''}</span>
                                        {Date.now() - x.ts < PAIR_UNDO_MIN * 60000
                                            ? <button type="button" data-testid="pair-undo" disabled={x.state === 'busy'} onClick={() => void undoPair(x.id)} className={BTN_CLASS} style={btnStyle('small', false, x.state === 'busy')}>{x.state === 'busy' ? '撤銷中…' : '點錯了，撤銷這一簇'}</button>
                                            : <span data-testid="pair-undo-expired" style={{ fontSize: 12, color: '#8a7a66' }}>已過 55 分鐘，不能再撤銷；點錯的請逐格改，或告知整理組</span>}
                                        <button type="button" onClick={() => setPairLog(prev => prev.filter(y => y.id !== x.id))} className={BTN_CLASS} style={btnStyle('small')}>知道了</button>
                                    </div>
                                ))}
                                <div style={{ fontSize: 11, color: '#8a7a66' }}>整簇的票會等 60 分鐘才寫進書文；55 分鐘內可撤銷（刷新頁面也在）：補一張「其他」票蓋過剛才的選字，格回到待審。過了之後字可能已寫進書文，不會自動改回，請告知整理組。</div>
                            </div>
                        )}
                        <PairReview groups={pairClusters} cropOf={cropOf} onConfirm={onPairConfirm} />
                        <SameCharReview groups={sameGroups} cropOf={cropOf} onConfirm={onGroupConfirm} />
                        <SameCharReview view groups={viewClusters} cropOf={cropOf} onConfirm={(items, meta) => (meta ? onPairConfirm(items, meta) : onGroupConfirm(items))} />
                        <div style={{ display: 'flex', gap: '4px 16px', flexWrap: 'wrap', alignItems: 'center', marginBottom: 8, fontSize: 12.5, color: 'var(--color-ink-3)' }}>
                            <label style={{ display: 'inline-flex', gap: 4, alignItems: 'center', cursor: 'pointer', fontSize: 13, color: 'var(--color-ink-2)' }}>
                                <input type="checkbox" checked={onlyOpen} onChange={e => { setOnlyOpen(e.target.checked); if (e.target.checked) setHiddenDone(new Set(Object.keys(done))); setPage(0); }} data-testid="only-open" />
                                只看还没回应的
                            </label>
                            <span data-testid="ref-disclaimer">机器与 AI 的判断仅供参考，以图为准</span>
                            <details>
                                <summary style={{ cursor: 'pointer' }}>快捷键</summary>
                                <span data-testid="hotkey-hint" style={{ display: 'block', marginTop: 4, lineHeight: 1.7 }}>1–9 选候选 · r 正常字符 · n 非字 · c 切分错误 · z 小注 · g 符号篆字 · d 破损阙字 · o 其他（选中后点「确认」才交）· j／k 下一张／上一张</span>
                            </details>
                        </div>
                        {classCounts.length > 1 && (
                            <div data-testid="class-filter" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
                                <button type="button" aria-pressed={!clsFilter} onClick={() => { setClsFilter(null); setPage(0); }} className={BTN_CLASS} style={btnStyle('small', !clsFilter)}>全部 {cells.length}</button>
                                {classCounts.map(([k, n]) => (
                                    <button key={k} type="button" aria-pressed={clsFilter === k} onClick={() => { setClsFilter(k); setPage(0); }} className={BTN_CLASS} title={actionGroupLabel(k).hint}
                                        style={btnStyle('small', clsFilter === k)}>{actionGroupLabel(k).name} {n}</button>
                                ))}
                            </div>
                        )}
                        <ul style={{ padding: 0 }}>
                            {slice.map((cell, i) => {
                                const sg = stackOf.get(cell.a);
                                if (sg && sg[0].a !== cell.a) return null;   // 叠格组的后几个并进第一张卡里
                                const v = volOf(cell);
                                const info = loaded[v];
                                const vcord = info?.cord ?? null;
                                const crop = resolveCrop(cell, vcord);
                                const head = merged && (i === 0 || volOf(slice[i - 1]) !== v)
                                    ? <li key={`vh-${i}-${v}`} data-testid="vol-head" className="sticky top-[var(--nav-h)] z-10 -mx-1 mb-2 mt-3 flex list-none items-baseline justify-between border-b px-1 py-1.5 text-[15px]"
                                        style={{ backgroundColor: 'var(--color-paper)', borderColor: 'var(--color-tint-2)', color: 'var(--color-ink)' }}>
                                        <b>{tocTitle.get(v) ?? volTitle(v, info?.chapterTitle)}</b>
                                        <span className="text-[13px]" style={{ color: 'var(--color-ink-3)' }}>剩 {cells.filter(c => volOf(c) === v && !done[c.a]).length} 格</span>
                                    </li> : null;
                                if (sg) {
                                    const members: StackMember[] = sg.map(m => {
                                        const mi = loaded[volOf(m)];
                                        const mc = resolveCrop(m, mi?.cord ?? null);
                                        return { cell: m, crop: mc, imageUrl: mc ? images.get(imgKey(volOf(m), mc.seq))?.hires ?? null : null, done: done[m.a], failedErr: failed[m.a] };
                                    });
                                    return <React.Fragment key={cell.a}>{head}<StackRow members={members} onSubmit={onSubmit} selected={sg.some(m => m.a === selected)} onSelect={setSel}
                                        onSplit={() => setSplitStacks(prev => new Set(prev).add(parseStackKey(cell.a)!.base))} /></React.Fragment>;
                                }
                                return <React.Fragment key={cell.a}>{head}<CellRow cell={cell} crop={crop} neighbors={() => pageNeighbors(cell, vcord)} pageOnly={!crop && !!resolvePage(cell, vcord)} imageUrl={crop ? images.get(imgKey(v, crop.seq))?.hires ?? null : null} done={done[cell.a]} failedErr={failed[cell.a]} extra={renderExtra?.(cell)} onSubmit={onSubmit}
                                    context={info ? contextAround(info.order, info.pos, rawA(cell.a)) : null} pendingSet={info?.rawSet ?? EMPTY_SET} selected={cell.a === selected} onSelect={setSel} /></React.Fragment>;
                            })}
                        </ul>
                        {pages > 1 && (
                            <nav style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                                <button type="button" disabled={cur === 0} onClick={() => setPage(cur - 1)} className={BTN_CLASS} style={btnStyle('act', false, cur === 0)}>上一页</button>
                                <span>{cur + 1} / {pages}</span>
                                <button type="button" disabled={cur >= pages - 1} onClick={() => setPage(cur + 1)} className={BTN_CLASS} style={btnStyle('act', false, cur >= pages - 1)}>下一页</button>
                            </nav>
                        )}
                    </div>
                </div>
            )}
            </div>
            </div>
        </div>
        </>
    );
}
