/**
 * entry-packs.mjs — 条目聚类打包（纯函数，不碰文件系统）。
 *
 * 为什么：book-index 有约 154.5 万个条目文件（平均 1.4KB），按「个」存放、传输、计费都很贵；
 * 把相关条目放进同一个包，整包压缩（相邻条目的作者、朝代、来源高度重复）、文件数降到千级。
 * 设计与全量模拟见 docs/book-index-packs.md：T=150 时约 6.7 千包；模拟 T=72 的 brotli q11 压缩比 11.1 倍
 * （随机凑包 4.8 倍、逐条压 1.8 倍）；增删 200 条只变约 228 个包。
 *
 * 算法：
 *  1. 不可拆单元（atom）：Work 加它的全部 Book；Entity、Collection、找不到 Work 的 Book 各自一个单元。
 *  2. 关系感知排序：键 = (锚点, 分组, 层级, 序号, 单元 id, 是否 Book, id)。
 *     锚点：Work 取第一作者 entity_id，没有则取所属丛编，再取总集，再取自己；Book 跟它的 Work；Entity 取自己。
 *     分组：Work 取所属总集（related_works 的 collected_in／part_of），没有则自己。
 *     层级：总集本身在前、单篇在后；序号按 volume_index、order。
 *  3. 内容定义分块：沿序列走，每个单元之后，若 hash(单元 id) % T === 0 且当前包已有 ≥ MIN 条就切；
 *     满 MAX 条或 maxBytes 也强制切。切点只由单元自己决定，所以增删一条只改它所在的包，
 *     不像固定每 N 条一包那样让后面的包整体错位。
 *
 * 输出是确定的：同样的输入永远得到同样的包和同样的文件名。
 */
import { createHash } from 'crypto';

export const DEFAULT_PACK_OPTIONS = Object.freeze({
    /** 切点密度：平均每 T 个单元切一刀 */
    T: 150,
    /** 一个包至少多少条才允许在切点切 */
    min: 40,
    /** 一个包最多多少条（单元不拆，所以个别大单元会超出） */
    max: 600,
    /** 一个包最多多少字节（序列化前按条目 JSON 长度累计），0 = 不限 */
    maxBytes: 1_500_000,
    /** manifest 分片键长度（取 id 末几位） */
    shardKeyLength: 2,
});

const hash48 = (s) => parseInt(createHash('md5').update(s).digest('hex').slice(0, 12), 16);
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function parentOf(entry) {
    for (const r of entry.related_works ?? []) {
        if (r && (r.relation === 'collected_in' || r.relation === 'part_of') && typeof r.id === 'string') {
            const vi = typeof r.volume_index === 'number' ? r.volume_index : 0;
            return { id: r.id, order: vi * 1000 + (typeof r.order === 'number' ? r.order : 0) };
        }
    }
    return null;
}

/** 单元 id 与排序键 */
export function sortInfo(entry, works) {
    const type = entry.type;
    const id = entry.id;
    if (type === 'book') {
        const w = works.get(entry.work_id);
        if (w) {
            const wi = sortInfo(w, works);
            return { atom: wi.atom, key: [...wi.key.slice(0, 5), 1, id] };
        }
        const ci = entry.contained_in?.[0]?.id;
        return { atom: id, key: [ci ?? id, id, 2, 0, id, 1, id] };
    }
    if (type === 'work') {
        const par = parentOf(entry);
        const au = entry.authors?.[0]?.entity_id;
        const ci = entry.contained_in?.[0]?.id;
        const anchor = au ?? ci ?? par?.id ?? id;
        const group = par?.id ?? id;
        return { atom: id, key: [anchor, group, par ? 1 : 0, par?.order ?? 0, id, 0, id] };
    }
    // entity、collection、其他
    return { atom: id, key: [id, '', -1, 0, id, 0, id] };
}

function cmpKey(a, b) {
    for (let i = 0; i < a.length; i++) {
        const c = cmp(a[i], b[i]);
        if (c) return c;
    }
    return 0;
}

/**
 * 排序与分包只用到条目的少数字段：这里抽成「瘦条目」，大数据量（150 万条、2GB+）时只在内存里留瘦条目，包体按需再读（见 buildPacksLazy）。
 * @param {object} entry 完整条目
 * @param {number} [size] 条目序列化后的字节数，缺省按 JSON.stringify 算
 */
export function slimEntry(entry, size = JSON.stringify(entry).length) {
    const s = { id: entry.id, type: entry.type, size };
    if (entry.work_id) s.work_id = entry.work_id;
    const au = entry.authors?.[0]?.entity_id;
    if (au) s.authors = [{ entity_id: au }];
    const ci = entry.contained_in?.[0]?.id;
    if (ci) s.contained_in = [{ id: ci }];
    const rel = (entry.related_works ?? []).filter((r) => r && (r.relation === 'collected_in' || r.relation === 'part_of') && typeof r.id === 'string');
    if (rel.length) s.related_works = rel.map((r) => ({ relation: r.relation, id: r.id, volume_index: r.volume_index, order: r.order }));
    return s;
}

/** 由瘦条目规划分包（planPacks 的内核） */
export function planPacksFromSlims(slims, options = {}) {
    const o = { ...DEFAULT_PACK_OPTIONS, ...options };
    const works = new Map(slims.filter((e) => e.type === 'work').map((e) => [e.id, e]));
    const infos = slims.map((e) => ({ id: e.id, size: e.size, ...sortInfo(e, works) }));
    infos.sort((a, b) => cmpKey(a.key, b.key));
    const packs = [];
    let cur = [];
    let bytes = 0;
    for (let i = 0; i < infos.length; ) {
        const atom = infos[i].atom;
        let j = i;
        while (j < infos.length && infos[j].atom === atom) {
            cur.push(infos[j].id);
            bytes += infos[j].size;
            j++;
        }
        const cut = (cur.length >= o.min && hash48(atom) % o.T === 0) || cur.length >= o.max || (o.maxBytes > 0 && bytes >= o.maxBytes);
        if (cut) {
            packs.push(cur);
            cur = [];
            bytes = 0;
        }
        i = j;
    }
    if (cur.length) packs.push(cur);
    return packs;
}

/**
 * 规划分包。
 * @param {Array<object>} entries 条目（带 id、type 等字段）
 * @param {Partial<typeof DEFAULT_PACK_OPTIONS>} [options]
 * @returns {string[][]} 每包的条目 id 列表（包内按排序键排好）
 */
export function planPacks(entries, options = {}) {
    return planPacksFromSlims(entries.map((e) => slimEntry(e)), options);
}

/** 键排序的稳定 JSON（同样内容永远同样字节） */
export function stableStringify(v) {
    if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
    if (v && typeof v === 'object') {
        return `{${Object.keys(v)
            .sort()
            .map((k) => `${JSON.stringify(k)}:${stableStringify(v[k])}`)
            .join(',')}}`;
    }
    return JSON.stringify(v);
}

/**
 * 出包（流式）：内存里只有瘦条目；每个包按需 load(id) 读条目、写出后即丢。
 * @param {Array<object>} slims 瘦条目（slimEntry 的结果）
 * @param {(id: string) => object} load 取完整条目
 * @param {(pack: { name: string, ids: string[], body: string }) => void} onPack 每个包出来时调用
 * @returns {{ shards: Record<string, Record<string,string>>, root: string, packCount: number }}
 */
export function buildPacksLazy(slims, load, onPack, options = {}) {
    const o = { ...DEFAULT_PACK_OPTIONS, ...options };
    const planned = planPacksFromSlims(slims, o);
    const shards = {};
    for (const ids of planned) {
        const obj = {};
        for (const id of ids) obj[id] = load(id);
        const body = stableStringify(obj);
        // 包名＝首条 id＋内容哈希：不含序号，别处增删条目导致包数变化时，没动过的包文件名不变
        const name = `${ids[0]}.${createHash('sha256').update(body).digest('hex').slice(0, 8)}`;
        onPack({ name, ids, body });
        for (const id of ids) (shards[id.slice(-o.shardKeyLength)] ??= {})[id] = name;
    }
    const rootHash = createHash('sha256');
    for (const k of Object.keys(shards).sort()) {
        const sorted = Object.fromEntries(Object.entries(shards[k]).sort(([a], [b]) => cmp(a, b)));
        shards[k] = sorted;
        rootHash.update(`${k}\n${stableStringify(sorted)}\n`);
    }
    return { shards, root: rootHash.digest('hex').slice(0, 16), packCount: planned.length };
}

/**
 * 出包（全在内存里，小数据量与测试用）。
 * @returns {{ packs: Array<{ name: string, ids: string[], body: string }>, shards: Record<string, Record<string,string>>, root: string }}
 *  packs[].name = `<首条 id>.<内容哈希 8 位>`（无扩展名）；shards[后缀] = { id: 包名 }；root = 全部分片内容的哈希
 */
export function buildPacks(entries, options = {}) {
    const byId = new Map(entries.map((e) => [e.id, e]));
    const packs = [];
    const { shards, root } = buildPacksLazy(entries.map((e) => slimEntry(e)), (id) => byId.get(id), (p) => packs.push(p), options);
    return { packs, shards, root };
}

/**
 * 旧包保留：静态资源每次部署替换整站，读到旧指针的读者会请求已不在的旧包。
 * 做法：输出目录里带一份 packs-history.json（最近若干次发布各自引用的包名）；下一次出包时读上一次部署的这份历史，
 * 把最近 keep−1 次发布引用过而本次不再用的包原样带过来。文件总数超 maxFiles 就从最老的一次开始丢。
 *
 * @param {string[]} currentNames  本次发布的全部包名（无扩展名）
 * @param {string}   currentRoot   本次发布的 root（packs-root.json 的 root）
 * @param {{gens?: Array<{root: string, packs: string[]}>} | null} prevHistory 上次部署的历史（没有就 null）
 * @param {{keep?: number, maxFiles?: number, fixedFiles?: number}} [o] keep＝保留几次发布（含本次），fixedFiles＝包以外的固定文件数（分片等）
 * @returns {{ history: {gens: Array<{root: string, packs: string[]}>}, carry: string[] }} carry＝需要从上次部署目录带过来的包名
 */
export function planRetention(currentNames, currentRoot, prevHistory, o = {}) {
    const keep = o.keep ?? 20;
    const maxFiles = o.maxFiles ?? 18_000;
    const fixed = o.fixedFiles ?? 1_300;
    const cur = new Set(currentNames);
    const prev = (prevHistory?.gens ?? []).filter((g) => g && g.root !== currentRoot);
    const gens = [{ root: currentRoot, packs: [...currentNames].sort() }];
    let carry = new Set();
    for (const g of prev.slice(0, Math.max(0, keep - 1))) {
        const extra = g.packs.filter((n) => !cur.has(n) && !carry.has(n));
        if (cur.size + carry.size + extra.length + fixed > maxFiles) break;
        for (const n of extra) carry.add(n);
        gens.push({ root: g.root, packs: [...g.packs].sort() });
    }
    return { history: { gens }, carry: [...carry].sort() };
}
