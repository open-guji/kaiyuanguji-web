/**
 * 叠格（guji-format 02 §二，char v0.8）：同一个格号里上下叠着几个字，格位 key 带后缀 .1/.2…，
 * 自上而下数，如字头行圈十五：27:7:5.1＝十、27:7:5.2＝五。
 *
 * 审页上每个叠格是各自的待审条目（各有 item、u、框），一个条目一票一个字；
 * 为了让审的人一眼看懂「这是一个格里叠的两个字」，同一格号下的叠格并成一张卡，
 * 一个输入框一次写完（十五），页面自动拆成 .1／.2 两票，每票仍是单字、各走各的条目。
 */

/** 合审时格键前面带「册|」（见 proofing.ts rawA）；这里只管后缀，前缀原样保留 */
const STACK_RE = /^((?:[^|]*\|)?\d+:\d+:-?[1-9]\d*(?:[ab]{1,2})?)\.([1-9])$/;

export interface StackKey {
    /** 去掉叠格后缀的格键（含合审前缀）：同一格号的叠格共用它 */
    base: string;
    /** 叠格序号，从 1 起，自上而下 */
    n: number;
}

/** 叠格的格键 → {base, n}；不是叠格（没有 .n 后缀）返回 null */
export function parseStackKey(a: string): StackKey | null {
    const m = STACK_RE.exec(a);
    return m ? { base: m[1], n: Number(m[2]) } : null;
}

/**
 * 在一张格列表里找叠格组：同一 base 下序号恰为 1..k（k≥2）且都在列表里才成组；
 * 序号缺、重或不连续的当成散格（返回里不出现，页面照旧一格一卡，不猜）。
 * 每组按序号升序（自上而下）。
 */
export function stackGroups<T extends { a: string }>(cells: readonly T[]): T[][] {
    const by = new Map<string, { n: number; cell: T }[]>();
    for (const cell of cells) {
        const k = parseStackKey(cell.a);
        if (!k) continue;
        const arr = by.get(k.base) ?? [];
        arr.push({ n: k.n, cell });
        by.set(k.base, arr);
    }
    const out: T[][] = [];
    for (const arr of by.values()) {
        arr.sort((p, q) => p.n - q.n);
        if (arr.length >= 2 && arr.every((x, i) => x.n === i + 1)) out.push(arr.map(x => x.cell));
    }
    return out;
}

/** 与服务端 isSingleChar（edge-functions/api/cellreview.js）同一口径：恰好一个码点，不含控制符、格式符、空白 */
export function isSingleChar(v: string): boolean {
    return [...v].length === 1 && !/[\p{Cc}\p{Cf}\p{Z}]/u.test(v);
}

export type StackInput = { chars: string[]; error?: undefined } | { chars?: undefined; error: string };

/**
 * 一次写 n 个字（自上而下）→ 拆成 n 个单字。空白（含全角空格）和顿号逗号不算字，先去掉；
 * 去完不是恰好 n 个字就给出一句话说明（输入框下面直接显示）。
 */
export function parseStackInput(text: string, n: number): StackInput {
    const chars = [...text.replace(/[\s\u3000、，,]/g, '')];
    if (!chars.length) return { error: `请自上而下写这一格里的 ${n} 个字` };
    if (chars.length !== n) return { error: `这一格叠了 ${n} 个字，现在写了 ${chars.length} 个` };
    const bad = chars.find(c => !isSingleChar(c));
    if (bad) return { error: `「${bad}」不是一个字` };
    return { chars };
}

/** 叠格序号 → 「上」「中」「下」「第 n 个」，卡片上给每个字配位置名 */
export function stackPosName(n: number, total: number): string {
    if (total === 2) return n === 1 ? '上' : '下';
    if (total === 3) return ['上', '中', '下'][n - 1] ?? `第 ${n}`;
    return `第 ${n}`;
}
