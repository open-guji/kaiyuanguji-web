/**
 * 新架构（全栈：/item/<id> 服务端渲染＋中间件跳转＋sitemap 分片）特有的行为。
 *
 * 切域名（www 从静态导出换成全栈）之前，这几件事只在 staging 与 ssr-test 上存在，
 * 老用例一条都不碰：它们都从 /book-index?id= 进、在浏览器里等客户端渲染。
 * 而切域名真正要保住的是**搜索引擎和外链看到的东西**——服务端 HTML 里的书名与
 * 头部、旧地址 308 到新地址、被并条目归到目标、查无此条给真 404。这些全是纯
 * HTTP 可判的，所以放在契约层：不开浏览器，几秒跑完（CI 时长预算 1 分钟）。
 *
 * **只读**：ssr-test 接的是正式 KV，本文件不提交反馈、不上报错误、不登录。
 *
 * 站点形态（全栈与否、该不该 noindex、canonical 指向谁）见 fixtures/site-profile.ts。
 *
 * 2026-09-28 实测两站相同的两个站点问题，已由 FX1 修掉，这里改成断言守住：
 *   · 被并条目 308 的 Location 曾是「/item/<目标>, /item/<目标>」（Next 的 ISR 页面抛 redirect
 *     会把 Location 写两遍，vercel/next.js#82117；EdgeOne 拼成一行）——12-21 起页面出 200 提示页（meta refresh），不再有 Location。
 *   · /sitemap.xml（索引里的「静态页」那一片）曾带 11 万余条旧的 /book-index?id= 地址，
 *     与条目分片重复——全栈构建的 sitemap.ts 现只列静态页。
 */
import { test, expect, type APIRequestContext, type APIResponse } from '../fixtures/test';
import { ANCHORS, DATA_BASE, TARGET } from '../fixtures/anchors';
import { SITE } from '../fixtures/site-profile';
import { dataUrl, fetchLatest, versionKey } from '../fixtures/version';
import { requireNewTextData, requireUiVersion } from '../fixtures/preconditions';

/* ------------------------------------------------------------------ *
 * 样本（档位 3：经典条目，与 ui/ 现有用例同一批，已由 perf-ids 闸看着）
 * ------------------------------------------------------------------ */

// title 是数据原文（繁体），JSON-LD 的 name／description 用它；h1Title 是简体：首屏摘要 <h1>（overview#267 QA 回归 P2）
// 与 <title>（overview#337：服务端直出一律简体）都用它。各处都严格比对，不是「繁简任一」。
const ITEM_SAMPLES = [
    { kind: 'Work', id: ANCHORS.work.id, title: '史記', h1Title: '史记', ldType: 'Book' },
    { kind: 'Book', id: '988g05yx35', title: '御定佩文韻府', h1Title: '御定佩文韵府', ldType: 'Book' },
    { kind: 'Collection', id: '8rlcsybg2hhf', title: '武英殿聚珍版叢書', h1Title: '武英殿聚珍版丛书', ldType: 'Collection' },
    { kind: 'Entity', id: ANCHORS.entity.id, title: '孔子', h1Title: '孔子', ldType: 'Person' },
] as const;

/** 被并条目候选：运行时核 merged_into 仍在才用，目标取数据里的值而不写死 */
const MERGED_POOL = [
    'd59f2q8ge0ap', // 田穰苴司馬法 → 併入 d59f2evs8ni8（2026-09-28）
];

/**
 * 旧草稿 id（都曾经升格过，现在草稿侧已无条目）。对照表里有它就该 308 到正式 id，
 * 没有就该 404——不许 200 出一个空壳，也不许 307 绕回 /book-index（那是对照表读不到时的兜底）。
 */
const DRAFT_POOL = [
    '1j96hewiuieps', // 孔子旧草稿（2026-08-25 升格为 hixhd2h9bk4b）
    '1eujfe7s94veo', // 史記旧草稿
];

/** 形态合法、正式位、但肯定不存在的 id */
const MISSING_ID = 'nonexistent000';

/** 首访超过这个数只告警、不失败 */
const SLOW_FIRST_VISIT_MS = 10_000;

/* ------------------------------------------------------------------ *
 * 小工具
 * ------------------------------------------------------------------ */

const noFollow = { maxRedirects: 0 } as const;

function decode(s: string): string {
    return s
        .replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'")
        .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

/** 取 <head> 里某个 <meta name=…> 的 content；属性先后不限 */
function metaContent(html: string, name: string): string | null {
    for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
        if (!new RegExp(`\\bname=["']${name}["']`, 'i').test(tag)) continue;
        const m = tag.match(/\bcontent=["']([^"']*)["']/i);
        if (m) return decode(m[1]);
    }
    return null;
}

/** <meta property="og:…" content="…">（Open Graph 用 property，不是 name） */
function metaProperty(html: string, prop: string): string | null {
    for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
        if (!new RegExp(`\\bproperty=["']${prop}["']`, 'i').test(tag)) continue;
        const m = tag.match(/\bcontent=["']([^"']*)["']/i);
        if (m) return decode(m[1]);
    }
    return null;
}

function canonicalHref(html: string): string | null {
    for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
        if (!/\brel=["']canonical["']/i.test(tag)) continue;
        const m = tag.match(/\bhref=["']([^"']*)["']/i);
        if (m) return decode(m[1]);
    }
    return null;
}

type Json = Record<string, unknown>;

function jsonLdBlocks(html: string): Json[] {
    const out: Json[] = [];
    const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
    for (let m = re.exec(html); m; m = re.exec(html)) {
        try { out.push(JSON.parse(m[1]) as Json); } catch { /* 坏块由断言报出 */ out.push({ __invalid: m[1].slice(0, 80) }); }
    }
    return out;
}

/** 被并／升格条目的提示页（12-21 起页面自己跳，不再 308）：200，<meta http-equiv="refresh"> 指向目标，且没有 Location 头 */
function refreshTarget(html: string): string | null {
    for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
        if (!/\bhttp-equiv=["']refresh["']/i.test(tag)) continue;
        const m = tag.match(/\bcontent=["']\s*\d+\s*;\s*url=([^"']*)["']/i);
        if (m) return decode(m[1]);
    }
    return null;
}

/** Location 头按规范应是单个 URL；按逗号拆开，重复（见文件头）会拆成多个值、断言失败 */
function locationTargets(res: APIResponse): string[] {
    const raw = res.headers()['location'] ?? '';
    return raw.split(',').map((s) => s.trim()).filter(Boolean)
        .map((s) => new URL(s, TARGET).pathname);
}

async function getEntry(request: APIRequestContext, id: string, commitId: string): Promise<Json | null> {
    const res = await request.get(dataUrl(`current/entry/${id}.json`, commitId));
    return res.ok() ? ((await res.json()) as Json) : null;
}

/**
 * 查 h1 升格对照表（与 nextjs/src/lib/server/item-data.ts 的 resolvePromotion 同一路径）。
 * unknown ＝ 指针或 root 里没有 promotionShards 字段——站点那时会 307 回 /book-index，不在本文件断言范围。
 */
async function lookupPromotion(
    request: APIRequestContext, id: string,
): Promise<{ status: 'absent' } | { status: 'promoted'; to: string } | { status: 'unknown' }> {
    const p = await request.get(`${DATA_BASE}/h1/manifest-root.json?_=${Date.now()}`);
    if (!p.ok()) return { status: 'unknown' };
    const pointer = (await p.json()) as { root?: string };
    if (!pointer.root) return { status: 'unknown' };
    const r = await request.get(`${DATA_BASE}/h1/roots/${pointer.root}`);
    if (!r.ok()) return { status: 'unknown' };
    const root = (await r.json()) as { shardKeyLength?: number; promotionShards?: Record<string, string> };
    if (!root.promotionShards || typeof root.promotionShards !== 'object' || !root.shardKeyLength) {
        return { status: 'unknown' };
    }
    const key = id.slice(-root.shardKeyLength);
    const hash = root.promotionShards[key];
    if (!hash) return { status: 'absent' };
    const s = await request.get(`${DATA_BASE}/h1/promotions/${key}.${hash}.json`);
    if (!s.ok()) return { status: 'unknown' };
    const to = ((await s.json()) as Record<string, string>)[id];
    return typeof to === 'string' && to !== id ? { status: 'promoted', to } : { status: 'absent' };
}

/* ------------------------------------------------------------------ *
 * 闸：声明为静态的站，确实还是静态的
 * ------------------------------------------------------------------ */

test.describe('站点架构声明', () => {
    test('静态站声明仍然成立（否则全栈用例会在这里静默跳过）', async ({ request }) => {
        test.skip(SITE.fullstack, `${SITE.host} 按全栈验收，本条不适用`);
        const res = await request.get(`${TARGET}/item/${ANCHORS.work.id}`, noFollow);
        expect(
            res.status(),
            `${SITE.host} 被当作静态站（全栈用例全部跳过），但 /item/<id> 已返回 ${res.status()}。` +
            '若域名已切到全栈：把它加进 fixtures/site-profile.ts 的 FULLSTACK_HOSTS，或 verify 传 SITE_ARCH=fullstack。',
        ).toBe(404);
    });
});

/* ------------------------------------------------------------------ *
 * 全栈特有行为
 * ------------------------------------------------------------------ */

test.describe('新架构：条目页服务端 HTML', () => {
    test.skip(!SITE.fullstack, `${SITE.host} 是静态站，没有 /item/<id> 服务端渲染`);

    for (const s of ITEM_SAMPLES) {
        test(`${s.kind}（${s.title}）：书名、description、canonical、JSON-LD 都在首屏 HTML 里`, async ({ request }) => {
            const url = `${TARGET}/item/${s.id}`;
            const res = await request.get(url, noFollow);
            expect(res.status(), `${url} 应直接 200`).toBe(200);
            const html = await res.text();

            // 书名：<title> 与 SSR 摘要的 <h1> 都要有——客户端组件挂载前搜索引擎只看得到这些
            const title = decode(html.match(/<title>([^<]*)<\/title>/i)?.[1] ?? '');
            expect(title, '<title> 不含书名（简体）').toContain(s.h1Title);
            if (s.h1Title !== s.title) expect(title, '<title> 不该还是繁体（overview#337）').not.toContain(s.title);
            expect(html, 'SSR 摘要没渲染（缺 data-ssr-item）').toContain(`data-ssr-item="${s.id}"`);
            const h1 = decode(html.match(/<h1\b[^>]*>([^<]*)/i)?.[1] ?? '');
            expect(h1, '服务端 HTML 的 <h1> 不含书名（简体）').toContain(s.h1Title);
            if (s.h1Title !== s.title) expect(h1, '服务端 HTML 的 <h1> 不该还是繁体').not.toContain(s.title);

            const desc = metaContent(html, 'description');
            expect(desc, '缺 <meta name="description">').not.toBeNull();
            expect(desc!.length, 'description 为空').toBeGreaterThan(5);

            expect(canonicalHref(html), 'canonical 不对').toBe(`${SITE.canonicalOrigin}/item/${s.id}`);

            const blocks = jsonLdBlocks(html);
            expect(blocks.filter((b) => '__invalid' in b), 'JSON-LD 有块解析不了').toEqual([]);
            const ld = blocks.find((b) => typeof b.url === 'string' && (b.url as string).endsWith(`/item/${s.id}`));
            expect(ld, `没有指向本条目的 JSON-LD（共 ${blocks.length} 块）`).toBeTruthy();
            expect(ld!['@type'], 'JSON-LD @type').toBe(s.ldType);
            expect(ld!.name, 'JSON-LD name').toBe(s.title);
            expect(ld!.url).toBe(`${SITE.canonicalOrigin}/item/${s.id}`);

            // S4（overview#280）：meta／og／twitter 的 description 是简体；JSON-LD 的 name／description 保持原文，
            // 简体名放 alternateName。书名有繁简差异的样本（s.h1Title !== s.title）才能靠书名判断
            expect(metaProperty(html, 'og:description'), 'og:description 与 meta description 应一致').toBe(desc);
            expect(metaContent(html, 'twitter:description'), 'twitter:description 与 meta description 应一致').toBe(desc);
            if (s.h1Title !== s.title) {
                const ldDesc = String(ld!.description ?? '');
                if (ldDesc.includes(s.title)) {
                    expect(desc, 'meta description 里的书名应是简体').toContain(s.h1Title);
                    expect(desc, 'meta description 不该还是繁体书名').not.toContain(s.title);
                    expect(ldDesc, 'JSON-LD 的 description 应保持原文（繁体）').toContain(s.title);
                }
                const alt = Array.isArray(ld!.alternateName) ? (ld!.alternateName as string[]) : [];
                expect(alt, 'JSON-LD 的 alternateName 应含书名的简体写法').toContain(s.h1Title);
            }

            const robots = metaContent(html, 'robots') ?? '';
            if (SITE.noindex) {
                expect(robots, `${SITE.host} 应全站 noindex`).toMatch(/noindex/);
            } else {
                expect(robots, `${SITE.host} 的条目页不该 noindex`).not.toMatch(/noindex/);
            }
        });
    }
});

test.describe('新架构：跳转与 404', () => {
    test.skip(!SITE.fullstack, `${SITE.host} 是静态站，没有中间件与 /item/ 路由`);

    test('/book-index?id=<正式 id> 站外来访 308 到 /item/<id>', async ({ request }) => {
        const id = ANCHORS.work.id;
        const res = await request.get(`${TARGET}/book-index?id=${id}`, noFollow);
        expect(res.status()).toBe(308);
        expect(locationTargets(res)).toEqual([`/item/${id}`]);
    });

    test('/book-index 带白名单参数（tab/juan…）：308 到 /item/<id> 且参数原样带上（web#389）', async ({ request }) => {
        const id = ANCHORS.work.id;
        const res = await request.get(`${TARGET}/book-index?id=${id}&tab=books&juan=2`, noFollow);
        expect(res.status()).toBe(308);
        const loc = res.headers()['location'] ?? '';
        const u = new URL(loc, TARGET);
        expect(u.pathname).toBe(`/item/${id}`);
        expect(u.searchParams.get('tab')).toBe('books');
        expect(u.searchParams.get('juan')).toBe('2');
    });

    test('旧校对页 /proofing/<书>/<册> 308 到讨论区，?u= 原样带上；合审册 _all 去掉册号', async ({ request }) => {
        const id = ANCHORS.work.id;
        const res = await request.get(`${TARGET}/proofing/${id}/002?u=833`, noFollow);
        expect(res.status()).toBe(308);
        const u = new URL(res.headers()['location'] ?? '', TARGET);
        expect(u.pathname).toBe('/discuss');
        expect(u.searchParams.get('book')).toBe(id);
        expect(u.searchParams.get('vol')).toBe('002');
        expect(u.searchParams.get('u')).toBe('833');
        const all = await request.get(`${TARGET}/proofing/${id}/_all`, noFollow);
        expect(all.status()).toBe(308);
        expect(new URL(all.headers()['location'] ?? '', TARGET).searchParams.has('vol')).toBe(false);
    });

    test('/book-index 带非白名单参数时不改写（详情组件自己的 URL 同步）', async ({ request }) => {
        const res = await request.get(`${TARGET}/book-index?id=${ANCHORS.work.id}&q=史記`, noFollow);
        expect(res.status(), '带非白名单参数被中间件改写了，会丢详情页状态').toBe(200);
    });

    test('被合并的条目：200 的提示页，meta refresh 指向合并目标（页面自己跳，不再 308）', async ({ request }) => {
        const v = await fetchLatest(request);
        let picked: { id: string; to: string } | null = null;
        for (const id of MERGED_POOL) {
            const e = await getEntry(request, id, v.commitId);
            const m = e?.merged_into;
            const to = typeof m === 'string' ? m : (m && typeof m === 'object' ? String((m as Json).id ?? '') : '');
            if (to && to !== id) { picked = { id, to }; break; }
        }
        test.skip(picked === null, '候选池里已没有 merged_into 条目，补一条再来');

        const res = await request.get(`${TARGET}/item/${picked!.id}`, noFollow);
        expect(res.status(), '被并条目应出 200 提示页（页面抛 redirect 会在 ISR 未命中时写双 Location）').toBe(200);
        expect(res.headers()['location'], '提示页不该带 Location').toBeUndefined();
        const html = await res.text();
        expect(refreshTarget(html), 'meta refresh 应指向合并目标').toBe(`/item/${picked!.to}`);
        expect(metaContent(html, 'robots') ?? '', '提示页必须 noindex').toMatch(/noindex/);

        const dest = await request.get(`${TARGET}/item/${picked!.to}`, noFollow);
        expect(dest.status(), `合并目标 /item/${picked!.to} 本身应能打开`).toBe(200);
    });

    test('旧草稿 id：对照表里没有就 404，有就出提示页指向正式 id', async ({ request }) => {
        const v = await fetchLatest(request);
        let checked = 0;
        for (const id of DRAFT_POOL) {
            // 草稿条目若还活着，页面会正常 200——那不是本条要测的
            if (await getEntry(request, id, v.commitId)) continue;
            const p = await lookupPromotion(request, id);
            if (p.status === 'unknown') continue;
            const res = await request.get(`${TARGET}/item/${id}`, noFollow);
            if (p.status === 'absent') {
                expect(res.status(), `${id} 不在升格对照表里，应 404`).toBe(404);
            } else {
                expect(res.status(), `${id} 已升格为 ${p.to}，应出 200 提示页`).toBe(200);
                expect(refreshTarget(await res.text()), `meta refresh 应指向正式 id`).toBe(`/item/${p.to}`);
            }
            checked++;
        }
        test.skip(checked === 0, '草稿候选都还活着，或读不到 h1 升格对照表（站点会 307 兜底）');
    });

    // overview#491：已升格旧 id 以前在 CDN 缓存未命中时，页面抛 permanentRedirect 把 Location 写两遍（逗号拼成一个头），跟随后 404。
    // 12-21 起页面不抛 redirect，中间件也不再现查（每个请求首字节多 0.9 秒）：出 200 提示页，浏览器自己跳。
    test('旧草稿 id 整页请求：200 提示页，没有 Location，meta refresh 指向正式 id', async ({ request }) => {
        // 上一版用 DRAFT_POOL：那两个 id 根本不在升格表里（页面 404、pass:promo-absent），用例每次都落到 checked===0 被跳过，
        // 什么也没测到（web#319 部署 run 37867007041 的日志里是 `-` 而不是 ✓）。改为从数据包的 current/promotions/<后缀>.json 分片里
        // 现取已升格的旧 id，这样池子不会过期；旧数据包没有这些分片才跳过（分片是 web#318 起才有的）。
        const v = await fetchLatest(request);
        const picked: Array<{ id: string; to: string }> = [];
        let shardsFound = 0;
        for (const key of ['mt', '0m', '5v', 'a3', 'nk', '9c']) {
            const res = await request.get(dataUrl(`current/promotions/${key}.json`, versionKey(v)));
            // 404 = 这个后缀没有已升格的 id（或旧数据包没有分片）；别的错误是数据服务出问题，不能当"没分片"悄悄跳过
            if (res.status() === 404) continue;
            expect(res.ok(), `promotions/${key}.json 应 200 或 404，实际 ${res.status()}`).toBe(true);
            const file = (await res.json()) as { version?: number; promotions?: Record<string, { production_id?: string }> };
            expect(file.version, `promotions/${key}.json 格式不对：version`).toBe(1);
            expect(typeof file.promotions, `promotions/${key}.json 格式不对：promotions`).toBe('object');
            shardsFound++;
            for (const [id, rec] of Object.entries(file.promotions ?? {})) {
                if (picked.length >= 6) break;
                if (!rec?.production_id || rec.production_id === id) continue;
                // 先剔掉草稿条目还活着的（页面会正常 200，不是本条要测的），再算入上限，免得 6 个名额被活条目占满
                if (await getEntry(request, id, v.commitId)) continue;
                picked.push({ id, to: rec.production_id });
            }
            if (picked.length >= 6) break;
        }
        // 这几个后缀一片都没有 → 旧数据包（web#318 之前）或还没有升格数据，才跳过
        test.skip(shardsFound === 0, '数据包里没有 current/promotions/ 分片（web#318 之前的数据包，或还没有任何升格）');
        expect(picked.length, '读到了升格分片，却没挑出任何"已升格且草稿条目已撤"的旧 id，没法测跳转').toBeGreaterThan(0);
        for (const { id, to } of picked) {
            const res = await request.get(`${TARGET}/item/${id}`, { ...noFollow, headers: { 'sec-fetch-dest': 'document' } });
            expect(res.status(), `${id} 应出 200 提示页`).toBe(200);
            expect(res.headers()['location'], `${id} 的提示页不该带 Location`).toBeUndefined();
            const html = await res.text();
            expect(refreshTarget(html), `${id} 的 meta refresh 应指向 /item/${to}`).toBe(`/item/${to}`);
            expect(metaContent(html, 'robots') ?? '').toMatch(/noindex/);
        }
    });

    test('不存在的 id 真 404，且带 noindex', async ({ request }) => {
        const res = await request.get(`${TARGET}/item/${MISSING_ID}`, noFollow);
        expect(res.status()).toBe(404);
        const robots = metaContent(await res.text(), 'robots') ?? '';
        expect(robots, '404 页必须 noindex，否则搜索引擎会收一堆空页').toMatch(/noindex/);
    });
});

test.describe('新架构：阅读页 /read/<id>[/<key>][/<章>]（overview#307；只认新结构 manifest.json + <key>/）', () => {
    test.skip(!SITE.fullstack, `${SITE.host} 是静态站，没有阅读页路由与中间件`);
    test.beforeEach(({ request }) => requireUiVersion(request, '0.28.1', '统一阅读器 TextReader'));

    const C = ANCHORS.collated;
    const juan = 'juan/011.json';
    /** 地址里的章号是三位短形式；旧卷文件名只在旧地址里出现 */
    const chapter = '011';

    /** 取 Location（只应有一个值），换成 path+search */
    const locationOf = (res: APIResponse) =>
        (res.headers()['location'] ?? '').split(',').map((v) => v.trim()).filter(Boolean)
            .map((v) => { const u = new URL(v, TARGET); return u.pathname + u.search; });

    test('每章各有 <title> 与 canonical，出在首屏 HTML 里；短地址 200 且 canonical 指向完整形式', async ({ request }) => {
        await requireNewTextData(request, C.id, '阅读页 title／canonical');
        const path = `/read/${C.id}/${chapter}`;
        const res = await request.get(`${TARGET}${path}`, noFollow);
        expect(res.status(), `${path} 应直接 200`).toBe(200);
        const html = await res.text();
        const title = decode(html.match(/<title>([^<]*)<\/title>/i)?.[1] ?? '');
        // 服务端直出一律简体（overview#337）
        expect(title, '<title> 应含书名（简体）').toContain(C.titleSimplified);
        expect(title, '<title> 不带「整理本」等类别词（默认版本不写版本名，非默认只写来源）').not.toMatch(/整理本|转录全文|全文/);
        expect(canonicalHref(html), 'canonical 应指向本章（主版本不写 default）').toBe(`${SITE.canonicalOrigin}${path}`);

        const short = await request.get(`${TARGET}/read/${C.id}`, noFollow);
        expect(short.status(), '短地址应 200（不是 3xx）').toBe(200);
        expect(canonicalHref(await short.text()), '短地址的 canonical 指向第一章的完整形式').toMatch(new RegExp(`/read/${C.id}/\\d+$`));
    });

    // 12-23 起 /read、/item 退出中间件（每个请求少一次边缘函数调用）：旧形式不再 308，页面出 200 的提示页自己跳
    test('/read/<id>/default/… 出 200 提示页，meta refresh 指向不带 default 的形式', async ({ request }) => {
        await requireNewTextData(request, C.id, 'default 重定向');
        for (const [from, to] of [
            [`/read/${C.id}/default`, `/read/${C.id}`],
            [`/read/${C.id}/default/${chapter}`, `/read/${C.id}/${chapter}`],
        ]) {
            const res = await request.get(`${TARGET}${from}`, noFollow);
            expect(res.status(), `${from} 应 200 提示页`).toBe(200);
            expect(locationOf(res), `${from} 不该有 Location`).toEqual([]);
            expect(refreshTarget(await res.text()), `${from} 的 meta refresh`).toBe(to);
        }
    });

    test('旧入口 /book-index?…&tab=collated 一步 308 到新地址，保留章号，不先跳 /item/<id>/read', async ({ request }) => {
        await requireNewTextData(request, C.id, '旧入口重定向');
        const cases: [string, string][] = [
            [`/book-index?id=${C.id}&tab=collated&juan=${encodeURIComponent(juan)}`, `/read/${C.id}/${chapter}`],
        ];
        for (const [from, to] of cases) {
            const res = await request.get(`${TARGET}${from}`, noFollow);
            expect(res.status(), `${from} 应 308`).toBe(308);
            expect(locationOf(res), `${from}（Location 须只有一个值，且带上章号）`).toEqual([to]);
        }
    });

    test('旧阅读页地址 /item/<id>/read 308 到新路径，一步到位（页面级，动态页只出一个 Location）', async ({ request }) => {
        await requireNewTextData(request, C.id, '旧阅读页地址重定向');
        const cases: [string, string][] = [
            [`/item/${C.id}/read?kind=collated&juan=${chapter}`, `/read/${C.id}/${chapter}`],
            [`/item/${C.id}/read?kind=collated&juan=${encodeURIComponent(juan)}`, `/read/${C.id}/${chapter}`],
            [`/item/${C.id}/read`, `/read/${C.id}`],
        ];
        for (const [from, to] of cases) {
            const res = await request.get(`${TARGET}${from}`, noFollow);
            expect(res.status(), `${from} 应 308`).toBe(308);
            expect(locationOf(res), `${from}（一步到位，Location 只有一个值）`).toEqual([to]);
        }
    });

    test('旧阅读页地址 /read/<id>?kind=…（原中间件 308）：服务端 200，浏览器里自己换算跳到新路径', async ({ page }) => {
        await requireNewTextData(page.request, C.id, '旧阅读页查询串');
        for (const from of [`/read/${C.id}?kind=collated&juan=${chapter}`, `/read/${C.id}?kind=collated&juan=${encodeURIComponent(juan)}`]) {
            await page.goto(`${TARGET}${from}`);
            await page.waitForURL(new RegExp(`/read/${C.id}/${chapter}$`), { timeout: 20_000 });
        }
    });

    test('/item/<id>?tab=collated 不再 308：条目页 200（旧页签地址由条目页自己处理）', async ({ request }) => {
        const res = await request.get(`${TARGET}/item/${C.id}?tab=collated`, noFollow);
        expect(res.status()).toBe(200);
        expect(locationOf(res)).toEqual([]);
    });

    test('旧的说明页 /read/<名>（含 .md）出 200 提示页指向 /read/md/<名>，新地址能打开', async ({ request }) => {
        for (const from of ['/read/assistant', '/read/assistant.md', '/read/roadmap_overview.md']) {
            const res = await request.get(`${TARGET}${from}`, noFollow);
            expect(res.status(), `${from} 应 200 提示页`).toBe(200);
            expect(locationOf(res)).toEqual([]);
            expect(refreshTarget(await res.text())).toBe(`/read/md/${from.replace(/^\/read\//, '').replace(/\.md$/, '')}`);
        }
        const page = await request.get(`${TARGET}/read/md/assistant`, noFollow);
        expect(page.status(), '说明页新地址应 200').toBe(200);
    });

    test('没有这种阅读页、或章号／版本查不到的给真 404（不出软 404）', async ({ request }) => {
        await requireNewTextData(request, C.id, '阅读页 404');
        const res = await request.get(`${TARGET}/read/${ANCHORS.entity.id}`, noFollow);
        expect(res.status(), '人物条目没有阅读页').toBe(404);
        // 旧形式的 juan 先 308 到新地址（章号 999），再 404
        const legacyBad = await request.get(`${TARGET}/item/${C.id}/read?kind=collated&juan=juan%2F999.json`, noFollow);
        expect(legacyBad.status(), '旧形式先 308').toBe(308);
        expect(locationOf(legacyBad)).toEqual([`/read/${C.id}/999`]);
        for (const [what, r] of [
            ['不存在的章', await request.get(`${TARGET}/read/${C.id}/999`, noFollow)],
            ['不存在的版本', await request.get(`${TARGET}/read/${C.id}/nosuchkey/001`, noFollow)],
            ['旧形式跟随跳转后', await request.get(`${TARGET}/item/${C.id}/read?kind=collated&juan=juan%2F999.json`)],
        ] as const) {
            expect(r.status(), `乱填的地址（${what}）应 404`).toBe(404);
            expect(metaContent(await r.text(), 'robots') ?? '', '404 页必须 noindex').toMatch(/noindex/);
        }
    });
});

test.describe('用户意见（overview#267、#322）：分支页有页脚、页脚黑底、关于页精简', () => {
    test.skip(!SITE.fullstack, `${SITE.host} 是静态站`);

    const footerOf = (html: string) => html.match(/<footer\b[\s\S]*?<\/footer>/)?.[0] ?? '';

    // 9-30 反馈（overview#322）改了口径：分支页（首页、目录、元数据、阅读、关于）共用页脚，具体条目、阅读页不要
    test('/catalog 有页脚（分支页）；/about、/privacy 有', async ({ request }) => {
        for (const path of ['/catalog', '/about', '/privacy']) {
            const html = await (await request.get(`${TARGET}${path}`, noFollow)).text();
            const footer = footerOf(html);
            expect(footer, `${path} 应有页脚`).toContain('og-footer');
            expect(footer, `${path} 的页脚不该再有「开放协议」`).not.toContain('开放协议');
        }
    });

    test('/about 只剩数据来源与授权、致谢、联系我们三节；底色用 og-paper', async ({ request }) => {
        const html = await (await request.get(`${TARGET}/about`, noFollow)).text();
        expect(html).toContain('数据来源与授权');
        expect(html).toContain('致谢');
        expect(html).not.toContain('项目介绍');
        expect(html).not.toContain('开源仓库');
        expect(html).toContain('og-paper');
    });

    test('/contact 永久跳到 /about#contact（9-30 反馈，overview#322）', async ({ request }) => {
        const r = await request.get(`${TARGET}/contact`, noFollow);
        expect(r.status()).toBe(308);
        expect(decodeURI(r.headers()['location'] ?? '')).toMatch(/\/about#contact$/);
    });

    test('顶栏只有一个「目录」指向 /index，没有「元数据」（12-11：目录与元数据合并）', async ({ request }) => {
        const html = await (await request.get(`${TARGET}/about`, noFollow)).text();
        expect(html).toMatch(/<a[^>]*href="\/index"[^>]*>目录<\/a>/);
        expect(html).not.toMatch(/<a[^>]*>元数据<\/a>/);
        expect(html).not.toContain('>古籍索引<');
    });
    test('/index 直接 200；旧 /book-index（无 id）308 到 /index，检索词带过去', async ({ request }) => {
        expect((await request.get(`${TARGET}/index`, noFollow)).status()).toBe(200);
        const r = await request.get(`${TARGET}/book-index?q=${encodeURIComponent('史記')}`, noFollow);
        expect(r.status()).toBe(308);
        expect(new URL(r.headers()['location'], TARGET).pathname + new URL(r.headers()['location'], TARGET).search).toBe(`/index?q=${encodeURIComponent('史記')}`);
        const r2 = await request.get(`${TARGET}/book-index`, noFollow);
        expect(r2.status()).toBe(308);
        expect(new URL(r2.headers()['location'], TARGET).pathname).toBe('/index');
    });
});

test.describe('QA 回归 P2（overview#267）：条目页直出简体、旧入口没有内容不跳 404', () => {
    test.skip(!SITE.fullstack, `${SITE.host} 是静态站，没有条目页 SSR 与中间件`);

    // 档位 3：经典条目。程甲本（Book）、史記（Work）、武英殿聚珍版叢書（Collection）、朱熹（Entity）
    const SAMPLES: [string, string, RegExp, string][] = [
        ['程甲本 Book', '96kzkdm8e8', /红楼梦/, '紅樓夢'],
        ['史記 Work', 'd59f20aowb9c', /史记/, '史記'],
        ['武英殿聚珍版叢書 Collection', '8rlcsybg2hhf', /丛书/, '叢書'],
        ['朱熹 Entity', 'hixhd2h9bgah', /朱熹/, ''],
    ];

    for (const [name, id, simp, trad] of SAMPLES) {
        test(`${name}：关 JS 直出的首屏摘要是简体`, async ({ request }) => {
            const res = await request.get(`${TARGET}/item/${id}`, noFollow);
            expect(res.status()).toBe(200);
            const html = await res.text();
            const article = html.match(/<article[^>]*data-ssr-item[^>]*>[\s\S]*?<\/article>/)?.[0] ?? '';
            expect(article, '直出 HTML 里没有首屏摘要 article').not.toBe('');
            const text = decode(article.replace(/<[^>]+>/g, ''));
            expect(text, `${name} 的首屏摘要应是简体`).toMatch(simp);
            if (trad) expect(text, `${name} 的首屏摘要不该还是繁体`).not.toContain(trad);
        });
    }

    // 詩序考（d59f2pra0vsw）：Work，条目 JSON 里没有 has_collated／has_text
    const NO_CONTENT = 'd59f2pra0vsw';
    for (const [from, to] of [
        [`/book-index?id=${NO_CONTENT}&tab=collated`, `/item/${NO_CONTENT}`],
        [`/book-index?id=${NO_CONTENT}&tab=fulltext`, `/item/${NO_CONTENT}`],
    ]) {
        test(`条目没有这类内容：${from} → 308 ${to}（不跳只会 404 的阅读页）`, async ({ request }) => {
            const res = await request.get(`${TARGET}${from}`, noFollow);
            expect(res.status(), `${from} 应 308`).toBe(308);
            const loc = (res.headers()['location'] ?? '').split(',').map((v) => v.trim()).filter(Boolean)
                .map((v) => { const u = new URL(v, TARGET); return u.pathname + u.search; });
            expect(loc).toEqual([to]);
        });
    }
});

test.describe('阅读首页 /read（overview#267 第 16 项）', () => {
    // 数据是构建期「可读条目」索引（current/read/…）。线上数据 CDN 在下一次数据同步前还没有这份索引：
    // 那时首页显示「正在准备」（200），节点页 404；同步之后首页列出整理本、书本与四部入口。
    // 这里只验两种数据状态下都成立的部分：导航、首页 200＋h1＋canonical、参数校验；
    // 列表内容由本地带索引的实测与 PR 截图覆盖。
    test('顶栏有「阅读」指向 /read，页面 200 且有 h1', async ({ request }) => {
        const home = await (await request.get(`${TARGET}/`, noFollow)).text();
        expect(home).toMatch(/<a[^>]*href="\/read"[^>]*>阅读<\/a>/);
        const res = await request.get(`${TARGET}/read`, noFollow);
        expect(res.status()).toBe(200);
        const html = await res.text();
        expect(html).toMatch(/<h1[^>]*>阅读<\/h1>/);
        expect(html).toMatch(/<link[^>]*rel="canonical"[^>]*href="[^"]*\/read"/);
    });

    test('参数不对真 404：乱码节点、页码非法、没有节点却翻页、不存在的节点', async ({ request }) => {
        for (const q of ['node=..%2Fx', 'node=%E5%8F%B2%E9%83%A8', 'node=cshi&page=0', 'node=cshi&page=x', 'page=2', 'node=cnopenope00']) {
            expect((await request.get(`${TARGET}/read?${q}`, noFollow)).status(), q).toBe(404);
        }
    });
});

test.describe('条目页多余查询参数（12-23 起不再 308：条目页退出中间件）', () => {
    const ID = ANCHORS.work.id;

    test('utm／fbclid 等多余参数：200，canonical 仍指向干净地址（缓存层按 canonical 之外的查询串各缓存一份，不影响内容）', async ({ request }) => {
        for (const q of ['utm_source=x&utm_medium=y', 'fbclid=abc', 'spm=1.2.3']) {
            const res = await request.get(`${TARGET}/item/${ID}?${q}`, noFollow);
            expect(res.status(), q).toBe(200);
            expect(locationOf(res), q).toEqual([]);
            const href = canonicalHref(await res.text()) ?? '';
            expect(new URL(href, TARGET).search, `${q} 的 canonical 不该带参数`).toBe('');
        }
    });

    test('干净地址与只带白名单参数的地址 200', async ({ request }) => {
        for (const q of ['', '?tab=lineage']) {
            const r = await request.get(`${TARGET}/item/${ID}${q}`, noFollow);
            expect(r.status(), q).toBe(200);
        }
    });
});

test.describe('站点自己的 404 页（overview#267 P2-4）', () => {
    test.skip(!SITE.fullstack, `${SITE.host} 是静态站，404 行为不同`);

    for (const path of ['/no-such-page', '/item/zzzzzzzzzz', '/catalog?node=zzz']) {
        test(`${path}：真 404，中文 title，noindex，未匹配路由带回首页／总目／搜索三个入口`, async ({ request }) => {
            const res = await request.get(`${TARGET}${path}`, noFollow);
            expect(res.status(), `${path} 应 404`).toBe(404);
            const html = await res.text();
            expect(decode(html.match(/<title>([^<]*)<\/title>/i)?.[1] ?? ''), 'title 应是中文').toContain('找不到这个页面');
            expect(metaContent(html, 'robots') ?? '', '404 页必须 noindex').toMatch(/noindex/);
            expect(html, '应是站点自己的页，不是 Next 默认英文页').not.toContain('This page could not be found');
            expect(html).toContain('找不到这个页面');
            // 页面调 notFound() 时 Next 先流出错误壳、内容走客户端渲染，首屏 HTML 里没有链接；
            // 三个入口只在未匹配路由（直接渲染 not-found）的 HTML 里断言
            if (path === '/no-such-page') {
                for (const href of ['href="/"', 'href="/catalog"', 'href="/index"']) expect(html, `缺入口 ${href}`).toContain(href);
            }
        });
    }
});

test.describe('新架构：sitemap', () => {
    test.skip(!SITE.fullstack, `${SITE.host} 是静态站，没有 sitemap 分片`);

    test('sitemap-index.xml 可取，条目分片条数合理', async ({ request }) => {
        const res = await request.get(`${TARGET}/sitemap-index.xml`);
        expect(res.status()).toBe(200);
        const locs = [...(await res.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
        expect(locs.length, 'sitemap 索引为空').toBeGreaterThan(0);
        for (const l of locs) expect(l.startsWith(`${SITE.canonicalOrigin}/`), `索引里的 ${l} 不在 ${SITE.canonicalOrigin}`).toBe(true);

        const paths = locs.map((l) => new URL(l).pathname);
        expect(paths, '索引里没有静态页 sitemap.xml').toContain('/sitemap.xml');
        const shards = paths.filter((p) => /^\/sitemaps\/(work|book|collection|entity)-\d{3}\.xml$/.test(p));
        // 12-09 起（#1112）gen-sitemaps 默认只提交 work、collection；book、entity 分片暂不出（SITEMAP_TYPES 放回后再要求）
        for (const t of ['work', 'collection']) {
            expect(shards.some((p) => p.includes(`/${t}-`)), `缺 ${t} 分片`).toBe(true);
        }

        // 分片按被测站取（ssr-test 的 <loc> 指向 www，而 www 切域名前还没有这些文件）
        const counts = await Promise.all(shards.map(async (p) => {
            const r = await request.get(`${TARGET}${p}`);
            expect(r.status(), `${p} 取不到`).toBe(200);
            const xml = await r.text();
            const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
            expect(urls.length, `${p} 是空的`).toBeGreaterThan(0);
            expect(urls.length, `${p} 超过单片 5 万条上限`).toBeLessThanOrEqual(50_000);
            expect(urls[0], `${p} 的地址形态不对`).toMatch(new RegExp(`^${SITE.canonicalOrigin.replace(/\./g, '\\.')}/item/[0-9a-z]{6,20}$`));
            return urls.length;
        }));
        const total = counts.reduce((a, b) => a + b, 0);
        test.info().annotations.push({ type: 'sitemap', description: `${shards.length} 个条目分片，共 ${total} 条` });
        // gen-sitemaps.mjs 的闸是 ≥10 万；2026-09-28 staging 实测 146,670；2026-10-20 正式数据 428,140（作品 20.3 万、书 18.6 万、实体 3.8 万）；2026-11-15 实测 827,266（数据增长），上限放到 200 万
        expect(total, '条目 sitemap 总数不在合理区间').toBeGreaterThanOrEqual(100_000);
        expect(total, '条目 sitemap 总数不在合理区间').toBeLessThanOrEqual(2_000_000);

        // 总目与阅读首页的分类节点页（overview#280 S3，#242）
        expect(paths, '索引里没有分类节点页分片').toContain('/sitemaps/nodes-001.xml');
        const nodesXml = await (await request.get(`${TARGET}/sitemaps/nodes-001.xml`)).text();
        const nodeUrls = [...nodesXml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
        expect(nodeUrls.filter((u) => u.includes('/catalog?node=')).length, '总目节点页太少').toBeGreaterThanOrEqual(20);
        for (const u of nodeUrls) expect(u, u).toMatch(/\/(catalog|read)\?node=[0-9a-z]{1,24}$/);

        // 静态页 sitemap 不再列旧详情地址（条目只由上面的分片列，见文件头）
        const legacy = await request.get(`${TARGET}/sitemap.xml`);
        expect(legacy.status(), '/sitemap.xml 取不到').toBe(200);
        const n = ((await legacy.text()).match(/\/book-index\?id=/g) ?? []).length;
        expect(n, `/sitemap.xml 仍有 ${n} 条旧 /book-index?id= 地址，与条目分片重复`).toBe(0);
    });

    test('sitemap.xml 静态页清单有 /catalog、/read，没有已并进关于页的 /contact', async ({ request }) => {
        const xml = await (await request.get(`${TARGET}/sitemap.xml`)).text();
        const paths = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]).pathname);
        for (const p of ['/catalog', '/read']) expect(paths, `sitemap.xml 缺 ${p}`).toContain(p);
        expect(paths, '/contact 已 308 到 /about#contact，不该再进 sitemap').not.toContain('/contact');
    });
});

test.describe('新架构：API', () => {
    test('/api/feedback GET 可读（只读，不提交）', async ({ request }) => {
        const res = await request.get(`${TARGET}/api/feedback`);
        // 11-23 起读者意见只存中心库 D1；测试站按用户决定不配 D1（避免测试数据混进正式库），读接口回 503 是预期，正式站晋升后再验
        test.skip(res.status() === 503 && new URL(TARGET).hostname.startsWith('staging.'), `${SITE.host} 没配 D1 收件箱，/api/feedback 回 503 属预期，晋升后在正式站验`);
        expect(res.status()).toBe(200);
        const body = (await res.json()) as { success?: boolean; items?: unknown };
        expect(body.success).toBe(true);
        expect(Array.isArray(body.items), 'items 不是数组').toBe(true);
    });

    test('/api/version（有就测）', async ({ request }) => {
        const res = await request.get(`${TARGET}/api/version`);
        test.skip(res.status() === 404, `${SITE.host} 没有 /api/version`);
        expect(res.status()).toBe(200);
        const body = await res.json().catch(() => null);
        expect(body, '/api/version 返回的不是 JSON').toBeTruthy();
    });
});

/* ------------------------------------------------------------------ *
 * 首访耗时：只记录，不断言
 * ------------------------------------------------------------------ */

test.describe('新架构：条目页首访耗时（只记录）', () => {
    test.skip(!SITE.fullstack, `${SITE.host} 是静态站`);

    test('各类条目首访耗时', async ({ request }) => {
        // 带一次性查询串，尽量绕开 CDN 已缓存的那份，量到函数渲染的真实耗时。
        // 参数名用白名单里的 page（lib/item-query.ts）：别的参数会被 S1 的中间件 308 到干净地址，量到的就是 308 而不是渲染
        const bust = Date.now().toString(36);
        const rows = await Promise.all(ITEM_SAMPLES.map(async (s) => {
            const t0 = Date.now();
            try {
                const r = await request.get(`${TARGET}/item/${s.id}?page=${bust}`, { ...noFollow, timeout: 60_000 });
                await r.body();
                return { ...s, ms: Date.now() - t0, status: String(r.status()), cache: r.headers()['eo-cache-status'] ?? '-' };
            } catch (e) {
                return { ...s, ms: Date.now() - t0, status: `错误：${(e as Error).message.split('\n')[0]}`, cache: '-' };
            }
        }));
        for (const r of rows) {
            const line = `${r.kind} ${r.id}：${r.ms} ms（HTTP ${r.status}，EO-Cache-Status ${r.cache}）`;
            test.info().annotations.push({ type: '首访耗时', description: line });
            console.log(`首访耗时 ${line}`);
            if (r.ms > SLOW_FIRST_VISIT_MS) {
                test.info().annotations.push({ type: 'warning', description: `首访超过 ${SLOW_FIRST_VISIT_MS / 1000} 秒：${line}` });
                // GitHub Actions 会把这行渲染成告警
                console.log(`::warning title=条目页首访慢::${SITE.host} ${line}`);
            }
        }
    });
});
