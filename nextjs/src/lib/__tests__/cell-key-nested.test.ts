/**
 * 格位 key 子列放宽到两层（夹注里再夹双行小注，如 17:1:6ba；guji-format 02 §二，char v0.7）。
 */
import { CELL_RE } from '../charfix';

describe('格位 key 两字母子列', () => {
    it('认 0–2 个 a／b 字母', () => {
        for (const k of ['3:4:6', '3:4:6a', '3:4:-1', '17:1:6ba', '17:1:6bb', '17:1:6aa']) expect(CELL_RE.test(k)).toBe(true);
    });
    it('不认三层与别的字母', () => {
        for (const k of ['17:1:6bab', '3:4:6c', '3:4:6ab1']) expect(CELL_RE.test(k)).toBe(false);
    });
});
