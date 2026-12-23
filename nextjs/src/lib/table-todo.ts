/**
 * 表册页「待录」（GUJI-836）：整理组标出「这一页是表格，还没录入」的页，阅读页把这些全空页的占位换成「待錄」说法。
 *
 * 数据：COS `proof/table_todo/<书>.json`（每日 proofing-sync 从中心库 feedback/lists/table_todo/<书>.json 发来）
 *   {"v":1,"kind":"待录","vols":{"05":[页号…]}}   页号＝cord 页号（阅读页每页的 data-page-section）
 * 只标不改：不切字、不写书文、不放行。已有真字的页不在清单里；就算在清单里，页上有字就不动（组件库只改全空页的占位）。
 * 阅读页怎么显示：app/read/[id]/plugins/table-todo-plugin.ts（组件库 `emptyPages` 钩子）。
 * 本模块只读、不抛：没有清单、坏 JSON 都当没有。
 */
import { PROOF_BASE } from '@/lib/proofing';

export type TableTodo = ReadonlyMap<string, ReadonlySet<number>>;

const EMPTY: TableTodo = new Map();
const SAFE_BOOK = /^[\w-]+$/;

export function parseTableTodo(raw: unknown): TableTodo {
    const o = raw as { v?: unknown; kind?: unknown; vols?: unknown } | null;
    if (!o || typeof o !== 'object' || o.v !== 1 || o.kind !== '待录' || !o.vols || typeof o.vols !== 'object' || Array.isArray(o.vols)) return EMPTY;
    const out = new Map<string, Set<number>>();
    for (const [vol, pages] of Object.entries(o.vols as Record<string, unknown>)) {
        if (!Array.isArray(pages)) continue;
        const set = new Set(pages.filter((p): p is number => Number.isInteger(p) && p > 0));
        if (set.size) out.set(vol, set);
    }
    return out;
}

const cache = new Map<string, Promise<TableTodo>>();

/** 某本书的待录清单（同一本书只取一次；取不到、404 都是空） */
export function loadTableTodo(book: string, fetchImpl: typeof fetch = fetch, base = PROOF_BASE): Promise<TableTodo> {
    if (!SAFE_BOOK.test(book)) return Promise.resolve(EMPTY);
    const key = `${base}|${book}`;
    let p = cache.get(key);
    if (!p) {
        p = (async () => {
            try {
                const res = await fetchImpl(`${base}/table_todo/${book}.json`);
                return res.ok ? parseTableTodo(await res.json()) : EMPTY;
            } catch {
                return EMPTY;
            }
        })();
        cache.set(key, p);
    }
    return p;
}

/** 测试用：清掉缓存 */
export function resetTableTodoCache(): void { cache.clear(); }
