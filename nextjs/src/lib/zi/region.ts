/**
 * 字典頁「地區字形」：同一碼位按大陸、香港、臺灣、日本、韓國的規範寫法並排顯示。
 * 字體是思源宋體可變字體（app/zi/region-fonts.css，字族 KygRegion），一個字體裏含各地寫法，靠元素的 lang 走 OpenType locl 選。
 * 思源只收約三萬個漢字（基本區、擴 A 與少量擴 B–F）；不收的字不硬顯示（會落到別的字體，看着像各地都一樣），改標「缺字」。
 */
import { REGION_FONT_RANGES_PACKED } from './region-coverage.generated';

export const REGION_FONT_FAMILY = '"KygRegion"';

/** 地區列：IRG 源前綴、顯示名、lang（思源按它選字形） */
export const GLYPH_REGIONS: { irg: string; name: string; lang: string }[] = [
    { irg: 'G', name: '大陸', lang: 'zh-CN' },
    { irg: 'H', name: '香港', lang: 'zh-HK' },
    { irg: 'T', name: '臺灣', lang: 'zh-TW' },
    { irg: 'J', name: '日本', lang: 'ja' },
    { irg: 'K', name: '韓國', lang: 'ko' },
];

/** 打包格式同 scripts/lib/zi-region-fonts.mjs 的 packRanges：各段「與上段末尾的間隔.段長-1」，36 進制 */
export function unpackRanges(packed: string): [number, number][] {
    let prev = -1;
    return packed.split(',').map((s) => {
        const [gap, len] = s.split('.').map((x) => parseInt(x, 36));
        const a = prev + 1 + gap;
        prev = a + len;
        return [a, prev];
    });
}

let ranges: [number, number][] | null = null;

/** 思源宋體收不收這個字（按 region-fonts.css 的 unicode-range） */
export function regionFontCovers(ch: string): boolean {
    const cp = ch.codePointAt(0);
    if (cp === undefined) return false;
    ranges ??= unpackRanges(REGION_FONT_RANGES_PACKED);
    let lo = 0;
    let hi = ranges.length - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const [a, b] = ranges[mid];
        if (cp < a) hi = mid - 1;
        else if (cp > b) lo = mid + 1;
        else return true;
    }
    return false;
}
