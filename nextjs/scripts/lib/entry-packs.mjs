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
 * 规划分包。
 * @param {Array<object>} entries 条目（带 id、type 等字段）
 * @param {Partial<typeof DEFAULT_PACK_OPTIONS>} [options]
 * @returns {string[][]} 每包的条目 id 列表（包内按排序键排好）
 */
export function planPacks(entries, options = {}) {
    const o = { ...DEFAULT_PACK_OPTIONS, ...options };
    const works = new Map(entries.filter((e) => e.type === 'work').map((e) => [e.id, e]));
    const infos = entries.map((e) => ({ id: e.id, size: JSON.stringify(e).length, ...sortInfo(e, works) }));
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
 * 出包。
 * @returns {{ packs: Array<{ name: string, ids: string[], body: string }>, shards: Record<string, Record<string,string>>, root: string }}
 *  packs[].name = `<序号 5 位>.<内容哈希 8 位>`（无扩展名）；shards[后缀] = { id: 包名 }；root = 全部分片内容的哈希
 */
export function buildPacks(entries, options = {}) {
    const o = { ...DEFAULT_PACK_OPTIONS, ...options };
    const byId = new Map(entries.map((e) => [e.id, e]));
    const planned = planPacks(entries, o);
    const packs = [];
    const shards = {};
    planned.forEach((ids, n) => {
        const obj = {};
        for (const id of ids) obj[id] = byId.get(id);
        const body = stableStringify(obj);
        const name = `${String(n).padStart(5, '0')}.${createHash('sha256').update(body).digest('hex').slice(0, 8)}`;
        packs.push({ name, ids, body });
        for (const id of ids) (shards[id.slice(-o.shardKeyLength)] ??= {})[id] = name;
    });
    const rootHash = createHash('sha256');
    for (const k of Object.keys(shards).sort()) {
        const sorted = Object.fromEntries(Object.entries(shards[k]).sort(([a], [b]) => cmp(a, b)));
        shards[k] = sorted;
        rootHash.update(`${k}\n${stableStringify(sorted)}\n`);
    }
    return { packs, shards, root: rootHash.digest('hex').slice(0, 16) };
}
