import { BOARDS, boardLabel, boardOf } from '../discuss-boards';
import { queryFromParams } from '../discuss';

describe('讨论区板块', () => {
    it('四个板块，顺序固定', () => {
        expect(BOARDS.map((b) => b.label)).toEqual(['功能建议', '资源信息', '问题反馈', '其他']);
    });
    it('旧类型映射：三类各归各的，其余（旧 other、不认识的）归「其他」', () => {
        expect(boardOf('suggestion')).toBe('suggestion');
        expect(boardOf('resource')).toBe('resource');
        expect(boardOf('bug')).toBe('bug');
        for (const t of ['other', 'contact', 'whatever', '', undefined]) expect(boardOf(t)).toBe('other');
        expect(boardLabel('bug')).toBe('问题反馈');
        expect(boardLabel('resource')).toBe('资源信息');
    });
    it('旧链接：board=all／board=1（全部板块）落到讨论区首页，其余板块照旧', () => {
        const board = (qs: string) => queryFromParams(new URLSearchParams(qs)).board;
        expect(board('board=all')).toBe('');
        expect(board('board=1')).toBe('');
        expect(board('board=resource')).toBe('resource');
        expect(board('board=history')).toBe('history');
    });
});
