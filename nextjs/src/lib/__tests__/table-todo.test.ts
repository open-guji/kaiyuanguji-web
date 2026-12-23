import { loadTableTodo, parseTableTodo, resetTableTodoCache } from '../table-todo';

const ok = (body: unknown) => jest.fn().mockResolvedValue({ ok: true, json: async () => body });

beforeEach(() => resetTableTodoCache());

describe('parseTableTodo', () => {
    it('取各册页号；非正整数丢掉、空册不留', () => {
        const m = parseTableTodo({ v: 1, kind: '待录', vols: { '05': [3, 1, 3, 0, -2, 1.5, '4'], '06': [], '07': 'x' } });
        expect([...m.keys()]).toEqual(['05']);
        expect([...m.get('05')!].sort((a, b) => a - b)).toEqual([1, 3]);
    });
    it('版本、种类不对或不是对象：空', () => {
        for (const raw of [null, 'x', [], { v: 2, kind: '待录', vols: {} }, { v: 1, kind: '别的', vols: {} }, { v: 1, kind: '待录' }, { v: 1, kind: '待录', vols: [] }]) {
            expect(parseTableTodo(raw).size).toBe(0);
        }
    });
});

describe('loadTableTodo', () => {
    it('读 <base>/table_todo/<书>.json；同一本书只取一次', async () => {
        const f = ok({ v: 1, kind: '待录', vols: { '05': [6, 7] } });
        const a = await loadTableTodo('988g89tszv', f as never, 'https://d.example/proof');
        await loadTableTodo('988g89tszv', f as never, 'https://d.example/proof');
        expect(f).toHaveBeenCalledTimes(1);
        expect(f).toHaveBeenCalledWith('https://d.example/proof/table_todo/988g89tszv.json');
        expect(a.get('05')!.has(7)).toBe(true);
    });
    it('404、网络错、坏 JSON、不安全的书名：都是空，不抛', async () => {
        expect((await loadTableTodo('a', jest.fn().mockResolvedValue({ ok: false }) as never, 'b')).size).toBe(0);
        expect((await loadTableTodo('b', jest.fn().mockRejectedValue(new Error('net')) as never, 'b')).size).toBe(0);
        expect((await loadTableTodo('c', jest.fn().mockResolvedValue({ ok: true, json: async () => { throw new Error('bad'); } }) as never, 'b')).size).toBe(0);
        const never = jest.fn();
        expect((await loadTableTodo('../x', never as never, 'b')).size).toBe(0);
        expect(never).not.toHaveBeenCalled();
    });
});
