/**
 * 讨论区书内页的「读者提出的意见」（原整册意见页 /feedback/text 并入，12-19）。
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { ReaderOpinions } from '../ReaderOpinions';
import { DATA_ORIGIN } from '@/lib/hosts';

jest.mock('../ReaderCellImage', () => ({ ReaderCellImage: ({ at, end }: { at: string; end?: string }) => <i data-testid="cell-img" data-at={at} data-end={end ?? ''} /> }));
jest.mock('@/lib/use-member', () => ({ useMember: () => ({ state: { status: 'anon' } }) }));
jest.mock('@/lib/discussReply', () => ({
    ...jest.requireActual('@/lib/discussReply'),
    listReplies: jest.fn().mockResolvedValue([]),
}));

const LIST = {
    book: '96mid1ogzk',
    volumes: {
        '002': [
            { kind: 'span', at: '3:1:5', end: '3:1:6', sub: 'missing', old: '全總', new: '全書總', tv: '1.0.0', who: 'KPMPK8', by: 'KPMPK8HK', ts: Date.UTC(2026, 9, 18) },
            { kind: 'span', at: '3:1:5', end: '3:1:6', sub: 'missing', old: '全總', note: '漏「書」', tv: '1.0.0', who: 'bbbbbb', ts: Date.UTC(2026, 9, 19) },
            { kind: 'char', at: '10:2:1', old: '日', new: '曰', who: 'aaaaaa', ts: 1 },
            { kind: 'entity', at: '4:4:5', end: '4:4:6', old: '王弼', note: '不是人名', who: 'cccccc' },
            { kind: 'char', at: 'bad', who: 'x' },
            { kind: 'nope', at: '1:1:1', who: 'x' },
        ],
        '003': [{ kind: 'char', at: '100:7:-1', new: '世', who: 'dddddd' }],
    },
    threads: {
        '002': { 'span~3:1:5~3:1:6~missing': { agree: 3, disagree: 1, replies: [{ name: '甲', text: '原书确有「書」', ts: Date.UTC(2026, 9, 19) }] } },
    },
};

const COS_URL = `${DATA_ORIGIN}/proof/fixes/96mid1ogzk.json`;
const realFetch = global.fetch;
/** 实时接口（/api/fixes）与 COS 兜底清单分开答；其余（表态提交）记下来 */
const route = (live: unknown | null, cos: unknown = LIST, cosStatus = 200, votes: unknown = { spans: {} }) => {
    const f = jest.fn(async (url: string, init?: RequestInit) => {
        if (String(url).startsWith('/api/span-vote') && init?.method !== 'POST') return { ok: true, status: 200, json: async () => ({ success: true, ...(votes as object) }) };
        if (init?.method === 'POST') return { ok: true, status: 200, json: async () => ({ success: true }) };
        if (String(url).startsWith('/api/fixes')) return live === null ? { ok: false, status: 404, json: async () => null } : { ok: true, status: 200, json: async () => ({ success: true, ...(live as object) }) };
        return { ok: cosStatus < 400, status: cosStatus, json: async () => cos };
    });
    global.fetch = f as unknown as typeof fetch;
    return f;
};
afterEach(() => { global.fetch = realFetch; localStorage.clear(); });

const mount = async () => { await act(async () => { render(<ReaderOpinions book="96mid1ogzk" vol="002" />); }); };

describe('ReaderOpinions', () => {
    it('列出本册各处意见（改字、一段、专名都在）：位置链到阅读页该格，类别、原文、建议、人数、说明；可按类别筛', async () => {
        const f = route(LIST);
        await mount();
        // 直读收件箱：刚提的马上看到；有了实时结果就不用 COS 清单
        expect(f.mock.calls[0][0]).toBe('/api/fixes?book=96mid1ogzk&volume=002');
        const cards = screen.getAllByTestId('discuss-span-card');
        expect(cards).toHaveLength(3);
        const first = within(cards[0]);
        expect(first.getByRole('link', { name: '在閱讀頁看' })).toHaveAttribute('href', '/read/96mid1ogzk/002#3:1:5');
        expect(first.getByText('缺字')).toBeInTheDocument();
        expect(first.getByText('KPMP-K8HK 等 2 人提出')).toBeInTheDocument();     // 一位是會員（顯示會員號），一位匿名
        expect(within(cards[2]).getByText('匿名讀者提出')).toBeInTheDocument();
        expect(cards[0]).toHaveTextContent('原文「全總」');
        expect(cards[0]).toHaveTextContent('建議「全書總」');
        expect(first.getByText('漏「書」')).toBeInTheDocument();
        expect(within(cards[1]).getByText('專名')).toBeInTheDocument();
        expect(within(cards[2]).getByText('改字')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('tab', { name: '改字' }));
        expect(screen.getAllByTestId('discuss-span-card')).toHaveLength(1);
        fireEvent.click(screen.getByRole('tab', { name: '全部' }));
        expect(screen.getAllByTestId('discuss-span-card')).toHaveLength(3);
    });

    it('機器批注 [batch=… | source=… | level=…] 不進正文，收在右下角「顯示詳細信息」裏', async () => {
        route({ book: '96mid1ogzk', volumes: { '002': [
            { kind: 'char', at: '22:3:21', old: '刺', new: '刺', note: '[batch=siku-qc4e-typos-20261231 | source=ai_ref_consensus_check | level=确凿] 原文「晉揚州刺史顧夷」→「晉揚州刺史顧夷」', who: 'aaaaaa', by: 'KPMPK8HK' },
            { kind: 'char', at: '22:3:22', old: '甲', new: '乙', note: '普通備註', who: 'bbbbbb' },
        ] } });
        await mount();
        const [a, b] = screen.getAllByTestId('discuss-span-card');
        expect(a).toHaveTextContent('原文「晉揚州刺史顧夷」→「晉揚州刺史顧夷」');
        expect(a).not.toHaveTextContent('batch=');
        expect(within(a).queryByTestId('opinion-detail')).toBeNull();
        fireEvent.click(within(a).getByRole('button', { name: '顯示詳細信息' }));
        expect(within(a).getByTestId('opinion-detail')).toHaveTextContent('batch：siku-qc4e-typos-20261231');
        expect(within(a).getByTestId('opinion-detail')).toHaveTextContent('source：ai_ref_consensus_check');
        expect(within(a).getByTestId('opinion-detail')).toHaveTextContent('level：确凿');
        fireEvent.click(within(a).getByRole('button', { name: '收起詳細信息' }));
        expect(within(a).queryByTestId('opinion-detail')).toBeNull();
        expect(b).toHaveTextContent('普通備註');
        expect(within(b).queryByRole('button', { name: '顯示詳細信息' })).toBeNull();
    });

    it('GUJI-737：读者说「是图形」的改字显示「建议「图形（说明）」」，不显示 □', async () => {
        route({ book: '96mid1ogzk', volumes: { '002': [
            { kind: 'char', at: '5:2:1', old: '〇', new: '□', fig: 1, alt: '圈中一点', who: 'aaaaaa' },
            { kind: 'char', at: '5:2:2', old: '〇', new: '□', fig: 1, who: 'bbbbbb' },
        ] } });
        await mount();
        const cards = screen.getAllByTestId('discuss-span-card');
        expect(cards[0]).toHaveTextContent('建議「圖形（圈中一点）」');
        expect(cards[1]).toHaveTextContent('建議「圖形」');
        expect(screen.queryByText(/建議「□」/)).toBeNull();
    });

    it('整理组的处理结果：默认待处理隐藏已确认，切到全部可见「已確認」（带版本、理由）', async () => {
        route({ ...LIST, threads: { '002': { 'span~3:1:5~3:1:6~missing': {
            agree: 0, disagree: 0,
            status: { state: 'adopted', version: '1.0.2', reason: '对过原书图' },
            replies: [],
        } } } });
        await mount();
        // 默认「待處理」不显示已确认的条目（LIST 共 3 条：1 已确认 + 2 待处理）
        expect(screen.getAllByTestId('discuss-span-card')).toHaveLength(2);
        expect(screen.queryByTestId('fix-status')).toBeNull();
        // 切到「全部」可见全部条目，旧 adopted 自动显示为「已確認」
        await act(async () => { fireEvent.click(screen.getByRole('tab', { name: '全部 3' })); });
        const cards = screen.getAllByTestId('discuss-span-card');
        expect(within(cards[0]).getByTestId('fix-status')).toHaveTextContent('已確認');
        expect(within(cards[0]).getByTestId('fix-status')).toHaveTextContent('1.0.2');
        expect(within(cards[0]).getByTestId('fix-status')).toHaveTextContent('对过原书图');
        expect(within(cards[1]).queryByTestId('fix-status')).toBeNull();
    });

    it('表态：显示旧存储里的计数与回复，点同意提交到 /api/thread，当场 +1', async () => {
        const f = route(LIST);
        await mount();
        const card = within(screen.getAllByTestId('discuss-span-card')[0]);
        expect(card.getByRole('button', { name: '同意 3' })).toBeInTheDocument();
        expect(card.getByRole('button', { name: '有不同看法 1' })).toBeInTheDocument();
        await act(async () => { fireEvent.click(card.getByRole('button', { name: '同意 3' })); });
        const post = f.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'POST')!;
        expect(post[0]).toBe('/api/thread');
        expect(JSON.parse((post[1] as RequestInit).body as string)).toMatchObject({ book_id: '96mid1ogzk', volume: '002', target: 'span~3:1:5~3:1:6~missing', stance: 'agree' });
        expect(card.getByRole('button', { name: '同意 4' })).toHaveAttribute('aria-pressed', 'true');
    });

    it('实时接口取不到时退回 COS 每日清单', async () => {
        const f = route(null);
        await mount();
        expect(f.mock.calls.map((c) => c[0]).filter((u) => !String(u).startsWith('/api/span-vote'))).toEqual(['/api/fixes?book=96mid1ogzk&volume=002', COS_URL]);
        expect(screen.getAllByTestId('discuss-span-card')).toHaveLength(3);
    });

    it('实时与清单都没有＝这一册还没有意见（清单 404）；都取不到＝暂时读不到', async () => {
        route(null, null, 404);
        await mount();
        expect(screen.getByText('這一冊還沒有讀者在閱讀頁提出的意見。')).toBeInTheDocument();
        document.body.innerHTML = '';
        route(null, null, 500);
        await mount();
        expect(screen.getByText('暫時讀不到。')).toBeInTheDocument();
    });
    describe('一段类票（有字格永久编号的一段、专名意见）', () => {
        const WITH_U = { book: '96mid1ogzk', volumes: { '002': [
            { kind: 'span', at: '3:1:5', end: '3:1:6', sub: 'punct', old: '，', new: '。', who: 'aaaaaa', u: 833, ue: 835 },
            { kind: 'span', at: '3:2:1', end: '3:2:2', sub: 'other', old: '甲', new: '乙', who: 'bbbbbb', u: 900, ue: 901 },
            { kind: 'char', at: '10:2:1', old: '日', new: '曰', who: 'aaaaaa', u: 950 },
            { kind: 'entity', at: '4:4:5', end: '4:4:6', old: '王弼', who: 'cccccc', u: 700, ue: 701 },
        ] } };
        const votes = { spans: { '833~835~punct': { adopt: 2, keep: 1, other: 1, texts: [{ text: '、', n: 1 }] } } };
        const punctCard = () => screen.getAllByTestId('discuss-span-card').find((c) => c.textContent?.includes('建議「。」'))!;
        const bodyOfPost = (f: jest.Mock) => JSON.parse((f.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'POST')![1] as RequestInit).body as string);

        it('一段与专名换成采纳／保持原文／另有写法（带票数），改字与「其他」类仍是同意／有不同看法', async () => {
            const f = route(WITH_U, WITH_U, 200, votes);
            await mount();
            expect(f.mock.calls.some((c) => c[0] === '/api/span-vote?book=96mid1ogzk&vol=002')).toBe(true);
            const cardOf = (t: string) => screen.getAllByTestId('discuss-span-card').find((c) => c.textContent?.includes(t))!;
            const a = within(cardOf('建議「。」'));
            expect(a.getByRole('button', { name: '採納建議 2' })).toBeInTheDocument();
            expect(a.getByRole('button', { name: '保持原文 1' })).toBeInTheDocument();
            expect(a.getByRole('button', { name: '另有寫法 1' })).toBeInTheDocument();
            expect(cardOf('建議「。」')).toHaveTextContent('「、」×1');
            expect(a.queryByRole('button', { name: /^同意/ })).toBeNull();
            expect(within(cardOf('建議「乙」')).getByRole('button', { name: /^同意/ })).toBeInTheDocument();
            expect(within(cardOf('建議「曰」')).getByRole('button', { name: /^同意/ })).toBeInTheDocument();
            const ent = within(cardOf('王弼'));
            expect(ent.getByRole('button', { name: '保持原文 0' })).toBeInTheDocument();
            expect(ent.queryByRole('button', { name: /^採納建議/ })).toBeNull(); // 专名没有读者建议
        });

        it('点「采纳建议」提交整张票，当场 +1，再改投保持原文时先扣掉旧票', async () => {
            const f = route(WITH_U, WITH_U, 200, votes);
            await mount();
            const a = within(punctCard());
            await act(async () => { fireEvent.click(a.getByRole('button', { name: '採納建議 2' })); });
            const post = f.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'POST')!;
            expect(post[0]).toBe('/api/span-vote');
            expect(bodyOfPost(f)).toMatchObject({ book: '96mid1ogzk', vol: '002', sub: 'punct', u: 833, u2: 835, choice: 'adopt' });
            expect(a.getByRole('button', { name: '採納建議 3' })).toHaveAttribute('aria-pressed', 'true');
            await act(async () => { fireEvent.click(a.getByRole('button', { name: '保持原文 1' })); });
            expect(a.getByRole('button', { name: '採納建議 2' })).toHaveAttribute('aria-pressed', 'false');
            expect(a.getByRole('button', { name: '保持原文 2' })).toHaveAttribute('aria-pressed', 'true');
        });

        it('另有写法：要写出来才能投；写法并进票数下方', async () => {
            const f = route(WITH_U, WITH_U, 200, votes);
            await mount();
            const a = within(punctCard());
            fireEvent.click(a.getByRole('button', { name: '另有寫法 1' }));
            const send = a.getByRole('button', { name: '投票' });
            expect(send).toBeDisabled();
            fireEvent.change(a.getByLabelText('另有寫法'), { target: { value: '、' } });
            await act(async () => { fireEvent.click(send); });
            expect(bodyOfPost(f)).toMatchObject({ choice: 'other', text: '、' });
            expect(a.getByRole('button', { name: '另有寫法 2' })).toBeInTheDocument();
            expect(punctCard()).toHaveTextContent('「、」×2');
        });

        it('提交失败显示原因，票数不变', async () => {
            const f = route(WITH_U, WITH_U, 200, votes);
            await mount();
            const g = global.fetch as jest.Mock;
            global.fetch = jest.fn(async (url: string, init?: RequestInit) => (init?.method === 'POST' ? { ok: false, status: 429, json: async () => ({}) } : g(url, init))) as unknown as typeof fetch;
            void f;
            const a = within(punctCard());
            await act(async () => { fireEvent.click(a.getByRole('button', { name: '保持原文 1' })); });
            expect(screen.getByRole('alert')).toHaveTextContent('提交太頻繁');
            expect(a.getByRole('button', { name: '保持原文 1' })).toBeInTheDocument();
        });
    });
});
