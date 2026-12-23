import type { EmptyPageKind, ReaderPlugin } from 'book-index-ui';
import { loadTableTodo } from '@/lib/table-todo';

const ID = 'kyg:table-todo';

/** 章号去掉扩展名＝册号（与全文搜索插件同一写法） */
const volOf = (chapterKey: string) => chapterKey.replace(/\.[^.]+$/, '');

/**
 * 表册页「待录」（GUJI-836）：整理组标出的「表格页，还没录入」的页（COS proof/table_todo/<书>.json，见 lib/table-todo.ts），
 * 在阅读页上这些页若是全空页，占位条写「第 N 頁　待錄，請對照書影」（组件库 0.66.43 起的 `emptyPages` 钩子；有字的页组件库自己不动）。
 * onChapter 取本书清单、挑出本章（册）的页号；没有清单就什么都不标。
 */
export const tableTodoPlugin: ReaderPlugin = {
    id: ID,
    async onChapter(ctx) {
        const todo = await loadTableTodo(ctx.entryId);
        const pages = todo.get(volOf(ctx.chapterKey));
        return pages ? [...pages] : undefined;
    },
    emptyPages(api) {
        const pages = api.state<number[] | undefined>(ID);
        return pages?.length ? new Map<number, EmptyPageKind>(pages.map((p) => [p, 'todo'])) : undefined;
    },
};
