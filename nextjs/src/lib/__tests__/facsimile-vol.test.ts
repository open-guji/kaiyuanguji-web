import { facsimileVolVariants, loadFacsimile } from '../facsimile';

describe('facsimileVolVariants', () => {
    it('纯数字：原写法在前，补两位与去前导 0 的写法随后', () => {
        expect(facsimileVolVariants('2')).toEqual(['2', '02']);
        expect(facsimileVolVariants('02')).toEqual(['02', '2']);
        expect(facsimileVolVariants('005')).toEqual(['005', '05', '5']);
        expect(facsimileVolVariants('10')).toEqual(['10']);
    });
    it('非纯数字不动', () => {
        expect(facsimileVolVariants('_all')).toEqual(['_all']);
        expect(facsimileVolVariants('vol02')).toEqual(['vol02']);
    });
});

describe('loadFacsimile 册号写法', () => {
    afterEach(() => { jest.restoreAllMocks(); });
    it('2 取不到时改用 02', async () => {
        const urls: string[] = [];
        global.fetch = jest.fn(async (u: RequestInfo | URL) => {
            urls.push(String(u));
            return String(u).includes('/02/') ? ({ ok: true, json: async () => ({ items: [] }) } as Response) : ({ ok: false } as Response);
        }) as unknown as typeof fetch;
        const got = await loadFacsimile('zzbook', '2');
        expect(got).toEqual([]);
        expect(urls.map(u => u.split('/').slice(-2, -1)[0])).toEqual(['2', '02']);
    });
    it('manifest 回源 522 时重试，不当成没有书影', async () => {
        let n = 0;
        global.fetch = jest.fn(async () => (n++ === 0 ? ({ ok: false, status: 522, headers: new Headers() } as Response) : ({ ok: true, status: 200, json: async () => ({ items: [] }) } as Response))) as unknown as typeof fetch;
        const got = await loadFacsimile('zzretry', '03');
        expect(got).toEqual([]);
        expect(n).toBe(2);
    });
});
