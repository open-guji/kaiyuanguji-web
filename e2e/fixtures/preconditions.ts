/**
 * 前置条件 —— 用例跑之前先确认「它断言的那个前提还成立吗」。
 *
 * 这套东西针对的是本仓两类反复出现的**假红**：验收本身没发现任何回归，
 * 但用例的前提悄悄没了，于是红灯照亮，真正的回归反而被淹没。
 *
 *   1. 前端版本没跟上。
 *      新用例断言的是 book-index-ui 新版才有的行为，而它先于版本升级
 *      落到 main —— 那次部署装的还是旧包，用例必然挂。
 *      #177（5c74bd7 人物页版式，4 条）与 #179（dc995da 空状态，3 条）
 *      两次红都是这么来的，各自被下一笔「升级 book-index-ui」冲绿。
 *      → requireUiVersion()：站点比要求的版本旧就跳过，版本升上去后自动生效。
 *
 *   2. 数据样本被整理掉了。
 *      「什么都没有的条目」这个属性正是本项目每天在消灭的东西
 *      （生产库实测：空作品 2 / 91,686，空人物 451 / 30,159）。
 *      把某个 ID 写死在用例里，等于赌它永远没人整理。
 *      → pickEmptySample()：运行时逐个验证候选，取第一个仍然成立的。
 *
 * 两者都选择**跳过**而非失败。这套 e2e 是发版验收门禁，职责是拦住线上回归，
 * 不是督促数据整理；前提不在了就没有可断言的东西，为此挡住部署是错的。
 * 跳过会带着原因出现在 Playwright 报告里，覆盖真的掉了看得见。
 */
import { test, type APIRequestContext, type Page } from '@playwright/test';
import { DATA_BASE, TARGET } from './anchors';
import { dataUrl, fetchLatest, type DataVersion } from './version';
import { describeFailure, getWithEdgeRetry } from './edge-retry';

/* ------------------------------------------------------------------ *
 * 前端版本
 * ------------------------------------------------------------------ */

/** 站点 <meta name="bim-ui-version">，由 next.config.ts 注入实际打包的版本 */
let uiVersionCache: string | undefined;

/**
 * 读线上站点实际部署的 book-index-ui 版本。
 * 不开浏览器——直接取 HTML 里的 meta；每个 worker 成功读到一次后就复用。
 *
 * 只缓存成功的结果：读失败若也缓存，一次网络抖动就会让该 worker 里所有带
 * 版本门禁的用例全部静默跳过——正是这套机制要避免的那种「假绿」。
 */
export async function fetchUiVersion(request: APIRequestContext): Promise<string | null> {
    if (uiVersionCache !== undefined) return uiVersionCache;
    const res = await request.get(`${TARGET}/book-index?_=${Date.now()}`);
    if (!res.ok()) return null;
    const html = await res.text();
    const m = html.match(/<meta[^>]+name=["']bim-ui-version["'][^>]+content=["']([^"']*)["']/i);
    if (!m?.[1]) return null;
    uiVersionCache = m[1];
    return uiVersionCache;
}

/** 只比 major.minor.patch，忽略预发布后缀。a<b 返回负数 */
export function cmpVersion(a: string, b: string): number {
    const parse = (v: string) =>
        (v.split('-')[0].split('.').map((n) => Number.parseInt(n, 10) || 0));
    const [x, y] = [parse(a), parse(b)];
    for (let i = 0; i < 3; i++) {
        if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
    }
    return 0;
}

/**
 * 声明本用例需要的最低 book-index-ui 版本；站点比它旧就跳过。
 *
 * 这让「先写用例、后升版本」成为安全的两步走：用例可以随重构一起进 main，
 * 在旧版站点上自动休眠，等升级那笔部署一上线就开始真正把关。
 *
 * 站点读不出版本时（meta 尚未随该版本上线）同样跳过——只可能发生在
 * 本次改动上线之前，之后就不会了。
 */
export async function requireUiVersion(
    request: APIRequestContext,
    min: string,
    feature: string,
): Promise<void> {
    const live = await fetchUiVersion(request);
    if (live === null) {
        test.skip(true, `站点未暴露 bim-ui-version，无法确认前端版本；「${feature}」需 >= ${min}`);
        return;
    }
    test.skip(
        cmpVersion(live, min) < 0,
        `线上 book-index-ui ${live} < ${min}，「${feature}」尚未上线——升级版本后本用例自动生效`,
    );
}

/* ------------------------------------------------------------------ *
 * 新结构文本数据（overview#307）
 * ------------------------------------------------------------------ */

/**
 * 阅读页只认新结构（items/<id>/manifest.json + <key>/）。文本迁移落地前，站点上这个条目的
 * /read/<id> 是 404；这类用例断言的是「迁移后」的行为，前提不在就跳过，迁移后自动生效。
 * 只看页面状态码，不猜数据布局（散列布局、版本号前缀都不用管）。
 */
export async function requireNewTextData(request: APIRequestContext, id: string, feature: string): Promise<void> {
    const res = await request.get(`${TARGET}/read/${id}`, { maxRedirects: 0 });
    test.skip(
        res.status() === 404,
        `${TARGET} 上 ${id} 还没有新结构文本数据（/read/${id} 为 404）；「${feature}」待文本迁移落地后自动生效`,
    );
}

/**
 * 某本书的某个文本文件（如 `original/003.cord.json`）在数据层上有没有。
 * 线上文本在 COS 的 h1 哈希寻址里（指针 → 根清单 → 分片），站点自己的 /data/items/... 是 404，
 * 所以不能用站点地址探测；h1 指针不存在（旧布局）才退回 current/items/ 下的现行路径。
 * 清单里确实没有才跳过：这类用例断言的是「这份数据上线后」的行为（overview#421）；
 * 取清单本身失败（非 404 的 HTTP 错、网络错）会抛错让用例变红，不当成「没上线」。
 */
export async function requireTextFile(request: APIRequestContext, id: string, relPath: string, feature: string): Promise<void> {
    const has = await hasTextFile(request, id, relPath);
    test.skip(!has, `${DATA_BASE} 上还没有 ${id}/${relPath}；「${feature}」待这份数据上线后自动生效`);
}

/**
 * 章的 cord 文件在章条目里叫什么（`cord_file`，如 02.cord.json）以数据为准，不写死——册名位数会变（12-09：002.cord.json 不在了、现行是 02.cord.json）。
 * 读不到 index.json、没有这章或没声明 cord_file 都按「数据没上线」跳过；其余同 requireTextFile。
 */
export async function requireChapterCord(request: APIRequestContext, id: string, n: number, feature: string): Promise<void> {
    const { res } = await getWithEdgeRetry(() => request.get(`${DATA_BASE}/current/items/${id}/default/index.json?_=${Math.floor(Date.now() / 60000)}`));
    let cordFile = '';
    if (res.ok()) {
        const idx = await res.json() as { chapters?: Array<{ n?: number; cord_file?: string }> };
        cordFile = idx.chapters?.find((c) => Number(c.n) === n)?.cord_file || '';
    }
    test.skip(!cordFile, `${DATA_BASE} 上 ${id} 的章条目里没有第 ${n} 章的 cord_file；「${feature}」待这份数据上线后自动生效`);
    await requireTextFile(request, id, `default/${cordFile}`, feature);
}

async function hasTextFile(request: APIRequestContext, id: string, relPath: string): Promise<boolean> {
    // 503／522／524／525 是边缘瞬时错误（overview#484），退避 2s／5s／10s 重试；仍失败才抛，信息里带 EO-LOG-UUID 等头
    const get = async (url: string, method: 'get' | 'head' = 'get') => {
        const { res, retries, firstStatus, hdr } = await getWithEdgeRetry(() => request[method](url));
        return { res, why: describeFailure(res, retries, firstStatus, hdr) };
    };
    const { res: ptr, why: ptrWhy } = await get(`${DATA_BASE}/h1/text-manifest-root.json?_=${Math.floor(Date.now() / 60000)}`);
    // 指针确实不存在（404）才是旧布局，退回现行路径；其余失败（5xx、网络错）抛出，不当成「数据没上线」而跳过
    if (ptr.status() === 404) {
        // 退回现行路径的 HEAD 也走重试；只有 200 算有、404 算没有，其余（含重试后仍是 5xx）抛出，不当成「没有」而跳过
        const { res: head, why: headWhy } = await get(`${DATA_BASE}/current/items/${id}/${relPath}`, 'head');
        if (head.ok()) return true;
        if (head.status() === 404) return false;
        // EdgeOne 对「不存在的对象」的 HEAD 回 403（GET 才回 404；12-09 实测 002.cord.json）：403 再用 GET 复核，GET 是 404 才算没有
        if (head.status() === 403) {
            const { res: full } = await get(`${DATA_BASE}/current/items/${id}/${relPath}`);
            if (full.ok()) return true;
            if (full.status() === 404) return false;
        }
        throw new Error(`current/items/${id}/${relPath} 取不到：${headWhy}`);
    }
    if (!ptr.ok()) throw new Error(`h1/text-manifest-root.json 取不到：${ptrWhy}`);
    const root = (await ptr.json()).root as string | undefined;
    if (!root) throw new Error('h1/text-manifest-root.json 里没有 root');
    const { res: rootRes, why: rootWhy } = await get(`${DATA_BASE}/h1/text-roots/${root}`);
    if (!rootRes.ok()) throw new Error(`h1/text-roots/${root} 取不到：${rootWhy}`);
    const rootDoc = await rootRes.json() as { shardKeyLength: number; shards: Record<string, string> };
    const key = id.slice(-rootDoc.shardKeyLength);
    const shardHash = rootDoc.shards[key];
    if (!shardHash) return false; // 根清单里没有这个分片：这本书确实没有文本
    const { res: shardRes, why: shardWhy } = await get(`${DATA_BASE}/h1/text-manifest/${key}.${shardHash}.json`);
    if (!shardRes.ok()) throw new Error(`h1/text-manifest/${key}.${shardHash}.json 取不到：${shardWhy}`);
    const shard = await shardRes.json() as Record<string, Record<string, string>>;
    return Boolean(shard[id]?.[relPath]);
}

/**
 * 阅读首页分区数据（overview#308：read/sections.json 与 read/period/…）。新的打包脚本跑过一版数据之前，
 * /read 只显示「正在准备」、/read?period=… 是 404；这类用例断言的是「数据上线后」的行为，前提不在就跳过。
 * 同样只看页面，不猜数据布局。
 */
export async function requireReadSections(request: APIRequestContext, feature: string): Promise<void> {
    const res = await request.get(`${TARGET}/read?period=song`, { maxRedirects: 0 });
    test.skip(
        res.status() === 404,
        `${TARGET} 上还没有阅读首页分区数据（/read?period=song 为 404）；「${feature}」待新数据上线后自动生效`,
    );
}

/**
 * 元数据首页分区数据（meta-home/sections.json，overview#322 块 A）上线了没有。
 * /book-index 是静态页，分区数据在浏览器里取；数据没上线时页面只出检索框、最近浏览与授权说明，分区用例跳过。
 */
export async function requireMetaHomeData(request: APIRequestContext, feature: string): Promise<void> {
    const res = await request.get(`${DATA_BASE}/current/meta-home/sections.json?_=${Date.now()}`);
    test.skip(
        !res.ok(),
        `${DATA_BASE} 上还没有元数据首页分区数据（current/meta-home/sections.json 为 ${res.status()}）；「${feature}」待新数据上线后自动生效`,
    );
}

/* ------------------------------------------------------------------ *
 * 空状态样本
 * ------------------------------------------------------------------ */

type Entry = Record<string, unknown>;

const len = (v: unknown) => (Array.isArray(v) ? v.length : 0);

/**
 * 墓碑条目（已合并 / 已升格）。字段确实是空的，但「空」的原因是它被指向了
 * 别处，不是数据稀疏——UI 将来给 merged_into 补上重定向是完全合理的演进
 * （promoted_to 早已如此），那时拿墓碑当空状态样本就会挂。一律不用。
 *
 * 原用例锚的 d59f2q8ge0ap（田穰苴司馬法）正是这种条目：整条只有
 * {id, type, title, merged_into}。
 */
function isTombstone(e: Entry): boolean {
    return Boolean(e.merged_into ?? e._promoted_to ?? e.promoted_to);
}

/**
 * 作品页是否落在「尚未著錄該作品的版本、資源與書目收錄。」那个分支。
 *
 * 对齐 book-index-ui 0.7.3 的判据（dist/index.cjs）：
 *   版本 0 && 资源 buckets 0 && mirrors 0 && !indexed_by && !emendated_by
 *   && 关联作品分组 0 && !description.text
 * 这里按条目源字段判断——源字段全空，UI 就没有任何东西可渲染。
 * schema-v2（overview#458）：新数据把版本／关联／所属丛编放在 _books／_related／_collections，
 * 旧字段缺失；两套都要看，否则新数据里每部作品都会被误判成「空」。
 */
export function isEmptyWork(e: Entry): boolean {
    const desc = e.description as { text?: string } | undefined;
    return (
        !isTombstone(e) &&
        len(e.books) === 0 &&
        len(e._books) === 0 &&
        len(e.resources) === 0 &&
        len(e.indexed_by) === 0 &&
        len(e.emendated_by) === 0 &&
        len(e.related_works) === 0 &&
        len(e._related) === 0 &&
        len(e.contained_in) === 0 &&
        len(e._collections) === 0 &&
        !e.collated_edition &&
        !desc?.text
    );
}

/** 人物页是否落在「尚未著錄該人物的關聯作品。」分支：只看关联作品 */
export function isEmptyEntity(e: Entry): boolean {
    return !isTombstone(e) && len(e.works) === 0 && len(e._works) === 0;
}

export interface EmptySample {
    id: string;
    entry: Entry;
}

/**
 * 从候选池里挑一个**当下仍然为空**的条目。
 *
 * 逐个拉 entry JSON 验证，取第一个满足的。取不到（404，条目被合并/改 ID）
 * 或已被整理过的一律跳过不用。全池皆空时返回 null，由调用方 skip。
 */
export async function pickEmptySample(
    request: APIRequestContext,
    candidates: readonly string[],
    isEmpty: (e: Entry) => boolean,
    version?: DataVersion,
): Promise<EmptySample | null> {
    const v = version ?? (await fetchLatest(request));
    for (const id of candidates) {
        const res = await request.get(dataUrl(`current/entry/${id}.json`, v.commitId));
        if (!res.ok()) continue;          // 条目没了：合并、改 ID 或尚未上线
        const entry = (await res.json()) as Entry;
        if (isEmpty(entry)) return { id, entry };
    }
    return null;
}

/**
 * 阅读器右侧「阅读设置」侧栏（overview#463，book-index-ui 新版）：专名线、标点等开关收在里面，默认收起。
 * 旧版 UI 没有这个键、开关直接在顶栏，此时什么也不做，所以新旧版都能跑。
 */
export async function setReaderSettings(page: Page, open: boolean): Promise<void> {
    const btn = page.getByRole('button', { name: /^(阅读设置|閱讀設置)$/ });
    if (await btn.count() === 0) return;
    if ((await btn.getAttribute('aria-expanded')) !== String(open)) await btn.click();
}

/**
 * 把「专名线」开到完整档（需先打开阅读设置侧栏）。ui ≥ 0.50.0 是「不显示／精简／完整」三档分段控件，
 * 更早是单个带 aria-pressed 的按钮；两种都认。已经是完整档（或按钮已按下）就不点。
 */
export async function ensureProperNamesFull(page: Page): Promise<void> {
    const group = page.getByRole('group', { name: /^(专名线|專名線)$/ });
    if (await group.count()) {
        const full = group.getByRole('button', { name: /^完整$/ });
        if ((await full.getAttribute('aria-pressed')) !== 'true') await full.click();
        return;
    }
    const toggle = page.getByRole('button', { name: /专名线|專名線/ });
    if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
}
