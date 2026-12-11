/** @jest-environment node */
import { toLogRecord, fromLogRow, withErrLogD1 } from '../../../../edge-functions/api/err-log-store.js';

const rec = { id: 'err_1795000000000_abc123', kind: 'js', message: 'boom', stack: 's', pageUrl: '/x', state: 'open', clientIp: '1.2.3.4', geo: 'CN/BJ', ua: 'UA', meta: '{"req":"a1b2c3d4","code":"E-7f3a2c"}', createdAt: '2026-12-11T10:00:00.000Z' };

describe('err-log-store', () => {
  it('toLogRecord：字段映射，req／code 取自 meta，clientIp 用传入的哈希，不含 IP 原文', () => {
    const r = toLogRecord(rec, 'h:abcdef012345');
    expect(r).toMatchObject({ id: rec.id, ts_ms: Date.parse(rec.createdAt), source: 'fe', kind: 'js', req_id: 'a1b2c3d4', event_code: 'E-7f3a2c', state: 'open', message: 'boom' });
    expect(JSON.parse(r.data)).toMatchObject({ stack: 's', pageUrl: '/x', geo: 'CN/BJ', ua: 'UA', clientIp: 'h:abcdef012345' });
    expect(r.data).not.toContain('1.2.3.4');
  });
  it('fromLogRow 还原旧记录形状', () => {
    const row = { ...toLogRecord(rec, 'h:x'), ts_ms: Date.parse(rec.createdAt) };
    expect(fromLogRow(row)).toMatchObject({ id: rec.id, kind: 'js', message: 'boom', state: 'open', createdAt: rec.createdAt, stack: 's', clientIp: 'h:x' });
  });
  it('put：err_ 写 Worker（IP 变哈希），resolved 再补 log_state；其它键走 kv', async () => {
    const calls: any[] = [];
    const fetchImpl: any = async (url: string, init: any) => { calls.push({ url, body: init.body && JSON.parse(init.body) }); return { ok: true, status: 200, json: async () => ({}) }; };
    const kvPut: string[] = [];
    const kv: any = { get: async () => null, put: async (k: string) => { kvPut.push(k); } };
    const s = withErrLogD1(kv, { base: 'http://w', token: 't', salt: 'salt', sha256Hex: async (x: string) => 'f'.repeat(8) + x.length, fetchImpl });
    await s.put(rec.id, JSON.stringify({ ...rec, state: 'resolved' }), {});
    expect(calls.map((c) => c.body.op)).toEqual(['log', 'log_state']);
    expect(calls[0].body.records[0].data).not.toContain('1.2.3.4');
    await s.put('member:x', '{}', {});
    expect(kvPut).toEqual(['member:x']);
  });
  it('get：Worker 404 时退回 kv 里的老记录', async () => {
    const fetchImpl: any = async () => ({ ok: false, status: 404, json: async () => ({}) });
    const kv: any = { get: async () => ({ id: 'err_1_a', legacy: true }) };
    const s = withErrLogD1(kv, { base: 'http://w', token: 't', sha256Hex: async () => 'x', fetchImpl });
    expect(await s.get('err_1_a', 'json')).toEqual({ id: 'err_1_a', legacy: true });
  });
});
