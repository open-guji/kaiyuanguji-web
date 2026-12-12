/**
 * 汉字字典：把一个字的记录整理成页面上的各组关系。口径同 hanzi 库：
 *   - 来源家族同 `guji_hanzi/families.py`：数「几家字典认」时同一路出身只算一家；
 *     两家以上或有刻本实证＝确证（红框）。项目组字表、字统网、部件檢索只当证据，不计家数。
 *   - 同一对字不同来源、不同方向都摆出来，不替读者选边。
 *   - 字统网连线 zi:link 噪声大（如字喃同音），默认不显示。
 */
import type { ZiRecord } from './data';

/** 来源标签 → 简称 */
const LABELS: Record<string, string> = {
    twedu: '教育部',
    hydzd: '大字典',
    'hydzd-borrowed': '大字典通假',
    dypytz: '第一批异体字整理表',
    yitizi: 'yitizi',
    'cjkvi-simplified': '简繁表',
    'charcomp:rt': '部件检索',
    'charcomp:vt': '部件变体',
    'yibai:lv1': 'IDS',
    unihan: 'Unihan',
    'unihan:irg': 'Unihan 源编号',
    zi: '字统网',
    'local:zibiao': '项目组字表',
    'local:keben': '刻本实证',
    'local:never': '人定',
    'unihan:kSemanticVariant': 'Unihan 语义',
    'unihan:kZVariant': 'Unihan Z',
    'unihan:kSpecializedSemanticVariant': 'Unihan 部分',
    'unihan:kSimplifiedVariant': 'Unihan 简',
    'unihan:kTraditionalVariant': 'Unihan 繁',
    'unihan:kSpoofingVariant': 'Unihan 易混',
    'zi:link': '字统网连线',
    'near:v1': '形近表',
    'near:ids-v1': 'IDS 形近',
};

export function sourceLabel(src: string): string {
    return LABELS[src] ?? (src.startsWith('zi:') ? `字统网·${src.slice(3)}` : src);
}

/** 来源 → 家族（同 families.py 的 SOURCE_FAMILY） */
export const SOURCE_FAMILY: Record<string, string> = {
    twedu: 'moe',
    hydzd: 'hydzd',
    yitizi: 'yitizi',
    'unihan:kSemanticVariant': 'unihan',
    'unihan:kZVariant': 'unihan',
    'local:keben': 'keben',
};

/** 证据或旁证：灰色标签，不计家数 */
export function isWeakSource(src: string): boolean {
    return src === 'charcomp:rt' || src === 'local:zibiao' || src.startsWith('zi:') || src.startsWith('near:');
}

/** 人定、刻本实证：本项目自己的结论，朱色标签 */
export function isOwnSource(src: string): boolean {
    return src === 'local:keben' || src === 'local:never';
}

export type GroupKey = 'var' | 'simp' | 'borrow' | 'dist' | 'rel' | 'near';

export interface Group {
    key: GroupKey;
    title: string;
    desc: string;
    rels: string[];
}

export const GROUPS: Group[] = [
    { key: 'var', title: '异体', desc: '与本字互为异体。红框：两家以上字典认（同一路出身只算一家），或有刻本实证', rels: ['variant', 'z', 'variant_partial'] },
    { key: 'simp', title: '繁简', desc: '简繁对应，只作关系证据，不当异体', rels: ['simp'] },
    { key: 'borrow', title: '通假', desc: '不同的词，永不当异体', rels: ['borrow'] },
    { key: 'dist', title: '人定不是同一个字', desc: '本项目审定的负边，查异体族时剔除', rels: ['distinct'] },
    { key: 'rel', title: '部件对应', desc: '部件检索的类推关系，没有细分异体或简化', rels: ['related'] },
    { key: 'near', title: '形近易混', desc: 'Unihan 易混形与本项目形近对表', rels: ['spoof', 'near'] },
];

export interface Partner {
    ch: string;
    sources: string[];
    /** 本组里出现过的方向 */
    roles: Set<string>;
    /** 异体字典家数 */
    families: number;
    /** 确证：两家以上，或有刻本实证 */
    confirmed: boolean;
}

export interface Options {
    /** 显示字统网连线 */
    showLink: boolean;
}

export const DEFAULT_OPTIONS: Options = { showLink: false };

/** 某一组的相关字，按家数、来源数、码位排序 */
export function partners(rec: ZiRecord, group: Group, opt: Options = DEFAULT_OPTIONS): Partner[] {
    const m = new Map<string, { src: Set<string>; roles: Set<string> }>();
    const get = (ch: string) => {
        let p = m.get(ch);
        if (!p) { p = { src: new Set(), roles: new Set() }; m.set(ch, p); }
        return p;
    };
    for (const [other, rels] of Object.entries(rec.r ?? {})) {
        for (const [rel, dir, srcs] of rels) {
            if (!group.rels.includes(rel)) continue;
            const kept = srcs.filter((s) => opt.showLink || s !== 'zi:link');
            if (!kept.length) continue;
            const p = get(other);
            kept.forEach((s) => p.src.add(s));
            if (dir) p.roles.add(dir);
        }
    }
    if (group.rels.includes('near')) {
        for (const [other, src] of rec.n ?? []) get(other).src.add(src);
    }
    return [...m.entries()]
        .map(([ch, p]) => {
            const fams = new Set([...p.src].map((s) => SOURCE_FAMILY[s]).filter(Boolean));
            const sources = [...p.src].sort((a, b) => Number(isWeakSource(a)) - Number(isWeakSource(b)) || a.localeCompare(b));
            return { ch, sources, roles: p.roles, families: fams.size, confirmed: fams.size >= 2 || fams.has('keben') };
        })
        .sort((a, b) => b.families - a.families || b.sources.length - a.sources.length || a.ch.codePointAt(0)! - b.ch.codePointAt(0)!);
}

/** 对方在本组里的角色（给人看的一两个字） */
export function roleText(p: Partner, key: GroupKey): string {
    const lt = p.roles.has('<');
    const gt = p.roles.has('>');
    if (key === 'var') {
        if (lt && gt) return '两说';
        if (lt) return '正字';
        if (gt) return '异体';
    }
    if (key === 'simp') {
        if (lt && gt) return '两说';
        if (lt) return '繁';
        if (gt) return '简';
    }
    return '';
}

/** 本字有没有确证异体（右栏红点） */
export function hasConfirmedVariant(rec: ZiRecord): boolean {
    return partners(rec, GROUPS[0]).some((p) => p.confirmed);
}

/** 本字有没有任何关系（右栏灰点） */
export function hasRelations(rec: ZiRecord): boolean {
    return Object.values(rec.r ?? {}).some((rels) => rels.some(([, , srcs]) => srcs.some((s) => s !== 'zi:link')));
}
