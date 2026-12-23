/**
 * table-todo-sync.mjs — 表册页「待录」清单：中心库 → 数据站（GUJI-836）
 *
 * 中心库 feedback/lists/table_todo/<书>.json（GM2 写，整理组维护）：
 *   {"v":1,"kind":"待录","vols":{"05":[页号…]}}   页号是 cord 页号；只列「全空、等人录入表格」的页，已有真字的页不在清单里
 * 发成公开清单 COS [前缀/]proof/table_todo/<书>.json（形状同上，页号去重排序）；网站阅读页读它，把清单里的全空页的占位
 * 「暫無錄文」换成「待錄」（见 nextjs/src/lib/table-todo.ts）。
 * 清单里什么都没有（vols 空）也照发——整理组清空清单，网站要跟着撤掉标记；中心库没有这个文件的书跳过（不删线上的）。
 */
import { planCosPut } from './proofing-sync-plan.mjs';

export const SHORT_CACHE = 'public, max-age=300';
export const tableTodoSnapshotPath = (ws) => `feedback/lists/table_todo/${ws}.json`;
export const tableTodoPublicKey = (ws) => `table_todo/${ws}.json`;

const VOL_RE = /^[\w.-]{1,16}$/;

/** 解析并规整清单：坏 JSON、版本不对、种类不对 → null（不发）；页号只收正整数，去重排序；册名不合规的册跳过 */
export function buildPublicTableTodo(text) {
    let raw;
    try { raw = JSON.parse(text); } catch { return null; }
    if (!raw || typeof raw !== 'object' || raw.v !== 1 || raw.kind !== '待录') return null;
    const vols = {};
    const src = raw.vols && typeof raw.vols === 'object' && !Array.isArray(raw.vols) ? raw.vols : {};
    for (const vol of Object.keys(src).sort()) {
        if (!VOL_RE.test(vol) || !Array.isArray(src[vol])) continue;
        const pages = [...new Set(src[vol].filter((p) => Number.isInteger(p) && p > 0))].sort((a, b) => a - b);
        if (pages.length) vols[vol] = pages;
    }
    return JSON.stringify({ v: 1, kind: '待录', vols }) + '\n';
}

/**
 * publish：对 wsList 里每个工作区取中心库清单，规整后传 COS。
 * @param worker {getFile(ws, path) → {text}|null}
 * @param cos    {listPrefixEtags(prefix), putObjectText(key, body, opts)} | null
 */
export async function publishTableTodo({ worker, cos, wsList, proofPrefix, dryRun = false }) {
    const objects = [];
    const failed = [];
    const pages = {};
    for (const ws of wsList) {
        try {
            const got = await worker.getFile(ws, tableTodoSnapshotPath(ws));
            if (!got) continue;
            const body = buildPublicTableTodo(got.text);
            if (body === null) { failed.push(`${ws} 待录清单：格式不对（要 {"v":1,"kind":"待录","vols":{…}}），没有发`); continue; }
            objects.push({ key: tableTodoPublicKey(ws), body });
            pages[ws] = Object.values(JSON.parse(body).vols).reduce((s, a) => s + a.length, 0);
        } catch (e) {
            failed.push(`${ws} 待录清单：${e?.message || e}`);
        }
    }
    const remote = cos ? await cos.listPrefixEtags(`${proofPrefix}table_todo/`) : new Map();
    const plan = planCosPut(objects, remote);
    if (!dryRun && cos) {
        for (const o of plan.put) {
            try {
                await cos.putObjectText(proofPrefix + o.key, o.body, { contentType: 'application/json; charset=utf-8', cacheControl: SHORT_CACHE });
            } catch (e) {
                failed.push(`${o.key}：${e?.message || e}`);
            }
        }
    }
    return { put: plan.put.map((o) => o.key), same: plan.same.map((o) => o.key), failed, pages };
}
