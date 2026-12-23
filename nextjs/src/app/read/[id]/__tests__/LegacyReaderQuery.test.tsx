/**
 * @jest-environment jsdom
 *
 * 旧阅读地址 /read/<id>?kind=…&key=…&juan=…：12-23 起不再由中间件 308，页面里由浏览器按版本清单换算后 router.replace。
 */
import { render } from '@testing-library/react';

import LegacyReaderQuery from '../LegacyReaderQuery';

const replace = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ replace: (...a: unknown[]) => replace(...a) }) }));

const ID = 'd59f2htm01du';
const VERSIONS = [
    { key: 'default', kind: 'collated', source: 'collated' },
    { key: 'wikisource', kind: 'transcription', source: 'wikisource' },
];

function at(search: string) {
    window.history.replaceState(null, '', `/read/${ID}${search}`);
}

describe('LegacyReaderQuery', () => {
    beforeEach(() => replace.mockReset());

    it('没有旧参数：什么都不做', () => {
        at('');
        const { container } = render(<LegacyReaderQuery id={ID} versions={VERSIONS} />);
        expect(container.innerHTML).toBe('');
        expect(replace).not.toHaveBeenCalled();
    });

    it('?kind=collated&juan=…：换算成新路径式地址再 replace', () => {
        at('?kind=collated&juan=juan%2F011.json');
        render(<LegacyReaderQuery id={ID} versions={VERSIONS} />);
        expect(replace).toHaveBeenCalledTimes(1);
        expect(replace).toHaveBeenCalledWith(`/read/${ID}/011`);
    });

    it('?kind=fulltext 且整理本是 default：进 /wikisource', () => {
        at('?kind=fulltext&juan=2');
        render(<LegacyReaderQuery id={ID} versions={VERSIONS} />);
        expect(replace).toHaveBeenCalledWith(`/read/${ID}/wikisource/002`);
    });

    it('无关的查询参数不触发跳转', () => {
        at('?utm_source=x');
        render(<LegacyReaderQuery id={ID} versions={VERSIONS} />);
        expect(replace).not.toHaveBeenCalled();
    });
});
