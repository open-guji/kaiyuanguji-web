/**
 * 书影：从 IIIF manifest 取一册的各页影像（COS，数据域名 DATA_ORIGIN；overview#388／#389）。
 *
 * 地址：<base>/iiif/<bookId>/<册>/manifest.json；canvas 的 body 是 Choice，第一项是本站图（阅读档 1200 宽，
 * 来自 Commons／IA 的在后面）；原图宽度那一档（放大档，透视矫正要用）地址同形，只把 `/full/<宽>,/` 换成原图宽。
 *
 * 页码对照：对读数据（cord.json 每页的 `canvas`，`id` 形如 `…/iiif/<书>/canvas/<册2位>/<页序>`）给出每页对应的 IIIF 页序 `seq`
 * （leaf 号零填 4 位，合扫拆页带 a–d 后缀）；册号取自 canvas id（见 book-index-ui 的 `iiifVolumeOf`），阅读器按 `seq` 到本册
 * manifest 的 canvas 里对位取阅读档／原图档。格位 key 的「页」、cord 的 `page`、canvas 的 seq 是同一个数（扫描顺序号，从 1 起）；
 * 合扫拆页已拆成独立页，卷三 105–108 页各对应 0105a–d。第 1 页是书脊签，对读数据从第 3 页起。
 *
 * 图源（用户 12-08 定）：默认读 Commons——canvas 带 `bim:commons` 的页读 Commons 缩略图并在浏览器里摆正（commons-warp.ts）；
 * `preferCommons()` 探测 Commons 连不上（或读者选了本站图）才读 COS 整页（`bim:cos`）／本站图。Commons 单页取不到退回 COS 整页，再退本站图。
 * TODO（本卡不做）：本站图挂了换 IA 的前端回退链（canvas body Choice 的后几项）。
 */
import type { ReaderPageImage } from 'book-index-ui';
// 页面范围随 book-index-ui ≥0.66.4 的 ReaderPageImage.extent；这里按结构自带一份类型，旧版本的包也能编译（旧包忽略多出的字段）
interface PageExtent {
    src: { url?: string; w: number; h: number };
    H: number[];
    content: [number, number, number, number];
}
import { DATA_ORIGIN } from './hosts';
import { fetchRetry } from './fetch-retry';
import { commonsImageUrl, invert3, preferCommons, registerCommonsWarp, validCommons, validCos, type CanvasCommons } from './commons-warp';

export const FACSIMILE_BASE = process.env.NEXT_PUBLIC_FACSIMILE_BASE || `${DATA_ORIGIN}/iiif`;

interface IiifCanvas {
    id: string;
    label?: Record<string, string[]>;
    width: number;
    height: number;
    /** 海外读者的 Commons 书影（四庫總目文淵閣本）：缩略图地址与「缩略图 → 页图」的透视矩阵，见 ops/iiif/commons_warp.py */
    'bim:commons'?: unknown;
    /** 国内读者的单版整页（COS，1-bit 无损 WebP）：{url,width,height,matrix(整页图→页图)}，见 ops/iiif/pagemeta.py::bim_cos */
    'bim:cos'?: unknown;
    /** 页面范围（书影页面范围统一规范）：源图、页图→源图矩阵 H（9 个数，行优先）、版框内容区；见 pageExtentOf */
    'bim:page'?: unknown;
    /** 合扫页拆成的半叶号（史記等）；主图改指 COS 黑白整页后，页序也从这里取 */
    'bim:leaf'?: unknown;
    items?: { items?: { body?: { items?: IiifBodyItem[] } }[] }[];
}

/** 主图：Image（id）或 SpecificResource（source.id ＋ 区域选择，合扫页的 COS 整页） */
interface IiifBodyItem { id?: string; source?: { id?: string } | string; width?: number; height?: number }

function bodyUrlOf(b: IiifBodyItem | undefined): string | undefined {
    if (!b) return undefined;
    if (typeof b.id === 'string') return b.id;
    return typeof b.source === 'string' ? b.source : b.source?.id;
}

/** canvas 的页序段（leaf 号＋拆页字母）：先看主图地址的 `/<四位>[a-z]/full/`（旧本站档），
 * 主图改指 COS 黑白整页（`/srcbw/…`）后看 `bim:leaf`，再退 canvas id 尾段 */
export function leafOf(c: { id: string; 'bim:leaf'?: unknown }, bodyUrl: string | undefined): [string, string] | null {
    const m = /\/(\d{4})([a-z]?)\/full\//.exec(bodyUrl ?? '');
    if (m && !/\/srcbw\//.test(bodyUrl ?? '')) return [m[1], m[2]];
    const lf = c['bim:leaf'] as { leaf?: unknown; part?: unknown } | undefined;
    if (lf && typeof lf.leaf === 'number' && Number.isInteger(lf.leaf) && lf.leaf >= 0) {
        const part = typeof lf.part === 'string' && /^[a-z]?$/.test(lf.part) ? lf.part : '';
        return [leafSegment(lf.leaf), part];
    }
    const t = /\/(\d{4})([a-z]?)$/.exec(c.id);
    return t ? [t[1], t[2]] : null;
}

/** 页序（leaf 号）→ 页序段，如 3 → '0003' */
export function leafSegment(page: number): string {
    return String(page).padStart(4, '0');
}

/** 原图宽度一档的地址：把阅读档 `/full/<宽>,/` 换成原图宽 */
export function hiresUrlOf(readingUrl: string, fullWidth: number): string {
    return readingUrl.replace(/\/full\/\d+,\//, `/full/${fullWidth},/`);
}

/**
 * canvas 的 `bim:page` → 阅读器的页面范围。形状不对一律返回 undefined（该页退回页图整幅／运行时检测），不抛错：
 * `{ src: {url?, w, h}, H: 9 个有限数, content: [x, y, w, h]（w、h > 0） }`。
 */
export function pageExtentOf(raw: unknown): PageExtent | undefined {
    if (!raw || typeof raw !== 'object') return undefined;
    const r = raw as { src?: { url?: unknown; w?: unknown; h?: unknown }; H?: unknown; content?: unknown };
    const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
    const src = r.src;
    if (!src || !finite(src.w) || !finite(src.h) || src.w <= 0 || src.h <= 0) return undefined;
    if (!Array.isArray(r.H) || r.H.length !== 9 || !r.H.every(finite) || Math.abs(r.H[8]) < 1e-9) return undefined;
    const c = r.content;
    if (!Array.isArray(c) || c.length !== 4 || !c.every(finite) || c[2] <= 0 || c[3] <= 0) return undefined;
    const url = typeof src.url === 'string' && /^https:\/\//.test(src.url) ? src.url : undefined;
    // 版心三档的另外两种取景：none（页图坐标）、full（源图坐标，要 src.url 才用）；形状不对的那一项丢掉
    const rect = (v: unknown): [number, number, number, number] | undefined =>
        Array.isArray(v) && v.length === 4 && v.every(finite) && v[2] > 0 && v[3] > 0 ? (v as [number, number, number, number]) : undefined;
    const rv = (r as { views?: { none?: unknown; full?: unknown } }).views;
    const none = rv && typeof rv === 'object' ? rect(rv.none) : undefined;
    const full = rv && typeof rv === 'object' ? rect(rv.full) : undefined;
    return {
        src: { ...(url ? { url } : {}), w: src.w, h: src.h }, H: r.H as number[], content: c as [number, number, number, number],
        ...(none || full ? { views: { ...(none ? { none } : {}), ...(full ? { full } : {}) } } : {}),
    };
}

/**
 * 用整页图（Commons 缩略图或 COS 单版）换掉 extent.src：「显示完整书页」开时显示这张整页，字框经 H＝inv(matrix)（页图→整页图）画上去。
 * views.full 原在旧源图坐标，随整页图缩放。没有 bim:page 的页造一个：content＝整个页图。
 */
function extentWithWholePage(ext: PageExtent | undefined, whole: { url: string; width: number; height: number; matrix: number[] }, pageW: number, pageH: number): PageExtent | undefined {
    let H: number[];
    try { H = invert3(whole.matrix.map(v => v / whole.matrix[8])); } catch { return ext; }
    const k = ext ? whole.width / ext.src.w : 1;
    const views = ext && (ext as { views?: { none?: unknown; full?: number[] } }).views;
    const full = views?.full ? views.full.map(v => v * k) : undefined;
    const rest = views ? { ...views, ...(full ? { full } : {}) } : undefined;
    return {
        ...(ext ?? { content: [0, 0, pageW, pageH] as [number, number, number, number] }),
        src: { url: whole.url, w: whole.width, h: whole.height },
        H,
        ...(rest ? { views: rest } : {}),
    } as PageExtent;
}

function commonsAlt(cm: unknown): string {
    const a = (cm as { attribution?: unknown } | null)?.attribution;
    return typeof a === 'string' && a ? a : 'Wikimedia Commons';
}

/**
 * 3840 档 Commons 缩略图 → 同一页的 1920 档（Commons 标准缩略图宽度，同样是页面缩略图 URL 里的 `-<宽>px-`）：
 * 缩略图缩小一半，矩阵（缩略图像素 → 页图像素）的前两列各乘 2（H' ＝ H·diag(2,2,1)）。
 * 不是 3840 档（地址里没有 `-3840px-`）或宽高对不上就不换，返回 null（照读原档）。
 */
export function halfCommons(c: CanvasCommons): CanvasCommons | null {
    if (c.width !== 3840 || !c.url.includes('-3840px-')) return null;
    const m = c.matrix;
    return {
        ...c,
        url: c.url.replace('-3840px-', '-1920px-'),
        width: 1920,
        height: Math.round(c.height / 2),
        matrix: [m[0] * 2, m[1] * 2, m[2], m[3] * 2, m[4] * 2, m[5], m[6] * 2, m[7] * 2, m[8]],
    };
}

/** manifest 的 canvas 列表 → 阅读器的书影页。取不到页序的 canvas 跳过 */
export function canvasesToImages(canvases: IiifCanvas[], opts: { commons?: boolean; reading?: boolean } = {}): ReaderPageImage[] {
    const out: ReaderPageImage[] = [];
    let ext: ReturnType<typeof pageExtentOf>;
    for (const c of canvases) {
        const firstUrl = bodyUrlOf(c.items?.[0]?.items?.[0]?.body?.items?.[0]);
        const m = firstUrl ? leafOf(c, firstUrl) : null;
        if (!firstUrl || !m) continue;
        // 主图已是 COS 黑白整页（旧本站档删了）：没有「原图宽」一档可换，退回就用它本身
        const fallback = /\/srcbw\//.test(firstUrl) ? firstUrl : hiresUrlOf(firstUrl, c.width);
        const leaf = parseInt(m[0], 10);
        // 海外读者：有 Commons 摆正矩阵的页改读 Commons 3840 档（半页约 1615 像素宽），地址带摆正参数，出错退回本站图
        const cm = opts.commons && validCommons(c['bim:commons']) ? c['bim:commons'] : null;
        // Commons 连不上（或没有 Commons 矩阵的页）：有 bim:cos 的读 COS 单版整页，走同一条摆正路径
        const cosRaw = validCos(c['bim:cos']) ? c['bim:cos'] : null;
        const cosUrl = cosRaw ? commonsImageUrl(cosRaw, c.width, c.height, fallback) : null;
        // Commons 这一页取不到（冷门页 429、超时）先退 COS 整页（同样摆正），没有 COS 整页再退本站图
        const commonsUrl = cm ? commonsImageUrl(cm, c.width, c.height, cosUrl ?? fallback) : null;
        // 阅读（opts.reading）：显示约 440×580 CSS 像素，开页还要预取下一页，用 3840 档（约 2.3–3MB 一张）是浪费：
        // 阅读与预取读 1920 档（约 0.9–1.1MB），放大（hiresUrl）才读 3840。校对页要裁字，不传 reading，仍全用 3840
        const readingCm = cm && opts.reading ? halfCommons(cm) : null;
        const readingUrl = readingCm ? commonsImageUrl(readingCm, c.width, c.height, cosUrl ?? fallback) : null;
        const cos = !cm ? cosRaw : null;
        const whole = cm ?? cos;
        const warpedUrl = commonsUrl ?? (cos ? cosUrl : null);
        const rawExt = pageExtentOf(c['bim:page']);
        ext = whole ? extentWithWholePage(rawExt, whole, c.width, c.height) : rawExt;
        out.push({
            url: readingUrl ?? warpedUrl ?? firstUrl,
            hiresUrl: warpedUrl ?? fallback,
            ...(commonsUrl ? { alt: commonsAlt(cm) } : {}),
            width: c.width,
            height: c.height,
            ...(ext ? ({ extent: ext } as object) : {}),
            // 页序以 canvas id 尾段为准（统一规范：canvas seq ＝ cord page 四位补零）；老 manifest（半叶编号）尾段与图片 URL 一致，行为不变
            seq: /\/(\d{4})$/.test(c.id) ? c.id.slice(-4) : m[0] + m[1],
            // 拆页（合扫页拆成 a–d）的页号与 leaf 号不对应，不给 pageNo，对读按 seq 对位
            ...(m[1] ? {} : { pageNo: leaf }),
            label: m[1] ? `第 ${leaf}${m[1]} 頁` : `第 ${leaf} 頁`,
        });
    }
    return out;
}

const cache = new Map<string, Promise<ReaderPageImage[] | null>>();

/** 册号的几种写法：URL 上的 `2` 与 IIIF 目录的 `02` 是同一册（位数统一迁移前后都要取得到）；纯数字才变，原写法排第一 */
export function facsimileVolVariants(vol: string): string[] {
    if (!/^\d+$/.test(vol)) return [vol];
    const bare = vol.replace(/^0+(?=\d)/, '');
    return [...new Set([vol, bare.padStart(2, '0'), bare])];
}

function loadFacsimileExact(bookId: string, vol: string, reading: boolean): Promise<ReaderPageImage[] | null> {
    const url = `${FACSIMILE_BASE}/${bookId}/${vol}/manifest.json`;
    const cacheKey = reading ? `${url}#reading` : url;
    let p = cache.get(cacheKey);
    if (!p) {
        registerCommonsWarp();   // COS 单版整页也走同一条摆正路径
        // manifest 没在边缘缓存里时回源 COS 偶发 522（10 秒才回）：单次 4 秒超时＋重试，不然取不到整页图和裁图全没有（12-17 清缓存后第 3 册校对页）
        p = Promise.all([fetchRetry(url).then(r => (r.ok ? r.json() : null)), preferCommons()])
            .then(([m, commons]) => (m && Array.isArray(m.items) ? canvasesToImages(m.items, { commons, reading }) : null))
            .catch(() => null);
        cache.set(cacheKey, p);
        p.then(v => { if (!v) cache.delete(cacheKey); });
    }
    return p;
}

/** 取一册的书影页；失败返回 null（不缓存失败）。册号按几种写法依次试（见 facsimileVolVariants） */
export async function loadFacsimile(bookId: string, vol: string): Promise<ReaderPageImage[] | null> {
    for (const v of facsimileVolVariants(vol)) {
        const got = await loadFacsimileExact(bookId, v, false);
        if (got) return got;
    }
    return null;
}

/** 阅读页用：同 loadFacsimile，但阅读与预取读 1920 档 Commons 缩略图，放大才读 3840（见 canvasesToImages 的 reading） */
export async function loadReadingFacsimile(bookId: string, vol: string): Promise<ReaderPageImage[] | null> {
    for (const v of facsimileVolVariants(vol)) {
        const got = await loadFacsimileExact(bookId, v, true);
        if (got) return got;
    }
    return null;
}
