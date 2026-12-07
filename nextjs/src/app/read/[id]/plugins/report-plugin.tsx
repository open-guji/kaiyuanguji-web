import { useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { adaptPunctJson, loadReaderFiles, type ReaderApi, type ReaderPlugin } from 'book-index-ui';
import CharFixEntry from '@/components/CharFixEntry';
import SpanFixDialog from '@/components/SpanFixDialog';
import TextEditPanel, { TextEditReview } from '@/components/TextEditPanel';
import { buildParas, diffChapter, paraText, type EditItem, type EditPara, type EditPunct } from '@/lib/text-edit';
import { useSiteT } from '@/i18n/use-site-t';
import type { SiteT } from '@/i18n/translate';
import type { FeedbackContext } from '@/lib/feedback';
import { canFixChar, collectEntities, entityFileVersion, spanOfAnchors, VERSION_RE, type CharFixCtx, type CharFixEntity, type SpanSel } from '@/lib/charfix';
import { TEXT_FILE_BASE } from '@/lib/text-file';
import { collectU } from '@/lib/cell-u';

const ID = 'kyg:report';

/** 本章取到的改字材料（不含逐字表：那个由阅读器的 api.cells 给） */
interface ReportChapter {
    book: string;
    volume: string;
    chapter: string;
    textVersion: string;
    /** 标点线版本（章条目 punct_version，缺则 punct.json 的 version）；没有为空串 */
    punctVersion: string;
    /** 标点层（编辑正文用） */
    puncts: EditPunct[];
    /** 编辑稿的段，按 cells 引用缓存 */
    paras?: { cells: ReaderApi['cells']; list: EditPara[] };
    entities: CharFixEntity[];
    entityVersion: string;
    /** 格位 → 字格永久编号 u（char.json v0.6 必带） */
    u?: Map<string, number>;
    /** api.cells → 格位到原字，按 cells 引用缓存 */
    chars?: { cells: ReaderApi['cells']; map: Map<string, string> };
}

interface Snap {
    /** 点字浮条（改字入口） */
    bar: { cell: string; rect: DOMRect } | null;
    /** 「这段有问题」弹窗 */
    spanFix: { ctx: CharFixCtx; span: SpanSel } | null;
    /** 「复制」已点的那次选区（换选区后恢复） */
    copied: string | null;
    /**
     * 「编辑正文」：本章的段、打开时滚到第几段。
     * inline＝阅读版面里原地改（阅读器 api.edit，2026-12 起的 book-index-ui）；panel＝盖在上面的横排编辑稿（旧版阅读器的兜底）。
     */
    edit: { ctx: CharFixCtx; paras: EditPara[]; start: number; mode: 'inline' | 'panel' } | null;
    /** 原地编辑「检查改动」比出的改动；null＝还在改 */
    review: EditItem[] | null;
    /** 已提交成功、编辑已结束，只剩「已收到」页等读者关闭 */
    submitted?: boolean;
}

/** 阅读器原地编辑接口（book-index-ui 的 ReaderApi.edit，2026-12 加；旧版没有） */
interface InlineEdit {
    active: boolean;
    dirty: number;
    start(s: { paragraphs: ReadonlyArray<{ key: string; text: string; heading?: number; page?: number }>; focus?: string; hint?: string }): void;
    stop(): void;
    read(): Map<string, string>;
}
const inlineEditOf = (api: ReaderApi): InlineEdit | undefined => (api as unknown as { edit?: InlineEdit }).edit;

function createStore() {
    let snap: Snap = { bar: null, spanFix: null, copied: null, edit: null, review: null };
    const subs = new Set<() => void>();
    return {
        get: () => snap,
        subscribe: (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; },
        patch(p: Partial<Snap>) { snap = { ...snap, ...p }; subs.forEach(f => f()); },
    };
}

export interface ReportPluginOpts {
    /** 本页反馈上下文（书名 · 版本 · 章）；换章后会变，所以给取值函数 */
    getFeedbackContext: () => FeedbackContext;
    /** 打开通用反馈弹窗 */
    openFeedback: (a: { context: FeedbackContext; type: 'bug' }) => void;
    /** 站点文案（selectionActions 在 React 之外调用，拿不到 hook） */
    getT: () => SiteT;
    /** 测试注入 */
    fetchImpl?: typeof fetch;
}

/** 选中的格位 → 本章改字上下文（含逐字表）；本章没有对读数据返回 null */
function ctxOf(api: ReaderApi): CharFixCtx | null {
    const st = api.state<ReportChapter>(ID);
    if (!st) return null;
    if (!st.chars || st.chars.cells !== api.cells) st.chars = { cells: api.cells, map: new Map(api.cells.map(c => [c.anchor, c.char])) };
    return { book: st.book, volume: st.volume, chapter: st.chapter, textVersion: st.textVersion, punctVersion: st.punctVersion, chars: st.chars.map, u: st.u, entities: st.entities, entityVersion: st.entityVersion };
}

/** 本章编辑稿的段（按 cells 缓存）；没有对读数据为 null */
function parasOf(api: ReaderApi): EditPara[] | null {
    const st = api.state<ReportChapter>(ID);
    if (!st || !api.cells.length) return null;
    if (!st.paras || st.paras.cells !== api.cells) st.paras = { cells: api.cells, list: buildParas(api.cells, st.puncts) };
    return st.paras.list;
}

/** 读者正在看的那段：视口里第一个看得见的字所在的段。先隔 40 格抽查，再往回找到第一个；都量不到就从头 */
function visiblePara(api: ReaderApi, paras: readonly EditPara[]): number {
    const h = typeof window === 'undefined' ? 0 : window.innerHeight;
    const seen = (a: string) => { const r = api.rectOf(a); return !!r && r.bottom > 0 && r.top < h && r.width > 0; };
    const cells = api.cells;
    let hit = -1;
    for (let i = 0; i < cells.length; i += 40) if (seen(cells[i].anchor)) { hit = i; break; }
    if (hit < 0) return 0;
    for (let i = hit - 1; i >= Math.max(0, hit - 40); i--) { if (seen(cells[i].anchor)) hit = i; else break; }
    const a = cells[hit].anchor;
    const k = paras.findIndex((p) => p.cells.some((c) => c.anchor === a));
    return Math.max(0, k);
}

/**
 * 选字「复制 ｜ 報錯」与点字「改字／專名有誤」，作为阅读器插件：
 *   onChapter 取本章的文本版本与专名层；selectionActions 出浮条按钮；onCell.click 出点字浮条；overlay 放浮条与弹窗。
 * 不再监听 document 选区、不再用 closest('[data-char-id]')：选了哪些格、点了哪个字都由阅读器接口给。
 */
export function reportPlugin(o: ReportPluginOpts): ReaderPlugin {
    const store = createStore();
    return {
        id: ID,
        async onChapter(ctx) {
            const files = await loadReaderFiles(
                ctx.transport as never,
                { id: ctx.entryId, versionKey: ctx.versionKey, chapter: ctx.chapter as unknown as Record<string, unknown> },
                { cord: ctx.viewport === 'wide', textFileBase: TEXT_FILE_BASE },
            );
            if (!files?.char) return undefined;
            const chapter = ctx.chapter as unknown as { file?: string; text_version?: unknown; entity_version?: unknown };
            // 文本版本：章条目的 text_version，缺则 char.json 的 version；两处都没有（或不合口径）就是空串——不猜，改字入口照出但不收（浮条里说明）
            const textVersion = [chapter.text_version, (files.char as { version?: unknown } | null)?.version]
                .map(v => (v === undefined || v === null ? '' : String(v)))
                .find(v => VERSION_RE.test(v)) ?? '';
            const chap = ctx.chapter as unknown as { punct_version?: unknown };
            const punctVersion = [chap.punct_version, (files.punct as { version?: unknown } | null)?.version]
                .map(v => (typeof v === 'string' ? v : ''))
                .find(v => VERSION_RE.test(v)) ?? '';
            const declared = chapter.entity_version;
            const st: ReportChapter = {
                book: ctx.entryId,
                volume: String(chapter.file ?? ctx.chapterKey),
                chapter: String(ctx.chapterKey),
                textVersion,
                punctVersion,
                puncts: files.punct ? (adaptPunctJson(files.punct) as EditPunct[]) : [],
                entities: collectEntities(files.entity),
                entityVersion: typeof declared === 'string' && VERSION_RE.test(declared) ? declared : entityFileVersion(files.entity),
                u: collectU(files.char).byA,
            };
            return st;
        },
        selectionActions(sel, api) {
            const t = o.getT();
            const key = `${sel.anchors[0]}|${sel.anchors.length}`;
            const copied = store.get().copied === key;
            return [
                {
                    key: 'copy',
                    label: copied ? t('feedback.selection.copied') : t('feedback.selection.copy'),
                    onClick: () => {
                        // 复制按阅读顺序拼起来的字（经繁简偏好转换，同屏上看到的一致）；不受浮条里 500 字的截断
                        const all = sel.anchors.length > 0 ? api.convert(api.cells.filter(c => sel.anchors.includes(c.anchor)).map(c => c.char).join('')) : sel.text;
                        navigator.clipboard?.writeText(all).then(() => { store.patch({ copied: key }); api.refresh(); }, () => { /* 没给剪贴板权限就算了，系统菜单里还能复制 */ });
                    },
                },
                {
                    key: 'report',
                    label: t('feedback.selection.report'),
                    onClick: () => {
                        const ctx = ctxOf(api);
                        const span = ctx && canFixChar(ctx) ? spanOfAnchors(sel.anchors, ctx.chars) : null;
                        if (ctx && span) store.patch({ spanFix: { ctx, span } });
                        else {
                            // 走通用反馈时也带上选区首格的格位与 u，整理组好定位
                            const first = sel.anchors[0];
                            const u = first ? api.state<ReportChapter>(ID)?.u?.get(first) : undefined;
                            o.openFeedback({ context: { ...o.getFeedbackContext(), quote: sel.text, ...(first ? { cell: first } : {}), ...(u ? { u } : {}) }, type: 'bug' });
                        }
                    },
                },
            ];
        },
        // 「编辑正文」：工具条最右的主按钮（2026-12 改版：有底色、窄屏也留在工具条上）
        toolbar: {
            slot: 'primary',
            order: 50,
            render: (api) => <EditButton api={api} store={store} />,
        },
        onCell: {
            click(hit, api) {
                if (!ctxOf(api) || !hit.rect) { store.patch({ bar: null }); return; }
                store.patch({ bar: { cell: hit.anchor, rect: hit.rect } });
            },
        },
        overlay: (api) => <ReportLayer api={api} store={store} fetchImpl={o.fetchImpl} />,
    };
}

function ReportLayer({ api, store, fetchImpl }: { api: ReaderApi; store: ReturnType<typeof createStore>; fetchImpl?: typeof fetch }) {
    const snap = useSyncExternalStore(store.subscribe, store.get, store.get);
    const t = useSiteT();
    // 换章：点字浮条不跨章保留
    useEffect(() => { store.patch({ bar: null, edit: null, review: null, submitted: false }); }, [api.ctx.chapterKey, store]);
    const ctx = ctxOf(api);
    if (typeof document === 'undefined') return null;
    return createPortal(
        <>
            {snap.bar && ctx && <CharFixEntry target={snap.bar} ctx={ctx} fetchImpl={fetchImpl} onClose={() => store.patch({ bar: null })} />}
            {snap.spanFix && <SpanFixDialog t={t} ctx={snap.spanFix.ctx} span={snap.spanFix.span} fetchImpl={fetchImpl} onClose={() => store.patch({ spanFix: null })} />}
            {snap.edit?.mode === 'panel' && <TextEditPanel t={t} ctx={snap.edit.ctx} paras={snap.edit.paras} startPara={snap.edit.start} fetchImpl={fetchImpl} onClose={() => store.patch({ edit: null })} />}
            {snap.edit?.mode === 'inline' && snap.review && (
                <TextEditReview t={t} ctx={snap.edit.ctx} items={snap.review} fetchImpl={fetchImpl}
                    onBack={() => store.patch({ review: null })}
                    onSubmitted={() => { inlineEditOf(api)?.stop(); store.patch({ submitted: true }); }}
                    onDone={() => { inlineEditOf(api)?.stop(); store.patch({ edit: null, review: null, submitted: false }); }} />
            )}
        </>,
        document.body,
    );
}

function EditButton({ api, store }: { api: ReaderApi; store: ReturnType<typeof createStore> }) {
    const t = useSiteT();
    const snap = useSyncExternalStore(store.subscribe, store.get, store.get);
    const ctx = ctxOf(api);
    // 原地编辑中：主按钮的位置换成「编辑中 · 已改 N 段 ｜ 取消 ｜ 检查改动」，就在工具条上，不盖正文
    if (snap.edit?.mode === 'inline' && inlineEditOf(api) && !snap.submitted) return <InlineEditBar api={api} store={store} />;
    if (!ctx || !api.cells.length) return null; // 本章没有逐字文本（整理本、Markdown）：不出
    const ok = canFixChar(ctx);
    const inline = inlineEditOf(api);
    return (
        <button
            type="button"
            className="bim-rd-primary"
            data-testid="text-edit-open"
            disabled={!ok}
            title={ok ? t('charfix.edit.buttonTitle') : t('charfix.edit.noVersion')}
            aria-pressed={inline?.active || undefined}
            onClick={() => {
                if (inline?.active) { document.querySelector<HTMLElement>('[data-edit-key]')?.focus(); return; } // 已在原地编辑：回到正文
                const paras = parasOf(api);
                if (!paras?.length) return;
                const start = visiblePara(api, paras);
                if (inline) {
                    inline.start({ paragraphs: paras.map((p, i) => ({ key: String(i), text: paraText(p), heading: p.heading, page: pageOf(p) })), focus: String(start), hint: t('charfix.edit.inlineHint') });
                    store.patch({ bar: null, spanFix: null, review: null, submitted: false, edit: { ctx, paras, start, mode: 'inline' } });
                } else {
                    store.patch({ bar: null, spanFix: null, edit: { ctx, paras, start, mode: 'panel' } });
                }
            }}
        >
            <PenIcon />
            <span>{inline?.active ? t('charfix.edit.active') : t('charfix.edit.button')}</span>
        </button>
    );
}

/** 段首字所在的书影页（格位 `页:列:序` 的页）；量不到不给 */
function pageOf(p: EditPara): number | undefined {
    const n = parseInt(p.cells[0]?.anchor.split(':')[0] ?? '', 10);
    return Number.isFinite(n) && n > 0 ? n : undefined;
}

function PenIcon() {
    return (
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M11.2 2.3a1.5 1.5 0 0 1 2.1 0l.4.4a1.5 1.5 0 0 1 0 2.1L6 12.5 2.5 13.5l1-3.5 7.7-7.7Z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
        </svg>
    );
}

/**
 * 原地编辑时工具条最右的一组：「编辑中 · 已改 N 段 ｜ 取消（有改动要点两次）｜ 检查改动」。
 * 检查改动＝读回改过的段，与原文比出差异，交给 TextEditReview（浮层）；交完退出编辑。
 */
function InlineEditBar({ api, store }: { api: ReaderApi; store: ReturnType<typeof createStore> }) {
    const snap = useSyncExternalStore(store.subscribe, store.get, store.get);
    const t = useSiteT();
    const inline = inlineEditOf(api);
    const [confirmDiscard, setConfirmDiscard] = useState(false);
    const edit = snap.edit;
    const dirty = inline?.dirty ?? 0;
    useEffect(() => { setConfirmDiscard(false); }, [dirty]);
    // 阅读器那边退出了（换章、换版本）：这边也收起
    const active = !!inline?.active;
    useEffect(() => { if (!active && !store.get().submitted) store.patch({ edit: null, review: null }); }, [active, store]);
    if (!edit || !inline) return null;
    const close = () => { inline.stop(); store.patch({ edit: null, review: null }); };
    const cancel = () => {
        if (dirty && !confirmDiscard) { setConfirmDiscard(true); return; }
        close();
    };
    const review = () => {
        const edited = new Map<number, string>();
        inline.read().forEach((text, key) => edited.set(Number(key), text));
        const uOf = (a: string) => edit.ctx.u?.get(a);
        store.patch({ review: diffChapter(edit.paras, edited, uOf) });
    };
    return (
        <span className="og-te-tb" role="toolbar" aria-label={t('charfix.edit.title')} data-testid="text-edit-bar">
            <span className="og-te-tb-state" title={t('charfix.edit.inline')}>
                <span className="og-te-tb-dot" aria-hidden="true" />
                {t('charfix.edit.active')}
                {dirty > 0 && <span className="og-te-bar-n">{' · '}{t('charfix.edit.dirty', { n: dirty })}</span>}
            </span>
            <button type="button" className="bim-rd-t og-te-tb-cancel" onClick={cancel}>{confirmDiscard ? t('charfix.edit.discard') : t('charfix.edit.cancel')}</button>
            <button type="button" className="bim-rd-primary" onClick={review} disabled={!dirty}>{t('charfix.edit.review')}</button>
        </span>
    );
}
