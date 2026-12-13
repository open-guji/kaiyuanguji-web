import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MetaProposals } from '../MetaProposals';

const BOOK = '1a2b3c4d5e6f7'; // 只要是合法 id 形状；类型位由 metaRecordType 解码

jest.mock('@/lib/meta', () => {
    const actual = jest.requireActual('@/lib/meta');
    return {
        ...actual,
        metaRecordType: () => ({ draft: false, type: 'book' }),
        listMeta: jest.fn(async () => ({ items: [], canDecide: false, canConfirm: false })),
        proposeMeta: jest.fn(async () => ({})),
    };
});
// eslint-disable-next-line @typescript-eslint/no-require-imports
const meta = require('@/lib/meta') as { proposeMeta: jest.Mock };

describe('目录纠错表单', () => {
    beforeEach(() => meta.proposeMeta.mockClear());

    it('责任者：按各输入项填写，提交的是结构化对象', async () => {
        render(<MetaProposals record={BOOK} title="史記" />);
        fireEvent.click(await screen.findByTestId('meta-add'));
        fireEvent.change(screen.getByLabelText('字段'), { target: { value: 'authors' } });
        fireEvent.change(screen.getByLabelText('动作'), { target: { value: 'add' } });
        fireEvent.change(screen.getByLabelText('姓名'), { target: { value: '司馬遷' } });
        fireEvent.change(screen.getByLabelText('责任方式'), { target: { value: '撰' } });
        fireEvent.change(screen.getByLabelText('朝代'), { target: { value: '西漢' } });
        fireEvent.click(screen.getByText('提交'));
        await waitFor(() => expect(meta.proposeMeta).toHaveBeenCalled());
        expect(meta.proposeMeta.mock.calls[0][0]).toMatchObject({ field: 'authors', action: 'add', value: { name: '司馬遷', role: '撰', dynasty: '西漢' } });
    });

    it('格式不对不提交：年代缺依据', async () => {
        render(<MetaProposals record={BOOK} title="史記" />);
        fireEvent.click(await screen.findByTestId('meta-add'));
        fireEvent.change(screen.getByLabelText('字段'), { target: { value: 'dating' } });
        fireEvent.change(screen.getByLabelText('刊刻朝代'), { target: { value: '清' } });
        fireEvent.click(screen.getByText('提交'));
        expect(await screen.findByRole('alert')).toHaveTextContent('把握');
        expect(meta.proposeMeta).not.toHaveBeenCalled();
    });
});
