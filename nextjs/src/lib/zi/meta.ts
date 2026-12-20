/** 漢字字典：分區、部首、地區等固定表，以及查字輸入的解析。 */

export interface BlockInfo {
    key: string;
    name: string;
    /** 碼位範圍（含兩端）；兼容區有兩段 */
    ranges: [number, number][];
}

/** 區代號同 hanzi 部件包 chars.block（Unicode 18） */
export const BLOCKS: BlockInfo[] = [
    { key: 'URO', name: '基本區', ranges: [[0x4e00, 0x9fff]] },
    { key: 'A', name: '擴展 A', ranges: [[0x3400, 0x4dbf]] },
    { key: 'B', name: '擴展 B', ranges: [[0x20000, 0x2a6df]] },
    { key: 'C', name: '擴展 C', ranges: [[0x2a700, 0x2b73f]] },
    { key: 'D', name: '擴展 D', ranges: [[0x2b740, 0x2b81f]] },
    { key: 'E', name: '擴展 E', ranges: [[0x2b820, 0x2ceaf]] },
    { key: 'F', name: '擴展 F', ranges: [[0x2ceb0, 0x2ebef]] },
    { key: 'I', name: '擴展 I', ranges: [[0x2ebf0, 0x2ee5f]] },
    { key: 'G', name: '擴展 G', ranges: [[0x30000, 0x3134f]] },
    { key: 'H', name: '擴展 H', ranges: [[0x31350, 0x323af]] },
    { key: 'J', name: '擴展 J', ranges: [[0x323b0, 0x3347f]] },
    { key: 'compat', name: '兼容區', ranges: [[0xf900, 0xfaff], [0x2f800, 0x2fa1f]] },
];

export function blockOf(cp: number): BlockInfo | undefined {
    return BLOCKS.find((b) => b.ranges.some(([lo, hi]) => cp >= lo && cp <= hi));
}

export function blockName(key: string | undefined): string {
    return BLOCKS.find((b) => b.key === key)?.name ?? key ?? '';
}

/** 康熙 214 部（統一碼通用字形），下標＋1 是部首號 */
export const KANGXI_RADICALS =
    '一丨丶丿乙亅二亠人儿入八冂冖冫几凵刀力勹匕匚匸十卜卩厂厶又口囗土士夂夊夕大女子宀寸小尢尸屮山巛工己巾干幺广廴廾弋弓彐彡彳心戈戶手支攴文斗斤方无日曰月木欠止歹殳毋比毛氏气水火爪父爻爿片牙牛犬玄玉瓜瓦甘生用田疋疒癶白皮皿目矛矢石示禸禾穴立竹米糸缶网羊羽老而耒耳聿肉臣自至臼舌舛舟艮色艸虍虫血行衣襾見角言谷豆豕豸貝赤走足身車辛辰辵邑酉釆里金長門阜隶隹雨靑非面革韋韭音頁風飛食首香馬骨高髟鬥鬯鬲鬼魚鳥鹵鹿麥麻黃黍黑黹黽鼎鼓鼠鼻齊齒龍龜龠';

/** kRSUnicode 一項（`76.0`、`120'.3`）→ 部首字、部外筆畫 */
export function parseRs(rs: string): { radical: string; num: number; extra: number; simplified: boolean } | null {
    const m = rs.match(/^(\d+)('*)\.(-?\d+)$/);
    if (!m) return null;
    const num = Number(m[1]);
    const radical = [...KANGXI_RADICALS][num - 1];
    if (!radical) return null;
    return { radical, num, extra: Number(m[3]), simplified: m[2].length > 0 };
}

/** IRG 地區：代號、名稱、lang（用地區字體近似字形） */
export const REGIONS: [string, string, string][] = [
    ['G', '中國大陸', 'zh-CN'],
    ['H', '香港', 'zh-HK'],
    ['M', '澳門', 'zh-MO'],
    ['T', '臺灣', 'zh-TW'],
    ['J', '日本', 'ja'],
    ['K', '韓國', 'ko'],
    ['KP', '朝鮮', 'ko-KP'],
    ['V', '越南', 'vi'],
    ['S', 'SAT 大正藏', 'ja'],
    ['UK', '英國', 'en-GB'],
    ['U', 'Unicode 技術委員會', 'en'],
];

/** IDS 地區標記：`.` 是通用 */
export function idsRegionLabel(r: string): string {
    return r.split(',').map((x) => (x === '.' ? '通用' : x)).join(' · ');
}

export type ZiQuery =
    | { kind: 'char'; ch: string }
    | { kind: 'code'; code: string }
    | { kind: 'empty' };

const isHan = (cp: number) => blockOf(cp) !== undefined || (cp >= 0x2e80 && cp <= 0x2fdf);

/**
 * 查字框的輸入：一個字（取第一個漢字）、U+6B77／6B77、或輸入碼（字母，按五筆、倉頡找）。
 */
export function parseQuery(raw: string): ZiQuery {
    const v = raw.trim();
    if (!v) return { kind: 'empty' };
    const u = v.match(/^(?:U\+|u\+)?([0-9a-fA-F]{4,6})$/);
    if (u && (/^u\+/i.test(v) || /^[0-9a-fA-F]+$/.test(v) && /\d/.test(v))) {
        const cp = parseInt(u[1], 16);
        if (cp <= 0x10ffff) return { kind: 'char', ch: String.fromCodePoint(cp) };
    }
    if (/^[a-zA-Z]{1,5}$/.test(v)) return { kind: 'code', code: v.toLowerCase() };
    const han = [...v].find((c) => isHan(c.codePointAt(0)!));
    const ch = han ?? [...v][0];
    return { kind: 'char', ch };
}

export function hex(ch: string): string {
    return ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0');
}

/** 倉頡字母 → 字根（朋友字典 dict-maps.js 的 cangjie 表；X 是「難」），字頁的倉頡碼下面顯示字根 */
export const CANGJIE_ROOTS: Record<string, string> = {
    a: '日', b: '月', c: '金', d: '木', e: '水', f: '火', g: '土', h: '竹', i: '戈', j: '十', k: '大', l: '中', m: '一',
    n: '弓', o: '人', p: '心', q: '手', r: '口', s: '尸', t: '廿', u: '山', v: '女', w: '田', x: '難', y: '卜',
};

/** 來源編號（G0-4737、WS2021-00012、T13-2A7D）的來源前綴：連字號前面那段 */
export function srcPrefix(code: string): string {
    return code.split('-')[0];
}

/** 加入 Unicode 的說明：「unicode 1.1 加入，1993 年」；沒有版本號返回 '' */
export function ageText(age: string | undefined, years: Record<string, number> | undefined): string {
    if (!age) return '';
    const y = years?.[age];
    return `unicode ${age} 加入${y ? `，${y} 年` : ''}`;
}

/** IDS 顯示用：去掉 `#(…)`、`(…)`、`[…]` 這類字形註記和 `{}`（朋友字典的 cleanIds，字表私用字的 IDS 帶這些）；庫裏存的原文不動 */
export function cleanIds(s: string): string {
    return s.replace(/#\([^)]*\)|\([^)]*\)|\[[^\]]*\]/g, '').replace(/[{}]/g, '').replace(/\?[0-9]*/g, '').replace(/\s+/g, '').trim();
}
