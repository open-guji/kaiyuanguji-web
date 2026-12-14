import { BOARDS, boardLabel, boardOf } from '../discuss-boards';
import { queryFromParams } from '../discuss';

describe('討論區板塊', () => {
    it('四個板塊，順序固定', () => {
        expect(BOARDS.map((b) => b.label)).toEqual(['功能建議', '資源信息', '問題反饋', '其他']);
    });
    it('舊類型映射：三類各歸各的，其餘（舊 other、不認識的）歸「其他」', () => {
        expect(boardOf('suggestion')).toBe('suggestion');
        expect(boardOf('resource')).toBe('resource');
        expect(boardOf('bug')).toBe('bug');
        for (const t of ['other', 'contact', 'whatever', '', undefined]) expect(boardOf(t)).toBe('other');
        expect(boardLabel('bug')).toBe('問題反饋');
        expect(boardLabel('resource')).toBe('資源信息');
    });
    it('舊鏈接：board=all／board=1（全部板塊）落到討論區首頁，其餘板塊照舊', () => {
        const board = (qs: string) => queryFromParams(new URLSearchParams(qs)).board;
        expect(board('board=all')).toBe('');
        expect(board('board=1')).toBe('');
        expect(board('board=resource')).toBe('resource');
        expect(board('board=history')).toBe('history');
    });
});
