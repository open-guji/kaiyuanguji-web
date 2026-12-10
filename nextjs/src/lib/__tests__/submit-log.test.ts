import { classifyFail, flushStoredSubmitLogs, logSubmitFailure, newReqId, withCode, _resetForTest } from '../submit-log';

describe('submit-log', () => {
  const realFetch = global.fetch;
  beforeEach(() => { _resetForTest(); localStorage.clear(); });
  afterEach(() => { global.fetch = realFetch; });

  it('请求号 8 位十六进制', () => { expect(newReqId()).toMatch(/^[0-9a-f]{8}$/); });

  it('失败类型归类', () => {
    expect(classifyFail({ aborted: true, threw: true })).toBe('timeout');
    expect(classifyFail({ threw: true })).toBe('network');
    expect(classifyFail({ status: 502 })).toBe('http_5xx');
    expect(classifyFail({ status: 403 })).toBe('http_4xx');
    expect(classifyFail({ status: 200, badJson: true })).toBe('bad_json');
    expect(classifyFail({ status: 200 })).toBe('rejected');
  });

  it('上报 kind=submit，不含正文，返回事件码；同类 1 分钟内复用事件码', () => {
    const f = jest.fn().mockResolvedValue({ ok: true });
    global.fetch = f as unknown as typeof fetch;
    const c1 = logSubmitFailure({ action: 'feedback', type: 'network', ms: 12, req: 'abcd1234' });
    const c2 = logSubmitFailure({ action: 'feedback', type: 'network' });
    expect(c1).toMatch(/^E-[0-9a-f]{6}$/);
    expect(c2).toBe(c1);
    expect(f).toHaveBeenCalledTimes(1);
    const sent = JSON.parse(f.mock.calls[0][1].body);
    expect(sent.kind).toBe('submit');
    expect(JSON.parse(sent.meta)).toMatchObject({ a: 'feedback', t: 'network', req: 'abcd1234', code: c1 });
  });

  it('每会话最多 10 条上报', () => {
    const f = jest.fn().mockResolvedValue({ ok: true });
    global.fetch = f as unknown as typeof fetch;
    for (let i = 0; i < 15; i++) logSubmitFailure({ action: 'cellreview', type: 'http_5xx', status: 500 + i });
    expect(f).toHaveBeenCalledTimes(10);
  });

  it('发不出去先存本地，补发成功后清空', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('offline')) as unknown as typeof fetch;
    logSubmitFailure({ action: 'join', type: 'network' });
    await new Promise((r) => setTimeout(r, 0));
    expect(JSON.parse(localStorage.getItem('guji.submitlog') || '[]')).toHaveLength(1);
    global.fetch = jest.fn().mockResolvedValue({ ok: true }) as unknown as typeof fetch;
    await flushStoredSubmitLogs();
    expect(localStorage.getItem('guji.submitlog')).toBeNull();
  });

  it('withCode', () => {
    expect(withCode('失败', 'E-1')).toBe('失败（E-1）');
    expect(withCode('失败', '')).toBe('失败');
  });
});
