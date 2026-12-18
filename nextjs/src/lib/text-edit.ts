/**
 * 阅读页「编辑正文」（2026-12-04 Sheldon）：读者在正文里直接增删改字、改标点，保存时与原文比对，
 * 把差异拆成现有的改字意见（kind=char／span），一次交给 /api/charfix（kind=edit 批量）。
 *
 * 规格见 docs/读者反馈.md「编辑正文」一节。要点：
 *   - 编辑稿＝本章原字（char.json 的 c，不做繁简、不用通行字）＋标点层（punct.json）的点号与成对标号；
 *     分段符（kind=break）与标题符（kind=heading）是段的边界，不进文字；双行夹注用〔〕括起来。
 *   - 比对分两条线：只比字（不看标点）得出文本线的改动，定位到格位 a 与字格永久编号 u；
 *     字对齐以后，再比两个对上的字之间的标点，得出标点线的改动（sub=punct，带 punct_version）。
 *     夹注括号〔〕的改动记 sub=note，段内新起一行记 sub=para。
 *   - 一处改一个字＝kind=char；多字、删字、补字、调次序＝kind=span（wrong／extra／missing／order）。
 *     补字没有原格可指，记在前一个原字上：old_text＝前字，new_text＝前字＋补的字（段首补字记在后一个字上）。
 * 纯函数，不引 book-index-ui（单测、列表页都能用）。
 */

/** 本章阅读顺序里的一格（阅读器 api.cells） */
export interface EditCell {
    anchor: string;
    char: string;
}

/** 标点层的一条（book-index-ui adaptPunctJson 的产物；只用到这几个字段） */
export interface EditPunct {
    anchor: string;
    mark: string;
    kind?: 'point' | 'break' | 'heading';
    pos?: 'after' | 'before';
}

/** 编辑稿的一段 */
export interface EditPara {
    /** 段里的格，阅读顺序 */
    cells: EditCell[];
    /** 第 i 格之前的标点（gaps[0] 在首字前，gaps[n] 在末字后）；长度 cells.length + 1 */
    gaps: string[];
    /** 标题段的级别（1～6）；正文段不给 */
    heading?: number;
}

export const NOTE_OPEN = '〔';
export const NOTE_CLOSE = '〕';
/** 记录里表示「这里另起一段」的记号（编辑稿里是换行） */
export const PARA_MARK = '¶';
/** 一处改动 old_text／new_text 的上限，与接口 edit 批量同 */
export const EDIT_TEXT_MAX = 200;
/** 一次提交最多几处，与接口同 */
export const EDIT_ITEMS_MAX = 200;
/** 没有分段符的章，段长到这么多格就在换页处断开，免得一段几万字 */
const PARA_SOFT_MAX = 800;

/** 文本线两处改动之间只隔这么多个没动的字，就并成一处 */
const TEXT_MERGE_GAP = 2;

/** 标点线两处改动之间只隔这么多个没动的字，就并成一处 */
const PUNCT_MERGE_GAP = 4;
/** 一对括号／书名号（一处删去或加上《…》「…」），中间可以隔得远些，但不跨句 */
const PAIR_MERGE_GAP = 40;
const OPENERS = '《〈「『（【“‘';
const CLOSERS = '》〉」』）】”’';
/** 句末标点：并标点线的改动时不跨过它（一句话里的才并） */
const SENTENCE_END = /[。！？；…\n]/;

const isNoteCell =(a: string) => /[ab](?:\.[1-9])?$/.test(a);   // 夹注格（5a、5ba.1 叠格也算）
const pageOf = (a: string) => Number(a.split(':')[0]);

/** 本章的格＋标点层 → 编辑稿的段 */
export function buildParas(cells: readonly EditCell[], puncts: readonly EditPunct[]): EditPara[] {
    const before = new Map<string, string>();
    const after = new Map<string, string>();
    const breakAfter = new Set<string>();
    const headingAt = new Map<string, number>();
    for (const p of puncts) {
        if (p.kind === 'break') { breakAfter.add(p.anchor); continue; }
        if (p.kind === 'heading') { headingAt.set(p.anchor, Math.min(6, Math.max(1, p.mark.length))); continue; }
        const m = p.pos === 'before' ? before : after;
        m.set(p.anchor, (m.get(p.anchor) ?? '') + p.mark);
    }
    const hasBreaks = breakAfter.size > 0;
    const paras: EditPara[] = [];
    let cur: EditCell[] = [];
    let curHeading: number | undefined;
    const flush = () => {
        if (!cur.length) return;
        const gaps: string[] = [];
        for (let i = 0; i <= cur.length; i++) {
            const prev = cur[i - 1];
            const next = cur[i];
            let g = prev ? after.get(prev.anchor) ?? '' : '';
            const pn = prev ? isNoteCell(prev.anchor) : false;
            const nn = next ? isNoteCell(next.anchor) : false;
            if (pn && !nn) g += NOTE_CLOSE;
            if (nn && !pn) g += NOTE_OPEN;
            if (next) g += before.get(next.anchor) ?? '';
            gaps.push(g);
        }
        paras.push({ cells: cur, gaps, ...(curHeading ? { heading: curHeading } : {}) });
        cur = [];
        curHeading = undefined;
    };
    for (const c of cells) {
        const h = headingAt.get(c.anchor);
        const prev = cur[cur.length - 1];
        if (h !== undefined || (!hasBreaks && prev && cur.length >= PARA_SOFT_MAX && pageOf(prev.anchor) !== pageOf(c.anchor))) flush();
        if (h !== undefined) curHeading = h;
        cur.push(c);
        if (breakAfter.has(c.anchor)) flush();
        // 标题段到下一个分段符为止；没有分段符的标题就只到标题本身所在的段落末（同上）
    }
    flush();
    return paras;
}

/** 一段的编辑稿文字 */
export function paraText(p: EditPara): string {
    let s = p.gaps[0];
    for (let i = 0; i < p.cells.length; i++) s += p.cells[i].char + p.gaps[i + 1];
    return s;
}

// ---------------- 编辑稿 → 字与标点 ----------------

const RE_GAP_UNIT = /^\p{P}+$/u;
const RE_SPACE = /[ \t\r 　]/;
const RE_VS = /[\u{FE00}-\u{FE0F}\u{E0100}-\u{E01EF}\u{200D}]/u;
const RE_COMPOSED = /^\{\{[^{}\s]{1,30}\}\}/u;

interface Parsed {
    chars: string[];
    gaps: string[];
}

/**
 * 编辑稿一段 → 字序列与字间标点（gaps 长度 chars.length + 1）。
 * 原段里由多个码点组成的字（{{组字式}}、带异体选择符的字）按原样整体认；原文里本身是标点类的字（如个别格的「、」）也当字。
 * 空格不算；换行记进字间标点（另起一段）。
 */
export function parseEdited(text: string, orig: readonly EditCell[]): Parsed {
    const multi = [...new Set(orig.map((c) => c.char).filter((c) => Array.from(c).length > 1))].sort((a, b) => b.length - a.length);
    const punctChars = new Set(orig.map((c) => c.char).filter((c) => RE_GAP_UNIT.test(c)));
    const chars: string[] = [];
    const gaps: string[] = [''];
    const cps = Array.from(text.replace(/\r\n?/g, '\n'));
    let i = 0;
    const rest = () => cps.slice(i, i + 40).join('');
    while (i < cps.length) {
        const ch = cps[i];
        if (RE_SPACE.test(ch)) { i++; continue; }
        if (ch === '\n') {
            if (!gaps[gaps.length - 1].endsWith('\n')) gaps[gaps.length - 1] += '\n';
            i++;
            continue;
        }
        const r = rest();
        const known = multi.find((m) => r.startsWith(m));
        if (known) { chars.push(known); gaps.push(''); i += Array.from(known).length; continue; }
        const comp = RE_COMPOSED.exec(r);
        if (comp) { chars.push(comp[0]); gaps.push(''); i += Array.from(comp[0]).length; continue; }
        let unit = ch;
        i++;
        while (i < cps.length && RE_VS.test(cps[i])) unit += cps[i++];
        if ((RE_GAP_UNIT.test(unit) || unit === NOTE_OPEN || unit === NOTE_CLOSE) && !punctChars.has(unit)) {
            gaps[gaps.length - 1] += unit;
        } else {
            chars.push(unit);
            gaps.push('');
        }
    }
    // 段首段尾的换行不算另起一段
    gaps[0] = gaps[0].replace(/\n/g, '');
    gaps[gaps.length - 1] = gaps[gaps.length - 1].replace(/\n/g, '');
    return { chars, gaps };
}

// ---------------- 字序列比对（Myers）----------------

/** 两列字的最长公共子序列对位：返回对上的 [i, j]，按序。差得太多（编辑距离超过 maxD）就整段当换掉，不对位 */
export function alignChars(a: readonly string[], b: readonly string[], maxD = 1000): Array<[number, number]> {
    let pre = 0;
    while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
    let suf = 0;
    while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
    const head: Array<[number, number]> = [];
    for (let k = 0; k < pre; k++) head.push([k, k]);
    const tail: Array<[number, number]> = [];
    for (let k = suf; k > 0; k--) tail.push([a.length - k, b.length - k]);
    const A = a.slice(pre, a.length - suf);
    const B = b.slice(pre, b.length - suf);
    const mid = myers(A, B, maxD).map(([i, j]) => [i + pre, j + pre] as [number, number]);
    return [...head, ...mid, ...tail];
}

function myers(a: readonly string[], b: readonly string[], maxD: number): Array<[number, number]> {
    const n = a.length, m = b.length;
    if (!n || !m) return [];
    const max = Math.min(n + m, maxD);
    const off = max + 1;
    let v = new Int32Array(2 * max + 3);
    const trace: Int32Array[] = [];
    let found = -1;
    for (let d = 0; d <= max; d++) {
        trace.push(v.slice());
        const nv = v.slice();
        for (let k = -d; k <= d; k += 2) {
            let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
            let y = x - k;
            while (x < n && y < m && a[x] === b[y]) { x++; y++; }
            nv[off + k] = x;
            if (x >= n && y >= m) { found = d; break; }
        }
        v = nv;
        if (found >= 0) { trace.push(v.slice()); break; }
    }
    if (found < 0) return [];
    // 回溯
    const pairs: Array<[number, number]> = [];
    let x = n, y = m;
    for (let d = found; d > 0; d--) {
        const pv = trace[d];
        const k = x - y;
        const down = k === -d || (k !== d && pv[off + k - 1] < pv[off + k + 1]);
        const pk = down ? k + 1 : k - 1;
        const px = pv[off + pk];
        const py = px - pk;
        const sx = down ? px : px + 1;
        const sy = sx - k;
        while (x > sx && y > sy) { x--; y--; pairs.push([x, y]); }
        x = px; y = py;
    }
    while (x > 0 && y > 0) { x--; y--; pairs.push([x, y]); }
    return pairs.reverse();
}

// ---------------- 差异 → 意见 ----------------

export type EditSub = 'wrong' | 'missing' | 'extra' | 'order' | 'punct' | 'para' | 'note';

/** 一处改动（提交前的草稿；接口 kind=edit 的 items[]） */
export type EditItem =
    | { kind: 'char'; para: number; cell_id: string; u?: number; old_char: string; new_char: string }
    | { kind: 'span'; para: number; sub: EditSub; start: string; end: string; u_start?: number; u_end?: number; old_text: string; new_text: string };

/** 这一处走哪条线：标点（标点、分段）走标点线，其余走文本线 */
export const lineOf = (it: EditItem): 'text' | 'punct' => (it.kind === 'span' && (it.sub === 'punct' || it.sub === 'para') ? 'punct' : 'text');

const stripMarks = (g: string) => g.replace(/[\n〔〕]/g, '');
const noteMarks = (g: string) => g.replace(/[^〔〕]/g, '');
const breaks = (g: string) => (g.match(/\n/g) ?? []).length;
const show = (s: string) => s.replace(/\n/g, PARA_MARK);

/** 一段原文与编辑稿的差异 → 意见。uOf：格位 → u */
export function diffPara(p: EditPara, edited: string, paraIdx: number, uOf: (a: string) => number | undefined): EditItem[] {
    const orig = p.cells;
    const ed = parseEdited(edited, orig);
    const n = orig.length, m = ed.chars.length;
    if (!n) return [];
    const pairs = alignChars(orig.map((c) => c.char), ed.chars);
    // 哨兵：段首 (-1,-1)、段尾 (n,m)
    const P: Array<[number, number]> = [[-1, -1], ...pairs, [n, m]];
    const items: EditItem[] = [];
    const uPair = (s: string, e: string) => {
        const us = uOf(s), ue = uOf(e);
        return us !== undefined && ue !== undefined ? { u_start: us, u_end: ue } : {};
    };
    /** 原文从格 lo 到 hi（含）的字与字间标点；lo＝-1 带上段首标点，hi＝n 带上段尾标点 */
    const origSpan = (lo: number, hi: number) => {
        const from = Math.max(0, lo), to = Math.min(n - 1, hi);
        let s = lo < 0 ? p.gaps[0] : '';
        for (let i = from; i <= to; i++) s += orig[i].char + (i < to || hi >= n ? p.gaps[i + 1] : '');
        return s;
    };
    const edSpan = (lo: number, hi: number) => {
        const from = Math.max(0, lo), to = Math.min(m - 1, hi);
        let s = lo < 0 ? ed.gaps[0] : '';
        for (let j = from; j <= to; j++) s += ed.chars[j] + (j < to || hi >= m ? ed.gaps[j + 1] : '');
        return s;
    };

    // 区间（两个相邻的对上的字之间）：先收文本线，再收标点线
    type Iv = { k0: number; k1: number };
    const textIv: Iv[] = [];
    const punctIv: Array<Iv & { punct: boolean; note: boolean; para: boolean; marks: string }> = [];
    for (let k = 0; k + 1 < P.length; k++) {
        const [i0, j0] = P[k];
        const [i1, j1] = P[k + 1];
        const removed = i1 - i0 - 1, inserted = j1 - j0 - 1;
        if (removed || inserted) textIv.push({ k0: k, k1: k + 1 });
        // 两字之间（含删去、补上的字之间）的标点
        let go = '', ge = '';
        for (let i = i0 + 1; i <= i1; i++) go += p.gaps[i] ?? '';
        for (let j = j0 + 1; j <= j1; j++) ge += ed.gaps[j] ?? '';
        const punct = stripMarks(go) !== stripMarks(ge);
        const note = noteMarks(go) !== noteMarks(ge);
        const para = breaks(ge) > breaks(go);
        if (punct || note || para) punctIv.push({ k0: k, k1: k + 1, punct, note, para, marks: go + ge });
    }
    // 标点线：同一句里挨得近的几处并成一处——删一对《》、改「」会被逐个标点拆成两处，读者的意思是一处。
    // 并的条件：中间没有句末标点（。！？；换行），且隔的字不多；一开一合的括号可隔到 PAIR_MERGE_GAP 个字
    const gapBetween = (a: number, b: number) => {
        // 第 a 对与第 b 对之间（含两端的字）原文与编辑稿的字间标点
        let o = '', e = '';
        for (let i = P[a][0] + 1; i <= P[b][0]; i++) o += p.gaps[i] ?? '';
        for (let j = P[a][1] + 1; j <= P[b][1]; j++) e += ed.gaps[j] ?? '';
        return o + e;
    };
    const pmerged: typeof punctIv = [];
    for (const iv of punctIv) {
        const last = pmerged[pmerged.length - 1];
        if (last) {
            const between = iv.k0 - last.k1 + 1;
            const pair = [...last.marks].some((c) => OPENERS.includes(c)) && [...iv.marks].some((c) => CLOSERS.includes(c));
            const closeEnough = between <= PUNCT_MERGE_GAP || (pair && between <= PAIR_MERGE_GAP);
            // 句末标点本身被改动的（。改？、加删句号）各算各的，不并
            const endChanged = SENTENCE_END.test(last.marks) || SENTENCE_END.test(iv.marks);
            if (closeEnough && !endChanged && !SENTENCE_END.test(gapBetween(last.k1, iv.k0))) {
                last.k1 = iv.k1;
                last.punct ||= iv.punct; last.note ||= iv.note; last.para ||= iv.para;
                last.marks += iv.marks;
                continue;
            }
        }
        pmerged.push({ ...iv });
    }

    // 文本线。挨得很近（中间只隔一两个对上的字）的几处并成一处：「不亦」改「亦不」逐字比是删一个补一个，读者的意思是一处
    const merged: Iv[] = [];
    for (const iv of textIv) {
        const last = merged[merged.length - 1];
        if (last && iv.k0 - last.k1 + 1 <= TEXT_MERGE_GAP) last.k1 = iv.k1;
        else merged.push({ ...iv });
    }
    for (const { k0, k1 } of merged) {
        const [i0, j0] = P[k0];
        const [i1, j1] = P[k1];
        const rem = orig.slice(i0 + 1, i1);
        const ins = ed.chars.slice(j0 + 1, j1);
        if (rem.length === 1 && ins.length === 1) {
            const c = rem[0];
            items.push({ kind: 'char', para: paraIdx, cell_id: c.anchor, ...(uOf(c.anchor) !== undefined ? { u: uOf(c.anchor) } : {}), old_char: c.char, new_char: ins[0] });
            continue;
        }
        if (rem.length) {
            const oldT = rem.map((c) => c.char).join('');
            const newT = ins.join('');
            const remC = rem.map((c) => c.char);
            const sub: EditSub = !ins.length || (ins.length < remC.length && isSubseq(ins, remC)) ? 'extra'
                : remC.length < ins.length && isSubseq(remC, ins) ? 'missing'
                    : remC.length === ins.length && [...remC].sort().join('') === [...ins].sort().join('') ? 'order'
                        : 'wrong';
            const s = rem[0].anchor, e = rem[rem.length - 1].anchor;
            items.push({ kind: 'span', para: paraIdx, sub, start: s, end: e, ...uPair(s, e), old_text: oldT, new_text: newT });
            continue;
        }
        // 补字：记在前一个原字上（start＝end＝前字，old_text＝前字，new_text＝前字＋补的字），与 manager 意见规则「missing：在 end 之后补」同口径；
        // 段首补字没有前字，记在后一个原字上（new_text＝补的字＋后字）
        const left = i0 >= 0 ? orig[i0] : undefined;
        const at = left ?? orig[i1];
        items.push({
            kind: 'span', para: paraIdx, sub: 'missing', start: at.anchor, end: at.anchor, ...uPair(at.anchor, at.anchor),
            old_text: at.char, new_text: left ? left.char + ins.join('') : ins.join('') + at.char,
        });
    }

    // 标点线（及夹注括号、另起一段）：前后各带一个原字，读得出是哪儿
    for (const iv of pmerged) {
        const [i0, j0] = P[iv.k0];
        const [i1, j1] = P[iv.k1];
        const s = orig[Math.max(0, i0)].anchor;
        const e = orig[Math.min(n - 1, i1)].anchor;
        const oldT = show(origSpan(i0, i1));
        const newT = show(edSpan(j0, j1));
        const base = { kind: 'span' as const, para: paraIdx, start: s, end: e, ...uPair(s, e), old_text: oldT, new_text: newT };
        if (iv.punct) items.push({ ...base, sub: 'punct' });
        if (iv.note) items.push({ ...base, sub: 'note' });
        if (iv.para) items.push({ ...base, sub: 'para' });
    }
    return mergeSameKey(items);
}

function isSubseq(a: readonly string[], b: readonly string[]): boolean {
    let i = 0;
    for (const x of b) if (i < a.length && a[i] === x) i++;
    return i === a.length;
}

/** 同一处（同类、同起止、同类别）只留一条：接口按这几样落键，同来源同键会互相覆盖。段只有一两个字时才会撞上 */
function mergeSameKey(items: EditItem[]): EditItem[] {
    const out: EditItem[] = [];
    const at = new Map<string, number>();
    for (const it of items) {
        const key = it.kind === 'char' ? `c|${it.cell_id}` : `s|${it.start}|${it.end}|${it.sub}`;
        const prev = at.get(key);
        if (prev === undefined) { at.set(key, out.length); out.push(it); continue; }
        const p = out[prev];
        if (p.kind === 'span' && it.kind === 'span' && p.sub === 'missing' && it.sub === 'missing' && p.start === p.end) {
            // 同一个字前后都补了：「X字」＋「字Y」＝「X字Y」
            const c = p.old_text;
            const a = p.new_text.endsWith(c) ? p.new_text : it.new_text;
            const b = a === p.new_text ? it.new_text : p.new_text;
            out[prev] = { ...p, new_text: a + b.slice(c.length) };
        } else if (p.kind === 'span' && it.kind === 'span') {
            out[prev] = { ...p, new_text: p.new_text === it.new_text ? p.new_text : `${p.new_text}／${it.new_text}` };
        }
    }
    return out;
}

/** 整章：各段原文与编辑稿比对。edited[i] 缺（没动过）就跳过 */
export function diffChapter(paras: readonly EditPara[], edited: ReadonlyMap<number, string>, uOf: (a: string) => number | undefined): EditItem[] {
    const out: EditItem[] = [];
    for (const [i, text] of [...edited.entries()].sort((x, y) => x[0] - y[0])) {
        const p = paras[i];
        if (!p || text === paraText(p)) continue;
        out.push(...diffPara(p, text, i, uOf));
    }
    return out;
}

/** 提交前的检查：哪几处太长（接口会拒） */
export function tooLong(it: EditItem): boolean {
    return it.kind === 'span' && (Array.from(it.old_text).length > EDIT_TEXT_MAX || Array.from(it.new_text).length > EDIT_TEXT_MAX);
}
