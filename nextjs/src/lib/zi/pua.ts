/**
 * 私用区码：本标准的码（第 16 平面，hanzi 登记册 `config/uchar/uchar.tsv`）与外来私用码（基本平面私用区、第 15 平面）。
 * 规范见 open-guji/guji-format `spec/10-guji-uchar.md`。2026-12-12 定：网站显示草稿码（带角标）、刻例图公开、
 * 外来私用码不当字头，只当别名指回它的 IDS 与正字。
 */

/** 正式区、草稿区 */
export const UCHAR_ZONES = {
    formal: [0x100000, 0x10bfff],
    draft: [0x10c000, 0x10fffd],
} as const;

export type UcharZone = keyof typeof UCHAR_ZONES;

/** 落在本标准两个区里的码位 */
export function ucharZone(cp: number): UcharZone | null {
    for (const [z, [lo, hi]] of Object.entries(UCHAR_ZONES) as [UcharZone, readonly [number, number]][]) {
        if (cp >= lo && cp <= hi) return z;
    }
    return null;
}

/** 任何私用区码位 */
export function isPrivateUse(cp: number): boolean {
    return (cp >= 0xe000 && cp <= 0xf8ff) || (cp >= 0xf0000 && cp <= 0xffffd) || (cp >= 0x100000 && cp <= 0x10fffd);
}

/** 外来私用码：私用区里、又不在本标准两个区里 */
export function isForeignPua(cp: number): boolean {
    return isPrivateUse(cp) && ucharZone(cp) === null;
}

export const ZONE_NAME: Record<string, string> = { formal: '正式区', draft: '草稿区' };

/** 登记册状态 → 显示名、说明 */
export const UCHAR_STATUS: Record<string, { name: string; desc: string; live: boolean }> = {
    draft: { name: '草稿', desc: '还不确定：没查完重，或字形没认准，先用着', live: true },
    assigned: { name: '已分配', desc: '查重通过、审定是 Unicode 未收的字', live: true },
    promoted: { name: '已转正', desc: '审定后已另发正式码，文本里统一改用新码', live: false },
    superseded: { name: '已取代', desc: 'Unicode 后来收了它，或发现它本来就有码位', live: false },
    merged: { name: '已合并', desc: '和登记册里另一个码是同一个字', live: false },
    withdrawn: { name: '已撤销', desc: '审定有误：不是字，或不该发码', live: false },
};

/** 字体里还没有字形时的占位：码位末四位 */
export function placeholderText(cp: number): string {
    return cp.toString(16).toUpperCase().slice(-4);
}

/** 外来码的来源名（别名表里的 src） */
export function foreignSourceName(src: string): string {
    return src === 'local:zibiao' ? '项目组字表' : src;
}

const IDC = /^[⿰-⿿㇯]/;

/** 查字框的输入像不像 IDS（以表意文字描述字符开头） */
export function looksLikeIds(v: string): boolean {
    return IDC.test(v.trim());
}
