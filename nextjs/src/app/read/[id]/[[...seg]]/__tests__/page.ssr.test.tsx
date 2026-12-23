/**
 * @jest-environment node
 *
 * overview#307 E 块：阅读页服务端——路径式地址按 manifest 与版本目录校验，查不到真 404，
 * 查不了时 canonical 回落到不带章号的地址；default 地址 308。
 * overview#322：页面是 ISR、不读查询串（旧查询串的换算只在中间件），条目与 manifest 两条取数链并行。
 */
import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { resetReadSeedMiss } from '@/lib/server/read-seed';
import { seedCallKey } from '../../reader-seed';

const mockGetCurrentJson = jest.fn<(rel: string) => Promise<unknown>>();
const mockGetLatest = jest.fn(async (): Promise<unknown> => ({ version: 'test' }));
const mockGetItem = jest.fn(async (id: string, _opts?: unknown): Promise<unknown> => ({ entry: { id, type: id === 'hixhd2h9bk4b' ? 'entity' : 'work', title: '直齋書錄解題' }, source: 'h1', version: 'h1:r' }));
const mockHead = jest.fn(async (_rel: string): Promise<{ text: string; truncated: boolean } | null> => null);
jest.mock('@/lib/server/item-data', () => ({
    getCurrentTextHeadServer: (rel: string) => mockHead(rel),
    getItemServer: (id: string, opts?: unknown) => mockGetItem(id, opts),
    getPromotionServer: async () => ({ status: 'absent' }),
    getLatestServer: () => mockGetLatest(),
    getCurrentJsonServer: (rel: string) => mockGetCurrentJson(rel),
    getCurrentTextServer: async (rel: string) => (rel.endsWith('/default/002.txt') ? '卷二正文' : null),
    getBookVersionServer: async () => null,
    getCurrentUrlServer: async (rel: string) => `https://data.test/current/${rel}?v=k1`,
}));
jest.mock('next/navigation', () => ({
    notFound: () => { throw new Error('NEXT_NOT_FOUND'); },
    redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); },
    permanentRedirect: (to: string) => { throw new Error(`REDIRECT ${to}`); },
}));
jest.mock('../../ReaderClient', () => () => null);

const ZHIZHAI = 'd59f2htm01du';
const MANIFEST = {
    id: ZHIZHAI,
    versions: [
        // default 取全文型：阅读页对「目录型 default ＋ 全文版」的过滤另有用例（lib/__tests__/reader-manifest.test.ts、ReaderVersions.test.tsx，overview#456）
        { key: 'default', kind: 'transcription', label: '整理本', source: 'collated' },
        { key: 'wikisource', kind: 'transcription', label: '維基文庫', source: 'wikisource' },
        // 带版本名（edition_label，overview#307）
        { key: 'kanripo', kind: 'transcription', label: 'Kanripo', source: 'kanripo', edition_label: '四部叢刊本' },
    ],
};
// 对读章（char＋cord）：GUJI-631 preload；font_file／font_range：GUJI-701 生僻字子集（003 的 range 不合规）
const DUIDU_INDEX = { chapters: [
    { n: 2, file: '002', title: '易類', char_file: '002.char.json', cord_file: '002.cord.json', punct_file: '002.punct.json', entity_file: '../x.json', font_file: '002.font.woff2', font_range: 'U+348B,U+20201-20203' },
    { n: 3, file: '003', title: '書類', char_file: '003.char.json', font_file: '003.font.woff2', font_range: 'U+348B;}body{color:red' },
] };
const FILES: Record<string, unknown> = {
    [`items/${ZHIZHAI}/manifest.json`]: MANIFEST,
    [`items/${ZHIZHAI}/default/index.json`]: { chapters: [{ n: 1, file: '001', title: '經錄', has_json: true }, { n: 2, file: '002', title: '史錄', has_json: true }] },
    [`items/${ZHIZHAI}/default/002.json`]: { title: '史錄', sections: [] },
    // 默认版本本身就是维基文库转录（如伊尹）：title 不写版本名
    'items/d59f2evysmww/manifest.json': { id: 'd59f2evysmww', versions: [{ key: 'default', kind: 'transcription', label: '維基文庫', source_name: '維基文庫' }] },
    'items/d59f2evysmww/default/index.json': { chapters: [{ n: 1, file: '001', title: '伊尹' }] },
    [`items/${ZHIZHAI}/wikisource/index.json`]: { chapters: [{ n: 1, file: '001', title: '' }, { n: 2, file: '002', title: '卷二' }] },
    [`items/${ZHIZHAI}/kanripo/index.json`]: { chapters: [{ n: 1, file: '001', title: '卷一' }] },
    // 对读章（char＋cord）：GUJI-631 preload
    'items/96mid1ogzk/manifest.json': { id: '96mid1ogzk', versions: [{ key: 'default', kind: 'self_collated', label: '自校本' }] },
    'items/96mid1ogzk/default/index.json': DUIDU_INDEX,
};

describe('对读章 preload（GUJI-631）', () => {
    it('char／punct／cord 在页面里出 <link rel=preload as=fetch>，地址与浏览器端一致；不合规的文件名不出；不取 .txt', async () => {
        mockHead.mockClear();
        const tree = await pageTree(['002'], '96mid1ogzk');
        const kids = ([] as El[]).concat(tree.props.children).flat() as El[];
        const links = kids.filter((k) => k?.type === 'link' && k.props.as === 'fetch' && !isProofPreload(k)).map((k) => k.props);
        expect(links.map((l) => l.href)).toEqual([
            'https://data.test/current/items/96mid1ogzk/default/002.char.json?v=k1',
            'https://data.test/current/items/96mid1ogzk/default/002.punct.json?v=k1',
            'https://data.test/current/items/96mid1ogzk/default/002.cord.json?v=k1',
        ]);
        expect(links.every((l) => l.rel === 'preload' && l.as === 'fetch' && l.crossOrigin === 'anonymous')).toBe(true);
        // cord 只在宽屏 preload（窄屏书影栏收起、不取 cord，GUJI-700）
        expect(links.map((l) => l.media)).toEqual([undefined, undefined, '(min-width: 860px)']);
        expect(mockHead).not.toHaveBeenCalled();
    });

    it('章生僻字子集（GUJI-701）：字体 preload ＋ 一条 KygZi 的 @font-face 排在 body 里；font_range 不合规就不出', async () => {
        const tree = await pageTree(['002'], '96mid1ogzk');
        const kids = ([] as El[]).concat(tree.props.children).flat() as El[];
        const font = kids.find((k) => k?.type === 'link' && k.props.as === 'font')!.props;
        expect(font).toMatchObject({ rel: 'preload', type: 'font/woff2', crossOrigin: 'anonymous', href: 'https://data.test/current/items/96mid1ogzk/default/002.font.woff2?v=k1' });
        const css = kids.find((k) => k?.type === 'style')!.props.dangerouslySetInnerHTML.__html as string;
        expect(css.match(/@font-face/g)).toHaveLength(1);
        expect(css).toContain('font-family:"KygZi"');
        expect(css).toContain('src:url("https://data.test/current/items/96mid1ogzk/default/002.font.woff2?v=k1") format("woff2");unicode-range:U+348B,U+20201-20203}');

        const bad = ([] as El[]).concat((await pageTree(['003'], '96mid1ogzk')).props.children).flat() as El[];
        expect(bad.some((k) => k?.type === 'style' || (k?.type === 'link' && k.props.as === 'font'))).toBe(false);
    });

    it('不是对读章的普通章也出子集（GUJI-721）；切块的只 preload 第一块，每块一条 @font-face', async () => {
        FILES['items/96mid1ogzk/default/index.json'] = { chapters: [{ n: 4, file: '004', title: '詩類', font_file: '004.font.woff2', font_range: 'U+323B0', font_parts: [{ file: '004.font-2.woff2', range: 'U+20000-200FF' }] }] };
        try {
            const kids = ([] as El[]).concat((await pageTree(['004'], '96mid1ogzk')).props.children).flat() as El[];
            const fonts = kids.filter((k) => k?.type === 'link' && k.props.as === 'font').map((k) => k.props.href);
            expect(fonts).toEqual(['https://data.test/current/items/96mid1ogzk/default/004.font.woff2?v=k1']);
            const css = kids.find((k) => k?.type === 'style')!.props.dangerouslySetInnerHTML.__html as string;
            expect(css.match(/@font-face/g)).toHaveLength(2);
            expect(css).toContain('004.font-2.woff2?v=k1") format("woff2");unicode-range:U+20000-200FF}');
        } finally {
            FILES['items/96mid1ogzk/default/index.json'] = DUIDU_INDEX;
        }
    });

    it('有阅读器瘦身副本（GUJI-700）：cord／punct preload 副本地址，cord 仍只在宽屏', async () => {
        FILES['items/96mid1ogzk/default/index.json'] = { chapters: [{ n: 2, file: '002', title: '易類', char_file: '002.char.json', cord_file: '002.cord.json', punct_file: '002.punct.json', reader_cord_file: '002.cord.reader.json', reader_punct_file: '002.punct.reader.json' }] };
        try {
            const kids = ([] as El[]).concat((await pageTree(['002'], '96mid1ogzk')).props.children).flat() as El[];
            const links = kids.filter((k) => k?.type === 'link' && k.props.as === 'fetch' && !isProofPreload(k)).map((k) => k.props);
            expect(links.map((l) => [l.href.replace('https://data.test/current/items/96mid1ogzk/default/', ''), l.media])).toEqual([
                ['002.char.json?v=k1', undefined], ['002.punct.reader.json?v=k1', undefined], ['002.cord.reader.json?v=k1', '(min-width: 860px)'],
            ]);
        } finally {
            FILES['items/96mid1ogzk/default/index.json'] = DUIDU_INDEX;
        }
    });

    it('版本目录太大没随页面带（SEED_INDEX_MAX）：index.json 也 preload，排在对读数据前面；目录小的不出', async () => {
        const pad = 'x'.repeat(200 * 1024);
        FILES['items/96mid1ogzk/default/index.json'] = { chapters: [{ n: 2, file: '002', title: '易類', char_file: '002.char.json', cord_file: '002.cord.json', pad }] };
        try {
            const kids = ([] as El[]).concat((await pageTree(['002'], '96mid1ogzk')).props.children).flat() as El[];
            const links = kids.filter((k) => k?.type === 'link' && k.props.as === 'fetch' && !isProofPreload(k)).map((k) => k.props);
            expect(links.map((l) => l.href.replace('https://data.test/current/items/96mid1ogzk/default/', ''))).toEqual([
                'index.json?v=k1', '002.char.json?v=k1', '002.cord.json?v=k1',
            ]);
        } finally {
            FILES['items/96mid1ogzk/default/index.json'] = DUIDU_INDEX;
        }
        const small = ([] as El[]).concat((await pageTree(['002'], '96mid1ogzk')).props.children).flat() as El[];
        expect(small.some((k) => k?.type === 'link' && String(k.props.href).endsWith('/index.json?v=k1'))).toBe(false);
    });

    it('非对读章不出 preload', async () => {
        const tree = await pageTree(['002']);
        const kids = ([] as El[]).concat(tree.props.children).flat() as El[];
        expect(kids.filter((k) => k?.type === 'link' && !isProofPreload(k))).toHaveLength(0);
    });
});

async function meta(seg: string[] | undefined, id = ZHIZHAI) {
    const { generateMetadata } = await import('../page.ssr');
    return generateMetadata({ params: Promise.resolve({ id, seg }) });
}
type El = { type?: unknown; props: Record<string, any> };
/** 待审单总表的 preload（「正在校对」提示条用，每个阅读页都带），与对读数据的 preload 分开数 */
const isProofPreload = (k: El) => String(k.props.href).endsWith('/proof/index.json');
/** 页面渲染出的整棵（ReaderClient ＋ 计时 script） */
async function pageTree(seg: string[] | undefined, id = ZHIZHAI) {
    const { default: ReaderPage } = await import('../page.ssr');
    jest.spyOn(console, 'log').mockImplementation(() => {});
    return (await ReaderPage({ params: Promise.resolve({ id, seg }) })) as El;
}
/** 页面里的 ReaderClient 元素（overview#322 起页面外层多了一个 Fragment，装计时 script） */
async function page(seg: string[] | undefined, id = ZHIZHAI) {
    const tree = await pageTree(seg, id);
    const kids = ([] as El[]).concat(tree.props.children);
    return kids[0];
}
function timingOf(tree: El): string {
    const kids = ([] as El[]).concat(tree.props.children);
    const tag = kids.find((k) => k?.props?.id === 'kyg-render-timing');
    return JSON.parse(tag!.props.dangerouslySetInnerHTML.__html) as string;
}

beforeEach(() => {
    resetReadSeedMiss();
    mockGetLatest.mockReset();
    mockGetLatest.mockImplementation(async () => ({ version: 'test' }));
    mockGetCurrentJson.mockReset();
    mockGetCurrentJson.mockImplementation(async (rel) => FILES[rel] ?? null);
});

describe('阅读页 page.ssr（路径式地址）', () => {
    it.each(['assistant', 'assistant.md', 'roadmap_overview', 'typesetting.md'])('旧的说明页地址 /read/%s：200 提示页指向 /read/md/<名>（12-23 起不再 308），不查数据', async (id) => {
        const to = `/read/md/${id.replace(/\.md$/, '')}`;
        const m = await meta([], id);
        expect(m.alternates?.canonical).toBe(to);
        expect(m.robots).toEqual({ index: false, follow: true });
        const tree = await pageTree(undefined, id);
        expect(tree.props.to).toBe(to);
        expect(typeof tree.type === 'function' ? tree.type.name : '').toBe('RedirectNotice');
        expect(mockGetCurrentJson).not.toHaveBeenCalled();
    });

    it('/read/<id>：主版本第一章 200；canonical 指向第一章的全形，title 是「书名 · 章名 · 版本名」', async () => {
        const m = await meta([]);
        expect(m.alternates?.canonical).toBe(`/read/${ZHIZHAI}/001`);
        expect(m.title).toBe('直斋书录解题 · 经录');
        expect(m.robots).toBeUndefined();
        expect(String(m.alternates?.canonical)).not.toContain('?');
    });

    it("取条目走 prefer: 'current'（只要书名与跳转信息，overview#322 B1）", async () => {
        mockGetItem.mockClear();
        await meta([]);
        expect(mockGetItem).toHaveBeenCalledWith(ZHIZHAI, { prefer: 'current' });
    });

    it('/read/<id>/<章>：canonical 是本章；章名进 title 与 description', async () => {
        const m = await meta(['002']);
        expect(m.alternates?.canonical).toBe(`/read/${ZHIZHAI}/002`);
        expect(m.title).toBe('直斋书录解题 · 史录');
        // overview#581：description 取首章正文开头（首屏数据里的 md），不再是所有章都一样的模板句
        expect(m.description).toBe('直斋书录解题史录：卷二正文');
    });

    it('取不到本章正文（首屏数据没有 md）：description 回落模板句，不留半截', async () => {
        const m = await meta(['001']);
        expect(m.description).toBe('直斋书录解题经录，在线阅读。');
    });

    it('默认版本就是维基文库转录：title、description 都不写版本名', async () => {
        const m = await meta(['001'], 'd59f2evysmww');
        expect(m.title).toBe('直斋书录解题 · 伊尹');
        expect(String(m.description)).not.toContain('維基文庫');
    });

    it('其他版本：/read/<id>/<key> 与 /read/<id>/<key>/<章>；目录里章名为空回落「卷N」', async () => {
        expect((await meta(['wikisource'])).alternates?.canonical).toBe(`/read/${ZHIZHAI}/wikisource/001`);
        expect((await meta(['wikisource'])).title).toBe('直斋书录解题 · 卷1 · 维基文库');
        const m = await meta(['wikisource', '002']);
        expect(m.alternates?.canonical).toBe(`/read/${ZHIZHAI}/wikisource/002`);
        expect(m.title).toBe('直斋书录解题 · 卷二 · 维基文库');
    });

    it('版本有 edition_label：title、og:title、description 写「版本名 · 来源名」（overview#307）', async () => {
        const m = await meta(['kanripo']);
        expect(m.title).toBe('直斋书录解题 · 卷一 · 四部丛刊本 · Kanripo');
        expect((m.openGraph as { title?: string }).title).toBe(m.title);
        expect(String(m.description)).toContain('四部丛刊本 · Kanripo');
    });

    it('地址里写了 default：200 提示页指向不带 default 的形式，元数据与页面都一样', async () => {
        expect((await pageTree(['default'])).props.to).toBe(`/read/${ZHIZHAI}`);
        expect((await meta(['default', '002'])).alternates?.canonical).toBe(`/read/${ZHIZHAI}/002`);
        expect((await pageTree(['default', '002'])).props.to).toBe(`/read/${ZHIZHAI}/002`);
        expect(mockGetCurrentJson).not.toHaveBeenCalled();
    });

    it('旧参数 ?kind=…（原中间件 308）：页面带一个只含 key／kind／source 的 LegacyReaderQuery 交给浏览器换算', async () => {
        const kids = ([] as El[]).concat((await pageTree(['002'])).props.children).flat() as El[];
        const q = kids.find((k) => k && typeof k.type === 'function' && k.type.name === 'LegacyReaderQuery');
        expect(q?.props.id).toBe(ZHIZHAI);
        for (const v of q!.props.versions as Record<string, unknown>[]) expect(Object.keys(v).sort()).toEqual(['key', 'kind', 'source']);
    });

    it.each([['999'], ['wikisource', '009'], ['nonesuch'], ['nonesuch', '001']])('乱填的地址 %j：真 404 且 noindex，不出自指 canonical', async (...seg) => {
        const m = await meta(seg);
        expect(m.robots).toEqual({ index: false, follow: false });
        expect(m.alternates).toBeUndefined();
        await expect(page(seg)).rejects.toThrow('NEXT_NOT_FOUND');
    });

    it.each([['Bad_Key'], ['manifest'], ['a', 'b', 'c'], ['wikisource', 'abc']])('形态不对的地址 %j：真 404', async (...seg) => {
        await expect(page(seg)).rejects.toThrow('NEXT_NOT_FOUND');
    });

    it('条目没有站内文本（没有 manifest）：work／book 渲染 200 提示页，不调 redirect（ISR 里抛 redirect 会双 Location，GUJI-358）；人物等类型仍是真 404', async () => {
        mockGetCurrentJson.mockResolvedValue(null);
        const html = (t: El) => JSON.stringify((t.type as (p: unknown) => unknown)(t.props)); // 展开提示页组件
        const tree = await pageTree([]);
        expect(html(tree)).toContain(`/item/${ZHIZHAI}`);
        expect(html(tree)).toContain('refresh');
        expect(html(await pageTree(['wikisource', '002']))).toContain(`/item/${ZHIZHAI}`);
        await expect(page([], 'hixhd2h9bk4b')).rejects.toThrow('NEXT_NOT_FOUND');
        // book 类（988… 文淵閣本等只挂外链文本的）同样
        mockGetItem.mockResolvedValueOnce({ entry: { id: '988g0h7gnn', type: 'book', title: '易林' }, source: 'h1', version: 'h1:r' });
        expect(html(await pageTree([], '988g0h7gnn'))).toContain('/item/988g0h7gnn');
    });

    it('无站内文本页：metadata 为 noindex、canonical 指详情页；页面与 metadata 都不产生 redirect（一次请求不会抛出 redirect）', async () => {
        mockGetCurrentJson.mockResolvedValue(null);
        const m = await meta([]);
        expect(m.robots).toMatchObject({ index: false });
        expect(m.alternates?.canonical).toBe(`/item/${ZHIZHAI}`);
        mockGetCurrentJson.mockResolvedValue(null);
        await expect(pageTree([])).resolves.toBeTruthy(); // 没有 REDIRECT 抛出
    });

    it('条目不存在：真 404（不跳详情页）；有 manifest 但版本／章乱填：仍真 404（GUJI-358 不放宽）', async () => {
        mockGetItem.mockResolvedValueOnce(null);
        mockGetCurrentJson.mockResolvedValue(null);
        await expect(page([], 'd59fzzzzzzzz')).rejects.toThrow('NEXT_NOT_FOUND');
        mockGetCurrentJson.mockImplementation(async (rel) => FILES[rel] ?? null);
        await expect(page(['wikisource', '999'])).rejects.toThrow('NEXT_NOT_FOUND');
        await expect(page(['nosuchkey'])).rejects.toThrow('NEXT_NOT_FOUND');
    });

    it('查不了（网络错）：照常渲染，canonical 回落到不带章号的地址', async () => {
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        mockGetCurrentJson.mockRejectedValue(new Error('HTTP 502'));
        const m = await meta(['wikisource', '002']);
        expect(m.alternates?.canonical).toBe(`/read/${ZHIZHAI}/wikisource`);
        await expect(page(['wikisource', '002'])).resolves.toBeTruthy();
    });

    it('首屏数据随页面交给 ReaderClient（WEB2）：manifest、版本目录、本章 md 与 json', async () => {
        const el = (await page(['002'])) as { props: { initial: unknown; seed: { calls?: Record<string, unknown> } } };
        expect(el.props.initial).toEqual({ key: undefined, chapter: '002' });
        const calls = el.props.seed.calls ?? {};
        expect(Object.values(calls)).toEqual([MANIFEST, FILES[`items/${ZHIZHAI}/default/index.json`], { md: '卷二正文', json: { title: '史錄', sections: [] } }]);
    });

    it('服务端直出首章正文与上下章真链接（overview#581 方案 A 第 3 项）：lead 里是本章 md 的段落，不含别的章', async () => {
        const el = (await page(['002'])) as { props: { lead?: { paragraphs: string[]; truncated: boolean; selfHref: string; prev?: { href: string; label: string }; next?: unknown; itemHref: string } } };
        expect(el.props.lead).toMatchObject({
            paragraphs: ['卷二正文'],
            truncated: false,
            selfHref: `/read/${ZHIZHAI}/002`,
            prev: { href: `/read/${ZHIZHAI}/001`, label: '上一章：經錄' },
            itemHref: `/item/${ZHIZHAI}`,
        });
        expect(el.props.lead?.next).toBeUndefined(); // 最后一章没有下一章
    });

    it('本章没有正文（首屏数据没有 md）：不出 lead，回落到现状', async () => {
        const el = (await page(['001'])) as { props: { lead?: unknown } };
        expect(el.props.lead).toBeUndefined();
    });

    it('大章（种子没有正文）：另取章首片段做 lead，被截断时给「继续阅读」（overview#586）', async () => {
        mockHead.mockClear();
        mockHead.mockResolvedValueOnce({ text: '章首第一段。\n\n章首第二段。', truncated: true });
        const el = (await page(['001'])) as { props: { lead?: { paragraphs: string[]; truncated: boolean } } };
        expect(mockHead).toHaveBeenCalledTimes(1);
        expect(mockHead).toHaveBeenCalledWith(`items/${ZHIZHAI}/default/001.txt`);
        expect(el.props.lead?.paragraphs).toEqual(['章首第一段。', '章首第二段。']);
        expect(el.props.lead?.truncated).toBe(true);
    });

    it('种子已有正文：章首片段的结果不用（lead 取种子里的正文）', async () => {
        mockHead.mockClear();
        mockHead.mockResolvedValueOnce({ text: '不该出现的片段', truncated: true });
        const el = (await page(['002'])) as { props: { lead?: { paragraphs: string[]; truncated: boolean } } };
        expect(mockHead).toHaveBeenCalledWith(`items/${ZHIZHAI}/default/002.txt`); // 并行发出，结果被丢弃
        expect(el.props.lead?.paragraphs).toEqual(['卷二正文']);
        expect(el.props.lead?.truncated).toBe(false);
    });

    it('没给章号：落实到第一章交给阅读器；其他版本带 key', async () => {
        const a = (await page([])) as { props: { initial: unknown } };
        expect(a.props.initial).toEqual({ key: undefined, chapter: '001' });
        const b = (await page(['wikisource'])) as { props: { initial: unknown } };
        expect(b.props.initial).toEqual({ key: 'wikisource', chapter: '001' });
    });

    it('首屏数据取不了：照常渲染，seed 为空，交给浏览器取', async () => {
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        mockGetCurrentJson.mockRejectedValue(new Error('HTTP 502'));
        const el = (await page([])) as { props: { seed: unknown } };
        expect(el.props.seed).toEqual({});
    });

    it('ISR（overview#322）：revalidate 1 天、构建时不预渲染；不再 force-dynamic', async () => {
        const mod: Record<string, unknown> = await import('../page.ssr');
        expect(mod.dynamic).toBeUndefined();
        expect(mod.revalidate).toBe(86400);
        expect(mod.dynamicParams).toBe(true);
        await expect((mod.generateStaticParams as () => Promise<unknown[]>)()).resolves.toEqual([]);
    });

    it('条目与 manifest 两条取数链并行：条目还没回来，manifest 已经在取（overview#322）', async () => {
        let release: (v: unknown) => void = () => {};
        mockGetItem.mockImplementationOnce(() => new Promise((r) => { release = r; }));
        const p = page(['002']);
        await new Promise((r) => setTimeout(r, 0));
        expect(mockGetCurrentJson).toHaveBeenCalledWith(`items/${ZHIZHAI}/manifest.json`);
        release({ entry: { id: ZHIZHAI, type: 'work', title: '直齋書錄解題' }, source: 'h1', version: 'h1:r' });
        await expect(p).resolves.toBeTruthy();
    });

    it('被并条目：跳到目标的阅读页（同一版本与章）', async () => {
        mockGetItem.mockResolvedValueOnce({ entry: { id: ZHIZHAI, merged_into: 'd59f2evs8ni8' }, source: 'h1', version: 'h1:r' });
        // 12-21：不抛 redirect（ISR 未命中会写双 Location，中间件现查又让命中也慢），出 200 的提示页，浏览器自己跳
        const tree = await pageTree(['wikisource', '002']);
        expect(tree.props.to).toBe('/read/d59f2evs8ni8/wikisource/002');
        expect(typeof tree.type === 'function' ? tree.type.name : '').toBe('RedirectNotice');
    });

    it('每个阅读页都预载待审单总表（提示条晚到会把阅读器下推，CLS）', async () => {
        const kids = ([] as El[]).concat((await pageTree(['002'])).props.children);
        const proof = kids.filter((k) => k?.type === 'link' && isProofPreload(k));
        expect(proof).toHaveLength(1);
        expect(proof[0].props).toMatchObject({ rel: 'preload', as: 'fetch', crossOrigin: 'anonymous' });
    });

    it('被并条目：元数据 noindex、canonical 指向目标阅读页', async () => {
        mockGetItem.mockResolvedValueOnce({ entry: { id: ZHIZHAI, merged_into: 'd59f2evs8ni8' }, source: 'h1', version: 'h1:r' });
        const m = await meta(['wikisource', '002']);
        expect(m.robots).toEqual({ index: false, follow: true });
        expect(m.alternates?.canonical).toBe('/read/d59f2evs8ni8/wikisource/002');
    });

    it('overview#322 方案 D：首次渲染分段计时写进不渲染的 script（Server-Timing 语法），并打一行函数日志', async () => {
        const logs: string[] = [];
        const tree = await pageTree(['002']);
        (console.log as unknown as jest.Mock).mock.calls.forEach((c) => logs.push(String(c[0])));
        const t = timingOf(tree);
        for (const name of ['item', 'check', 'redirect', 'preload', 'total']) expect(t).toMatch(new RegExp(`(^|, )${name};dur=\\d+`));
        expect(t).toMatch(/inst;desc="req=\d+ up=\d+s"$/);
        // 日志第一段不一定是 item：各段按完成先后记，latest.json 那一跳通常最先完成
        expect(logs.some((l) => l.startsWith(`[reader-timing] /read/${ZHIZHAI}/002 `) && /(^| |, )item;dur=\d+/.test(l))).toBe(true);
    });

    it('overview#345 PR①：再细分到每一跳——latest.json、manifest、目录 index、首章 txt 各记一段', async () => {
        const t = timingOf(await pageTree(['002']));
        for (const name of ['latest', 'h:manifest', 'h:index', 'h:chapter-txt']) expect(t).toMatch(new RegExp(`(^|, )${name};dur=\\d+`));
    });

    describe('overview#345 PR②：投机预取（index 与首章先发，与 manifest 并行）', () => {
        const HID = 'd59f2zzzspec';
        const HIDDEN_MANIFEST = {
            id: HID,
            versions: [
                // 目录型 default 在有全文版时被阅读页隐藏 → 主版本是 wikisource，猜 default 会猜错
                { key: 'default', kind: 'collated', label: '整理本' },
                { key: 'wikisource', kind: 'transcription', label: '維基文庫', source_name: '維基文庫' },
            ],
        };
        const withFiles = (extra: Record<string, unknown>) => {
            mockGetCurrentJson.mockImplementation(async (rel) => ({ ...FILES, ...extra })[rel] ?? null);
        };
        const callsOf = () => mockGetCurrentJson.mock.calls.map((c) => c[0]);

        it('没写版本也没写章：index 在 manifest 回来之前就已发出，且每个地址只取一次', async () => {
            let indexSeenWhenManifestResolved = false;
            mockGetCurrentJson.mockImplementation(async (rel) => {
                if (rel === `items/${ZHIZHAI}/manifest.json`) {
                    await new Promise((r) => setTimeout(r, 15));
                    indexSeenWhenManifestResolved = callsOf().includes(`items/${ZHIZHAI}/default/index.json`);
                }
                return FILES[rel] ?? null;
            });
            const el = (await page([])) as { props: { initial: { key?: string; chapter: string } } };
            expect(indexSeenWhenManifestResolved).toBe(true);
            expect(el.props.initial).toEqual({ key: undefined, chapter: '001' });
            expect(callsOf().filter((r) => r === `items/${ZHIZHAI}/default/index.json`)).toHaveLength(1);
            expect(callsOf().filter((r) => r === `items/${ZHIZHAI}/manifest.json`)).toHaveLength(1);
        });

        it('主版本不是 default（猜错）：预取被忽略，按 manifest 取 wikisource 的 index 与章，渲染结果与没预取时一致', async () => {
            withFiles({
                [`items/${HID}/manifest.json`]: HIDDEN_MANIFEST,
                [`items/${HID}/default/index.json`]: { chapters: [{ n: 1, file: '001', title: '目录型' }] },
                [`items/${HID}/wikisource/index.json`]: { chapters: [{ n: 1, file: '001', title: '序' }, { n: 2, file: '002', title: '卷二' }] },
            });
            const el = (await page([], HID)) as { props: { initial: { key?: string; chapter: string }; seed: { calls?: Record<string, unknown> } } };
            expect(el.props.initial).toEqual({ key: undefined, chapter: '001' });
            // 猜的 default/index.json 发了（白发），真正用的是 wikisource 的
            expect(callsOf()).toContain(`items/${HID}/default/index.json`);
            expect(callsOf()).toContain(`items/${HID}/wikisource/index.json`);
            const idx = el.props.seed.calls?.[seedCallKey('getTextIndex', HID, 'wikisource')] as { chapters: { title: string }[] } | undefined;
            expect(idx?.chapters.map((c) => c.title)).toEqual(['序', '卷二']);
            expect(Object.keys(el.props.seed.calls ?? {}).some((k) => k.includes('default'))).toBe(false);
            const m = await meta([], HID);
            expect(m.alternates?.canonical).toBe(`/read/${HID}/001`);
        });

        it('预取失败：照常取一次，页面不受影响（与没预取时一样）', async () => {
            let failedOnce = false;
            mockGetCurrentJson.mockImplementation(async (rel) => {
                if (rel === `items/${ZHIZHAI}/default/index.json` && !failedOnce) { failedOnce = true; throw new Error('HTTP 502'); }
                return FILES[rel] ?? null;
            });
            const el = (await page([])) as { props: { initial: { key?: string; chapter: string } } };
            expect(failedOnce).toBe(true);
            expect(el.props.initial).toEqual({ key: undefined, chapter: '001' });
            expect(callsOf().filter((r) => r === `items/${ZHIZHAI}/default/index.json`)).toHaveLength(2);
        });

        it('预取的版本不存在（乱填 key）：仍是真 404，不因预取多出任何副作用', async () => {
            await expect(page(['nonesuch'])).rejects.toThrow('NEXT_NOT_FOUND');
            expect(callsOf()).toContain(`items/${ZHIZHAI}/nonesuch/index.json`);
        });
    });

    describe('overview#345 方案 B：read-seed.json（latest.readSeed===1 才启用，失败一律回退）', () => {
        const seedFor = (id: string, over: Record<string, unknown> = {}) => ({
            v: 1,
            manifest: FILES[`items/${id}/manifest.json`],
            primary: { key: 'default', index: FILES[`items/${id}/default/index.json`] },
            ...over,
        });
        const SEED_PATH = `items/${ZHIZHAI}/read-seed.json`;
        const calls = () => mockGetCurrentJson.mock.calls.map((c) => c[0]);
        const withSeed = (seed: unknown | Error | null, latest: unknown = { version: 'test', readSeed: 1 }) => {
            mockGetLatest.mockImplementation(async () => latest);
            mockGetCurrentJson.mockImplementation(async (rel) => {
                if (rel === SEED_PATH) { if (seed instanceof Error) throw seed; return seed; }
                return FILES[rel] ?? null;
            });
        };
        /** 页面渲染结果里与读者可见内容相关的部分：首屏 initial、seed 种子 */
        const rendered = async (seg: string[]) => {
            const el = (await page(seg)) as { props: { initial: unknown; seed: unknown; bookTitle: unknown } };
            return { initial: el.props.initial, seed: el.props.seed, bookTitle: el.props.bookTitle, meta: await meta(seg) };
        };
        const baseline = async (seg: string[]) => {
            mockGetLatest.mockImplementation(async () => ({ version: 'test' }));
            mockGetCurrentJson.mockImplementation(async (rel) => FILES[rel] ?? null);
            return rendered(seg);
        };

        it('seed 命中：manifest 与主版本 index 不再单独请求，渲染结果与没有 seed 时完全一致', async () => {
            const want = await baseline([]);
            mockGetCurrentJson.mockClear();
            withSeed(seedFor(ZHIZHAI));
            const got = await rendered([]);
            expect(got).toEqual(want);
            expect(calls().filter((r) => r === SEED_PATH).length).toBeGreaterThanOrEqual(1);
            expect(calls()).not.toContain(`items/${ZHIZHAI}/manifest.json`);
            expect(calls()).not.toContain(`items/${ZHIZHAI}/default/index.json`);
        });

        it('开关没开（latest 没有 readSeed／不是 1）：不请求 seed，读法与 #371 一致', async () => {
            for (const latest of [{ version: 'test' }, { readSeed: 0 }, { readSeed: '1' }, { readSeed: 2 }, null]) {
                mockGetCurrentJson.mockClear();
                withSeed(seedFor(ZHIZHAI), latest);
                await page([]);
                expect(calls()).not.toContain(SEED_PATH);
                expect(calls()).toContain(`items/${ZHIZHAI}/manifest.json`);
            }
        });

        it.each([
            ['404（没有这个条目的 seed）', null],
            ['取数抛错', new Error('HTTP 503')],
            ['不是对象', 'oops'],
            ['v 不认识', (id: string) => seedFor(id, { v: 2 })],
            ['manifest.id 对不上', (id: string) => seedFor(id, { manifest: { ...(FILES[`items/${id}/manifest.json`] as object), id: 'other' } })],
            ['主版本 key 不在 manifest 里', (id: string) => seedFor(id, { primary: { key: 'nonesuch', index: FILES[`items/${id}/default/index.json`] } })],
            ['主版本 index 没有章', (id: string) => seedFor(id, { primary: { key: 'default', index: { chapters: [] } } })],
            ['主版本 index 的章里混了 null（Sourcery）', (id: string) => seedFor(id, { primary: { key: 'default', index: { chapters: [{ file: '001' }, null] } } })],
        ])('seed 不可用（%s）：回退成原来的取数，渲染逐字一致', async (_name, bad) => {
            const want = await baseline([]);
            mockGetCurrentJson.mockClear();
            withSeed(typeof bad === 'function' ? (bad as (id: string) => unknown)(ZHIZHAI) : bad);
            const got = await rendered([]);
            expect(got).toEqual(want);
            expect(calls()).toContain(`items/${ZHIZHAI}/manifest.json`);
            expect(calls()).toContain(`items/${ZHIZHAI}/default/index.json`);
        });

        it('seed 里的主版本与网站按 manifest 算出的主版本不一致：index 回退去取，结果与没有 seed 时一致', async () => {
            const HID = 'd59f2zzzspec';
            const manifest = { id: HID, versions: [{ key: 'default', kind: 'collated', label: '整理本' }, { key: 'wikisource', kind: 'transcription', label: '維基文庫', source_name: '維基文庫' }] };
            const files = {
                ...FILES,
                [`items/${HID}/manifest.json`]: manifest,
                [`items/${HID}/default/index.json`]: { chapters: [{ n: 1, file: '001', title: '目录型' }] },
                [`items/${HID}/wikisource/index.json`]: { chapters: [{ n: 1, file: '001', title: '序' }] },
            };
            mockGetCurrentJson.mockImplementation(async (rel) => (files as Record<string, unknown>)[rel] ?? null);
            const want = (await page([], HID)) as { props: { seed: unknown } };
            mockGetCurrentJson.mockClear();
            // seed 把 default 当主版本（与网站规则不一致：有 transcription 版时目录型 default 被隐藏，主版本是 wikisource）
            mockGetLatest.mockImplementation(async () => ({ readSeed: 1 }));
            mockGetCurrentJson.mockImplementation(async (rel) => {
                if (rel === `items/${HID}/read-seed.json`) return { v: 1, manifest, primary: { key: 'default', index: files[`items/${HID}/default/index.json`] } };
                return (files as Record<string, unknown>)[rel] ?? null;
            });
            const got = (await page([], HID)) as { props: { seed: unknown } };
            expect(got.props.seed).toEqual(want.props.seed);
            expect(mockGetCurrentJson.mock.calls.map((c) => c[0])).toContain(`items/${HID}/wikisource/index.json`);
        });

        it('地址指定了别的版本（/read/<id>/wikisource）：manifest 取自 seed，该版本的 index 照旧去取，结果一致', async () => {
            const want = await baseline(['wikisource']);
            mockGetCurrentJson.mockClear();
            withSeed(seedFor(ZHIZHAI));
            const got = await rendered(['wikisource']);
            expect(got).toEqual(want);
            expect(calls()).not.toContain(`items/${ZHIZHAI}/manifest.json`);
            expect(calls()).toContain(`items/${ZHIZHAI}/wikisource/index.json`);
        });

        it('地址指定了 seed 不带的版本：该版本的 index 与 seed 并行预取（不等 manifest 回来再发，Sourcery）', async () => {
            let manifestResolvedAfterIndexCall = false;
            mockGetLatest.mockImplementation(async () => ({ readSeed: 1 }));
            mockGetCurrentJson.mockImplementation(async (rel) => {
                if (rel === SEED_PATH) { await new Promise((r) => setTimeout(r, 10)); return seedFor(ZHIZHAI); }
                return FILES[rel] ?? null;
            });
            await page(['wikisource']);
            const order = calls();
            manifestResolvedAfterIndexCall = order.indexOf(`items/${ZHIZHAI}/wikisource/index.json`) !== -1;
            expect(manifestResolvedAfterIndexCall).toBe(true);
            // 预取在 seed 返回后立即发出，且只发一次（check 消费的就是这个预取）
            expect(order.filter((r) => r === `items/${ZHIZHAI}/wikisource/index.json`)).toHaveLength(1);
        });

        it('seed 命中时乱填版本 key 仍是真 404', async () => {
            withSeed(seedFor(ZHIZHAI));
            await expect(page(['nonesuch'])).rejects.toThrow('NEXT_NOT_FOUND');
        });
    });
});

