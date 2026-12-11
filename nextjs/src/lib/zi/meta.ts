/** 汉字字典：分区、部首、地区等固定表，以及查字输入的解析。 */

export interface BlockInfo {
    key: string;
    name: string;
    /** 码位范围（含两端）；兼容区有两段 */
    ranges: [number, number][];
}

/** 区代号同 hanzi 部件包 chars.block（Unicode 18） */
export const BLOCKS: BlockInfo[] = [
    { key: 'URO', name: '基本区', ranges: [[0x4e00, 0x9fff]] },
    { key: 'A', name: '扩展 A', ranges: [[0x3400, 0x4dbf]] },
    { key: 'B', name: '扩展 B', ranges: [[0x20000, 0x2a6df]] },
    { key: 'C', name: '扩展 C', ranges: [[0x2a700, 0x2b73f]] },
    { key: 'D', name: '扩展 D', ranges: [[0x2b740, 0x2b81f]] },
    { key: 'E', name: '扩展 E', ranges: [[0x2b820, 0x2ceaf]] },
    { key: 'F', name: '扩展 F', ranges: [[0x2ceb0, 0x2ebef]] },
    { key: 'I', name: '扩展 I', ranges: [[0x2ebf0, 0x2ee5f]] },
    { key: 'G', name: '扩展 G', ranges: [[0x30000, 0x3134f]] },
    { key: 'H', name: '扩展 H', ranges: [[0x31350, 0x323af]] },
    { key: 'J', name: '扩展 J', ranges: [[0x323b0, 0x3347f]] },
    { key: 'compat', name: '兼容区', ranges: [[0xf900, 0xfaff], [0x2f800, 0x2fa1f]] },
];

export function blockOf(cp: number): BlockInfo | undefined {
    return BLOCKS.find((b) => b.ranges.some(([lo, hi]) => cp >= lo && cp <= hi));
}

export function blockName(key: string | undefined): string {
    return BLOCKS.find((b) => b.key === key)?.name ?? key ?? '';
}

/** 康熙 214 部（统一码通用字形），下标＋1 是部首号 */
export const KANGXI_RADICALS =
    '一丨丶丿乙亅二亠人儿入八冂冖冫几凵刀力勹匕匚匸十卜卩厂厶又口囗土士夂夊夕大女子宀寸小尢尸屮山巛工己巾干幺广廴廾弋弓彐彡彳心戈戶手支攴文斗斤方无日曰月木欠止歹殳毋比毛氏气水火爪父爻爿片牙牛犬玄玉瓜瓦甘生用田疋疒癶白皮皿目矛矢石示禸禾穴立竹米糸缶网羊羽老而耒耳聿肉臣自至臼舌舛舟艮色艸虍虫血行衣襾見角言谷豆豕豸貝赤走足身車辛辰辵邑酉釆里金長門阜隶隹雨靑非面革韋韭音頁風飛食首香馬骨高髟鬥鬯鬲鬼魚鳥鹵鹿麥麻黃黍黑黹黽鼎鼓鼠鼻齊齒龍龜龠';

/** kRSUnicode 一项（`76.0`、`120'.3`）→ 部首字、部外笔画 */
export function parseRs(rs: string): { radical: string; num: number; extra: number; simplified: boolean } | null {
    const m = rs.match(/^(\d+)('*)\.(-?\d+)$/);
    if (!m) return null;
    const num = Number(m[1]);
    const radical = [...KANGXI_RADICALS][num - 1];
    if (!radical) return null;
    return { radical, num, extra: Number(m[3]), simplified: m[2].length > 0 };
}

/** IRG 地区：代号、名称、lang（用地区字体近似字形） */
export const REGIONS: [string, string, string][] = [
    ['G', '中国大陆', 'zh-CN'],
    ['H', '香港', 'zh-HK'],
    ['M', '澳门', 'zh-MO'],
    ['T', '台湾', 'zh-TW'],
    ['J', '日本', 'ja'],
    ['K', '韩国', 'ko'],
    ['KP', '朝鲜', 'ko-KP'],
    ['V', '越南', 'vi'],
    ['S', 'SAT 大正藏', 'ja'],
    ['UK', '英国', 'en-GB'],
    ['U', 'Unicode 技术委员会', 'en'],
];

/** IDS 地区标记：`.` 是通用 */
export function idsRegionLabel(r: string): string {
    return r.split(',').map((x) => (x === '.' ? '通用' : x)).join(' · ');
}

export type ZiQuery =
    | { kind: 'char'; ch: string }
    | { kind: 'code'; code: string }
    | { kind: 'empty' };

const isHan = (cp: number) => blockOf(cp) !== undefined || (cp >= 0x2e80 && cp <= 0x2fdf);

/**
 * 查字框的输入：一个字（取第一个汉字）、U+6B77／6B77、或输入码（字母，按五笔、仓颉找）。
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
