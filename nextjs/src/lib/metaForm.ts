/**
 * 目录纠错：各字段的编辑表单规格、表单值→提交值的转换、提交值→可读文字。
 * 值的形状与 Worker service/metavalue.ts 同一份（book-index schema）；这里只做前端提示与初检，最终以 Worker 校验为准。
 */
export type InputKind = 'text' | 'textarea' | 'int' | 'select' | 'multi' | 'bool';
export interface Input {
    key: string;
    label: string;
    kind: InputKind;
    required?: boolean;
    hint?: string;
    max?: number;
    options?: readonly { value: string; label: string }[];
    /** 输入框的候选词（可自由输入） */
    suggest?: readonly string[];
}
export type Draft = Record<string, string | string[] | boolean>;

const opt = (...v: string[]) => v.map((x) => ({ value: x, label: x }));
export const LOSS_OPTIONS = [
    { value: 'lost', label: '已佚' }, { value: 'partially_extant', label: '部分存世' }, { value: 'extant', label: '存世' }, { value: 'undetermined', label: '存佚未详' },
] as const;
export const EDITION_TYPE_OPTIONS = opt('刻本', '抄本', '稿本', '活字本', '石印本', '油印本', '曬印本', '鉛印本', '影印本', '套印本', '拓本', '印刷本', '其他');
export const RESOURCE_TYPE_OPTIONS = [
    { value: 'image', label: '影像' }, { value: 'text', label: '文本' }, { value: 'physical', label: '实物馆藏记录' }, { value: 'catalog', label: '书目入口' }, { value: 'annotated', label: '带注释整理本' },
] as const;
export const DYNASTY_SUGGEST = ['先秦', '秦', '西漢', '東漢', '三國魏', '三國蜀', '三國吳', '西晉', '東晉', '南朝宋', '南朝齊', '南朝梁', '南朝陳', '北魏', '北齊', '北周', '隋', '唐', '五代', '北宋', '南宋', '遼', '金', '元', '明', '清', '民國'];
const ROLE_SUGGEST = ['撰', '著', '編', '編纂', '輯', '注', '箋', '疏', '校', '評', '點', '譯', '繪', '刻'];

const dynastyIn = (key: string, label: string): Input => ({ key, label, kind: 'text', max: 30, suggest: DYNASTY_SUGGEST, hint: '如「北宋」' });

export type Shape = 'scalar' | 'list' | 'struct';
export interface FieldSpec {
    shape: Shape;
    /** scalar：单个输入；list／struct：一组输入（list 每次处理一项） */
    inputs: Input[];
    /** 列表字段每项的一句话提示 */
    itemHint?: string;
}

export const FIELD_SPECS: Record<string, FieldSpec> = {
    title: { shape: 'scalar', inputs: [{ key: 'v', label: '正确的书名', kind: 'text', required: true, max: 200, hint: '繁体全称' }] },
    dynasty: { shape: 'scalar', inputs: [{ ...dynastyIn('v', '成书朝代'), required: true }] },
    edition: { shape: 'scalar', inputs: [{ key: 'v', label: '版本名', kind: 'text', required: true, max: 200, hint: '如「清乾隆間寫文淵閣四庫全書本」' }] },
    edition_type: { shape: 'scalar', inputs: [{ key: 'v', label: '版本类型', kind: 'select', required: true, options: EDITION_TYPE_OPTIONS }] },
    loss_status: { shape: 'scalar', inputs: [{ key: 'v', label: '存佚', kind: 'select', required: true, options: LOSS_OPTIONS }] },
    description: { shape: 'scalar', inputs: [{ key: 'v', label: '应写成', kind: 'textarea', required: true, max: 1500, hint: '改写后的整段简介' }] },
    additional_titles: { shape: 'list', itemHint: '一个别名', inputs: [{ key: 'v', label: '别名', kind: 'text', required: true, max: 200 }] },
    authors: {
        shape: 'list', itemHint: '一位责任者',
        inputs: [
            { key: 'name', label: '姓名', kind: 'text', required: true, max: 100 },
            { key: 'role', label: '责任方式', kind: 'text', required: true, max: 30, suggest: ROLE_SUGGEST, hint: '撰／注／編…' },
            dynastyIn('dynasty', '朝代'),
            { key: 'note', label: '说明', kind: 'text', max: 200 },
        ],
    },
    measures: {
        shape: 'list', itemHint: '一项卷册数',
        inputs: [
            { key: 'number', label: '数量', kind: 'int', required: true, hint: '阿拉伯数字' },
            { key: 'unit', label: '单位', kind: 'text', required: true, max: 10, suggest: ['卷', '冊', '函', '篇', '頁', '葉'] },
            { key: 'note', label: '说明', kind: 'text', max: 200 },
        ],
    },
    resources: {
        shape: 'list', itemHint: '一个在线资源',
        inputs: [
            { key: 'name', label: '站点或资源名', kind: 'text', required: true, max: 60, hint: '如「維基文庫」' },
            { key: 'url', label: '网址', kind: 'text', max: 500, hint: 'https://…' },
            { key: 'types', label: '内容类型', kind: 'multi', required: true, options: RESOURCE_TYPE_OPTIONS },
            { key: 'details', label: '说明', kind: 'text', max: 300, hint: '卷册范围、可达性；没有网址时写在哪里查到' },
        ],
    },
    provenance: {
        shape: 'list', itemHint: '一处馆藏',
        inputs: [
            { key: 'institution', label: '现藏机构', kind: 'text', required: true, max: 100, hint: '繁体机构名' },
            { key: 'call_number', label: '索书号', kind: 'text', max: 100 },
            { key: 'seals', label: '藏印（用顿号隔开）', kind: 'text', max: 400 },
            { key: 'notes', label: '说明', kind: 'text', max: 300 },
        ],
    },
    dating: {
        shape: 'struct',
        inputs: [
            dynastyIn('era', '刊刻朝代'),
            { key: 'reign', label: '年号', kind: 'text', max: 20, hint: '如「乾隆」' },
            { key: 'year', label: '公历年', kind: 'int', hint: '公元前写负数；与下面的区间二选一' },
            { key: 'from', label: '区间起', kind: 'int' },
            { key: 'to', label: '区间止', kind: 'int' },
            { key: 'text', label: '年代原文', kind: 'text', max: 200, hint: '著录里怎么写的' },
            { key: 'year_uncertain', label: '具体年份存疑', kind: 'bool' },
            { key: 'certainty', label: '把握', kind: 'select', required: true, options: [{ value: 'attested', label: '原书或著录明载' }, { value: 'inferred', label: '据版本名等推定' }, { value: 'uncertain', label: '存疑' }] },
            { key: 'source', label: '依据来自', kind: 'select', required: true, options: [{ value: 'edition', label: '据版本名' }, { value: 'catalog', label: '据书目著录' }] },
            { key: 'basis', label: '判定依据', kind: 'text', required: true, max: 300, hint: '一句话说明怎么判的' },
        ],
    },
    publication_info: {
        shape: 'struct',
        inputs: [
            { key: 'publisher', label: '出版者', kind: 'text', max: 100 },
            { key: 'place', label: '出版地', kind: 'text', max: 100 },
            { key: 'year', label: '出版时间原文', kind: 'text', max: 100 },
            { key: 'details', label: '说明', kind: 'text', max: 300 },
        ],
    },
};

export const specOf = (field: string): FieldSpec | undefined => FIELD_SPECS[field];

const str = (d: Draft, k: string) => (typeof d[k] === 'string' ? (d[k] as string).trim() : '');

function toInt(s: string, label: string): { n?: number; error?: string } {
    if (!/^-?\d+$/.test(s)) return { error: `「${label}」要填整数` };
    return { n: Number(s) };
}

export type Built = { value: unknown } | { error: string };

/** 把一组输入转成提交值（单项）。 */
function buildObject(field: string, spec: FieldSpec, d: Draft): Built {
    const out: Record<string, unknown> = {};
    for (const inp of spec.inputs) {
        const raw = inp.kind === 'multi' ? ((d[inp.key] as string[] | undefined) ?? []) : inp.kind === 'bool' ? !!d[inp.key] : str(d, inp.key);
        const empty = Array.isArray(raw) ? raw.length === 0 : raw === '' || raw === false;
        if (empty) {
            if (inp.required) return { error: `请填写「${inp.label}」` };
            continue;
        }
        if (inp.kind === 'int') {
            const r = toInt(raw as string, inp.label);
            if (r.error) return { error: r.error };
            out[inp.key] = r.n;
        } else out[inp.key] = raw;
    }
    if (field === 'provenance' && typeof out.seals === 'string') out.seals = (out.seals as string).split(/[、，,；;]/).map((x) => x.trim()).filter(Boolean);
    if (field === 'dating') {
        const { from, to, year_uncertain: _u, ...rest } = out as Record<string, unknown> & { from?: number; to?: number };
        void _u;
        const o: Record<string, unknown> = { ...rest };
        if (out.year_uncertain) o.year_uncertain = true;
        if (from !== undefined || to !== undefined) {
            if (from === undefined || to === undefined) return { error: '年代区间要同时填起、止' };
            if (from > to) return { error: '区间起不能晚于止' };
            if (o.year !== undefined) return { error: '公历年与区间只填一种' };
            o.year_range = [from, to];
        }
        if (o.era === undefined && o.year === undefined && o.year_range === undefined && o.text === undefined) return { error: '年代至少填朝代、公历年、区间或原文之一' };
        return { value: o };
    }
    if (field === 'resources' && !out.url && !out.details) return { error: '请填网址，或在说明里写在哪里查到' };
    if (field === 'resources' && typeof out.url === 'string' && !/^https?:\/\/\S+$/.test(out.url)) return { error: '网址要以 http:// 或 https:// 开头' };
    if (field === 'publication_info' && Object.keys(out).length === 0) return { error: '至少填一项' };
    return { value: out };
}

/** 表单值→提交的 value。report 不带值。 */
export function buildValue(field: string, action: string, d: Draft): Built {
    if (action === 'report') return { value: undefined };
    const spec = FIELD_SPECS[field];
    if (!spec) return { error: '这个字段暂不能纠错' };
    if (spec.shape === 'scalar') {
        const inp = spec.inputs[0];
        const v = str(d, inp.key);
        if (!v) return { error: `请填写「${inp.label}」` };
        return { value: v };
    }
    if (spec.shape === 'list' && spec.inputs.length === 1) {
        const v = str(d, spec.inputs[0].key);
        if (!v) return { error: `请填写「${spec.inputs[0].label}」` };
        return { value: v };
    }
    return buildObject(field, spec, d);
}

const LOSS_TEXT: Record<string, string> = Object.fromEntries(LOSS_OPTIONS.map((o) => [o.value, o.label]));
const RES_TEXT: Record<string, string> = Object.fromEntries(RESOURCE_TYPE_OPTIONS.map((o) => [o.value, o.label]));
const CERT_TEXT: Record<string, string> = { attested: '明载', inferred: '推定', uncertain: '存疑' };
const SRC_TEXT: Record<string, string> = { edition: '据版本名', catalog: '据书目著录' };
type O = Record<string, unknown>;
const s = (v: unknown) => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));

function showOne(field: string, v: unknown): string {
    if (typeof v === 'string') return field === 'loss_status' ? LOSS_TEXT[v] ?? v : v;
    if (!v || typeof v !== 'object') return s(v);
    const o = v as O;
    switch (field) {
        case 'authors': return `${s(o.name)}（${[s(o.role), s(o.dynasty)].filter(Boolean).join('，')}）${o.note ? `，${s(o.note)}` : ''}`;
        case 'measures': return `${s(o.number)}${s(o.unit)}${o.note ? `（${s(o.note)}）` : ''}`;
        case 'additional_titles': return s(o.book_title) ? `${s(o.book_title)}（附刻）` : s(o.type);
        case 'resources': return [s(o.name), Array.isArray(o.types) ? (o.types as string[]).map((t) => RES_TEXT[t] ?? t).join('／') : '', s(o.url), s(o.details)].filter(Boolean).join(' · ');
        case 'provenance': return [s(o.institution), o.call_number ? `索书号 ${s(o.call_number)}` : '', Array.isArray(o.seals) ? `藏印：${(o.seals as string[]).join('、')}` : '', s(o.notes)].filter(Boolean).join(' · ');
        case 'dating': {
            const when = o.year_range ? `${(o.year_range as number[])[0]}–${(o.year_range as number[])[1]}年` : o.year !== undefined ? `${s(o.year)}年${o.year_uncertain ? '（存疑）' : ''}` : '';
            return [s(o.era), s(o.reign), when, o.text ? `原文「${s(o.text)}」` : '', `${CERT_TEXT[s(o.certainty)] ?? ''}${o.source ? `，${SRC_TEXT[s(o.source)] ?? s(o.source)}` : ''}`, o.basis ? `依据：${s(o.basis)}` : ''].filter(Boolean).join(' ');
        }
        case 'publication_info': return [s(o.publisher), s(o.place), s(o.year), s(o.details)].filter(Boolean).join('，');
        default: try { return JSON.stringify(v); } catch { return s(v); }
    }
}

/** 提交值→可读文字（数组各项用「；」隔开）。 */
export function formatValue(field: string, v: unknown): string {
    if (v === null || v === undefined) return '';
    if (Array.isArray(v)) return v.map((x) => showOne(field, x)).join('；');
    return showOne(field, v);
}

const sv = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');

/** 记录里的现值→表单值（编辑时预填）。list 字段传单项。 */
export function valueToDraft(field: string, value: unknown): Draft {
    const spec = FIELD_SPECS[field];
    if (!spec) return {};
    if (spec.shape === 'scalar' || (spec.shape === 'list' && spec.inputs.length === 1)) {
        if (value && typeof value === 'object') return { v: sv((value as Record<string, unknown>).book_title) };
        return { v: sv(value) };
    }
    const o = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
    const d: Draft = {};
    for (const inp of spec.inputs) {
        const raw = o[inp.key];
        if (inp.kind === 'multi') d[inp.key] = Array.isArray(raw) ? (raw as string[]) : [];
        else if (inp.kind === 'bool') d[inp.key] = raw === true;
        else if (field === 'provenance' && inp.key === 'seals') d[inp.key] = Array.isArray(raw) ? (raw as string[]).join('、') : sv(raw);
        else d[inp.key] = sv(raw);
    }
    if (field === 'dating' && Array.isArray(o.year_range)) { d.from = sv(o.year_range[0]); d.to = sv(o.year_range[1]); }
    return d;
}

export const isEmptyDraft = (d: Draft): boolean => Object.values(d).every((v) => (Array.isArray(v) ? v.length === 0 : v === '' || v === false));
