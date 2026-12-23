/**
 * 表册页「待录」（GUJI-836）：本章（册）在清单里的页号，经 emptyPages 钩子以 'todo' 交给阅读器。
 */
const loadTableTodo = jest.fn();
jest.mock('@/lib/table-todo', () => ({
    ...jest.requireActual('@/lib/table-todo'),
    loadTableTodo: (...a: unknown[]) => loadTableTodo(...a),
}));

import { tableTodoPlugin } from '../table-todo-plugin';

const ctx = (chapterKey: string) => ({ entryId: '988g89tszv', chapterKey }) as never;
const apiWith = (state: unknown) => ({ state: () => state }) as never;

describe('tableTodoPlugin', () => {
    beforeEach(() => loadTableTodo.mockReset());

    it('本章（册）在清单里：交出页号；章号带扩展名也认', async () => {
        loadTableTodo.mockResolvedValue(new Map([['05', new Set([6, 7])]]));
        expect(await tableTodoPlugin.onChapter!(ctx('05'))).toEqual([6, 7]);
        expect(await tableTodoPlugin.onChapter!(ctx('05.1'))).toEqual([6, 7]);
        expect(loadTableTodo).toHaveBeenCalledWith('988g89tszv');
    });

    it('别的册、没有清单：什么都不给', async () => {
        loadTableTodo.mockResolvedValue(new Map([['05', new Set([6])]]));
        expect(await tableTodoPlugin.onChapter!(ctx('06'))).toBeUndefined();
        loadTableTodo.mockResolvedValue(new Map());
        expect(await tableTodoPlugin.onChapter!(ctx('05'))).toBeUndefined();
    });

    it('emptyPages：把本章页号标成 todo；没有状态就不标', () => {
        const m = tableTodoPlugin.emptyPages!(apiWith([6, 7]))!;
        expect([...m.entries()]).toEqual([[6, 'todo'], [7, 'todo']]);
        expect(tableTodoPlugin.emptyPages!(apiWith(undefined))).toBeUndefined();
        expect(tableTodoPlugin.emptyPages!(apiWith([]))).toBeUndefined();
    });
});
