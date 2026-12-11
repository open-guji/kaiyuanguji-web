/**
 * 字典页「地区字形」：同一码位按大陆、香港、台湾、日本、韩国的规范写法并排显示。
 * 字体是思源宋体可变字体（app/zi/region-fonts.css，字族 KygRegion），一个字体里含各地写法，靠元素的 lang 走 OpenType locl 选。
 * 思源只收约三万个汉字（基本区、扩 A 与少量扩 B–F）；不收的字不硬显示（会落到别的字体，看着像各地都一样），改标「缺字」。
 */
import { REGION_FONT_RANGES_PACKED } from './region-coverage.generated';

export const REGION_FONT_FAMILY = '"KygRegion"';

/** 地区列：IRG 源前缀、显示名、lang（思源按它选字形） */
export const GLYPH_REGIONS: { irg: string; name: string; lang: string }[] = [
    { irg: 'G', name: '大陆', lang: 'zh-CN' },
    { irg: 'H', name: '香港', lang: 'zh-HK' },
    { irg: 'T', name: '台湾', lang: 'zh-TW' },
    { irg: 'J', name: '日本', lang: 'ja' },
    { irg: 'K', name: '韩国', lang: 'ko' },
];

/** 打包格式同 scripts/lib/zi-region-fonts.mjs 的 packRanges：各段「与上段末尾的间隔.段长-1」，36 进制 */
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

/** 思源宋体收不收这个字（按 region-fonts.css 的 unicode-range） */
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
