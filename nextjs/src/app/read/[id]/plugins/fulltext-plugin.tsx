import { useEffect, useRef, useState } from 'react';
import type { CellDecoration, ReaderApi, ReaderPlugin } from 'book-index-ui/reader';
import { findHitInCells, parseFtParams, type FtParams } from '@/lib/fulltext/fulltext-locate';
import { useSiteT } from '@/i18n/use-site-t';

const ID = 'kyg:fulltext';
const LOCATE_TIMEOUT_MS = 10000;

/** 当前要标出的命中（插件是单例，阅读页同一时间只有一个阅读器） */
let highlight: { chapter: string; anchors: string[] } | null = null;

/** 测试用：清掉上一次的命中 */
export function resetFulltextHighlight() { highlight = null; }

const HIT: CellDecoration = { tone: 'accent', bg: 'rgba(176, 58, 46, 0.28)' };

/**
 * 阅读页的全文搜索定位：地址带 `?ft=<章>:<起>-<止>&ftq=<查询词>[&ftc=<命中前几个字>]` 且章号与当前章一致时，
 * 等正文出来，找到那一处命中，滚到视口中央、把命中的字标上底色，并在角上显示一条“全文搜索：‘查询词’”提示（可关，关了底色也去掉）。
 * 同一章有多处同样字句时，先按 `ftc`（搜索结果片段里命中前的几个字）认准是哪一处，再退到离 `起` 最近的一处。
 * 只走阅读器接口（cells／textCells、decorate、scrollTo；都找不到时退回 `locate({ text })` 只滚不标）。
 * `ftq`／`ftc` 是 URL 反射内容，只当文本用，不进 innerHTML。没有 `?ft` 时不渲染。
 */
export const fulltextPlugin: ReaderPlugin = {
    id: ID,
    decorate(api) {
        const chapter = api.ctx.chapterKey.replace(/\.[^.]+$/, '');
        if (!highlight || highlight.chapter !== chapter || !highlight.anchors.length) return undefined;
        const m = new Map<string, CellDecoration>();
        highlight.anchors.forEach((a, i) => m.set(a, i === 0 ? { ...HIT, focus: true } : HIT));
        return m;
    },
    overlay: (api) => <FulltextHint api={api} />,
};

function FulltextHint({ api, search }: { api: ReaderApi; search?: string }) {
    const t = useSiteT();
    // 挂载后再读地址：服务端渲染与首帧水合都是空，避免不一致
    const [ft, setFt] = useState<FtParams | null>(null);
    useEffect(() => { setFt(parseFtParams(search ?? window.location.search)); }, [search]);
    const [shown, setShown] = useState(true);
    const chapter = api.ctx.chapterKey.replace(/\.[^.]+$/, '');
    const active = !!ft && ft.chapter === chapter;

    // 正文渲染出来才找得到（对读章等格位出来，整理本／Markdown 等等文字渲染出来）：每 300ms 试一次，最多 10 秒；同一个 ft 只滚一次
    const apiRef = useRef(api);
    apiRef.current = api;
    const [done, setDone] = useState<string | null>(null);
    const once = ft ? `${ft.chapter}:${ft.start}:${ft.q}:${ft.ctx}` : null;
    useEffect(() => {
        if (!active || !ft || !ft.q || done === once) return;
        let stop = false;
        const started = Date.now();
        const tick = () => {
            if (stop) return;
            const a = apiRef.current;
            const seq = a.cells.length ? a.cells : a.textCells;
            const hit = findHitInCells(seq.map((c) => c.char), ft, (s) => a.convert(s));
            if (hit) {
                const anchors = seq.slice(hit.index, hit.index + hit.length).map((c) => c.anchor);
                highlight = { chapter: ft.chapter, anchors };
                a.refresh(ID);
                a.scrollTo(anchors[0], { block: 'center' });
                // 阅读器把整段顶到视口上方，命中常落在吸顶工具条下面不显眼：等滚完再把命中字挪到视口中间
                setTimeout(() => {
                    const r = apiRef.current.rectOf(anchors[0]);
                    if (r && typeof window !== 'undefined' && typeof window.scrollBy === 'function') window.scrollBy({ top: r.top - window.innerHeight / 2 });
                }, 600);
                setDone(once);
                return;
            }
            // 逐字序列里认不出（写法差异等）：退回阅读器按文字找第一处，只滚不标
            const mark = a.locate({ text: ft.q });
            if (mark) { a.scrollTo(mark, { block: 'center' }); setDone(once); return; }
            if (Date.now() - started < LOCATE_TIMEOUT_MS) timer = setTimeout(tick, 300);
        };
        let timer: ReturnType<typeof setTimeout> | undefined;
        tick();
        return () => { stop = true; clearTimeout(timer); };
    }, [active, ft, done, once]);

    const dismiss = () => {
        setShown(false);
        if (highlight) { highlight = null; api.refresh(ID); }
    };

    if (!active || !ft || !ft.q || !shown) return null;
    return (
        <div role="status" style={{ padding: '6px 10px', background: 'rgba(255,255,255,.95)', border: '1px solid #ccc', borderRadius: 6, fontSize: 13 }}>
            <span>{t('bookIndex.fulltext.locateHint', { q: ft.q })}</span>
            <button type="button" aria-label={t('bookIndex.fulltext.locateDismiss')} onClick={dismiss} style={{ marginLeft: 8 }}>×</button>
        </div>
    );
}
