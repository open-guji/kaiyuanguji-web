/**
 * 漢字字典：把一個字的記錄整理成頁面上的各組關係。口徑同 hanzi 庫：
 *   - 來源家族同 `guji_hanzi/families.py`：數「幾家字典認」時同一路出身只算一家；
 *     兩家以上或有刻本實證＝確證（紅框）。項目組字表、字統網、部件檢索只當證據，不計家數。
 *   - 同一對字不同來源、不同方向都擺出來，不替讀者選邊。
 *   - 字統網連線 zi:link 噪聲大（如字喃同音），默認不顯示。
 */
import type { ZiRecord } from './data';

/** 來源標籤 → 簡稱 */
const LABELS: Record<string, string> = {
    twedu: '教育部',
    hydzd: '大字典',
    'hydzd-borrowed': '大字典通假',
    dypytz: '第一批異體字整理表',
    yitizi: 'yitizi',
    'cjkvi-simplified': '簡繁表',
    'charcomp:rt': '部件檢索',
    'charcomp:vt': '部件變體',
    'yibai:lv1': 'IDS',
    unihan: 'Unihan',
    'unihan:irg': 'Unihan 源編號',
    zi: '字統網',
    'local:zibiao': '項目組字表',
    'local:keben': '刻本實證',
    'local:never': '人定',
    'unihan:kSemanticVariant': 'Unihan 語義',
    'unihan:kZVariant': 'Unihan Z',
    'unihan:kSpecializedSemanticVariant': 'Unihan 部分',
    'unihan:kSimplifiedVariant': 'Unihan 簡',
    'unihan:kTraditionalVariant': 'Unihan 繁',
    'unihan:kSpoofingVariant': 'Unihan 易混',
    'zi:link': '字統網連線',
    'near:v1': '形近表',
    'near:ids-v1': 'IDS 形近',
};

export function sourceLabel(src: string): string {
    return LABELS[src] ?? (src.startsWith('zi:') ? `字統網·${src.slice(3)}` : src);
}

/** 來源 → 家族（同 families.py 的 SOURCE_FAMILY） */
export const SOURCE_FAMILY: Record<string, string> = {
    twedu: 'moe',
    hydzd: 'hydzd',
    yitizi: 'yitizi',
    'unihan:kSemanticVariant': 'unihan',
    'unihan:kZVariant': 'unihan',
    'local:keben': 'keben',
};

/** 證據或旁證：灰色標籤，不計家數 */
export function isWeakSource(src: string): boolean {
    return src === 'charcomp:rt' || src === 'local:zibiao' || src.startsWith('zi:') || src.startsWith('near:');
}

/** 人定、刻本實證：本項目自己的結論，硃色標籤 */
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
    { key: 'var', title: '異體', desc: '與本字互爲異體。紅框：兩家以上字典認（同一路出身只算一家），或有刻本實證', rels: ['variant', 'z', 'variant_partial'] },
    { key: 'simp', title: '繁簡', desc: '簡繁對應，只作關係證據，不當異體', rels: ['simp'] },
    { key: 'borrow', title: '通假', desc: '不同的詞，永不當異體', rels: ['borrow'] },
    { key: 'dist', title: '人定不是同一個字', desc: '本項目審定的負邊，查異體族時剔除', rels: ['distinct'] },
    { key: 'rel', title: '部件對應', desc: '部件檢索的類推關係，沒有細分異體或簡化', rels: ['related'] },
    { key: 'near', title: '形近易混', desc: 'Unihan 易混形與本項目形近對錶', rels: ['spoof', 'near'] },
];

export interface Partner {
    ch: string;
    sources: string[];
    /** 本組裏出現過的方向 */
    roles: Set<string>;
    /** 異體字典家數 */
    families: number;
    /** 確證：兩家以上，或有刻本實證 */
    confirmed: boolean;
}

export interface Options {
    /** 顯示字統網連線 */
    showLink: boolean;
}

export const DEFAULT_OPTIONS: Options = { showLink: false };

/** 某一組的相關字，按家數、來源數、碼位排序 */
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

/** 對方在本組裏的角色（給人看的一兩個字） */
export function roleText(p: Partner, key: GroupKey): string {
    const lt = p.roles.has('<');
    const gt = p.roles.has('>');
    if (key === 'var') {
        if (lt && gt) return '兩說';
        if (lt) return '正字';
        if (gt) return '異體';
    }
    if (key === 'simp') {
        if (lt && gt) return '兩說';
        if (lt) return '繁';
        if (gt) return '簡';
    }
    return '';
}

/** 本字有沒有確證異體（右欄紅點） */
export function hasConfirmedVariant(rec: ZiRecord): boolean {
    return partners(rec, GROUPS[0]).some((p) => p.confirmed);
}

/** 本字有沒有任何關係（右欄灰點） */
export function hasRelations(rec: ZiRecord): boolean {
    return Object.values(rec.r ?? {}).some((rels) => rels.some(([, , srcs]) => srcs.some((s) => s !== 'zi:link')));
}
