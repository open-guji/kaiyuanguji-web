/**
 * @jest-environment node
 *
 * 经缓存层回源时的客户端 IP：只有带对 X-Kyg-Shield 密钥才采用 eo-connecting-ip，否则一律只认 request.eo.clientIp。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let S: any;
beforeAll(async () => {
    S = await import('../../../../edge-functions/api/shield.js');
});

const req = (headers: Record<string, string>, clientIp = '43.146.63.79') =>
    ({ headers: new Headers(headers), eo: { clientIp } });

describe('shieldClientIp', () => {
    it('没配 SHIELD_SECRET：永远不采用头里的 IP', () => {
        expect(S.shieldClientIp(req({ 'x-kyg-shield': 'abc', 'eo-connecting-ip': '1.2.3.4' }))).toBeNull();
    });
    it('密钥对得上才采用 eo-connecting-ip', () => {
        S.bindShieldEnv({ env: { SHIELD_SECRET: 'sekret-1' } });
        expect(S.shieldClientIp(req({ 'x-kyg-shield': 'sekret-1', 'eo-connecting-ip': '1.2.3.4' }))).toBe('1.2.3.4');
        expect(S.shieldClientIp(req({ 'x-kyg-shield': 'sekret-1', 'eo-connecting-ip': '2408:8207::1' }))).toBe('2408:8207::1');
    });
    it('密钥缺失、错误、长度不同都不采用（防直连 origin 伪造）', () => {
        S.bindShieldEnv({ env: { SHIELD_SECRET: 'sekret-1' } });
        expect(S.shieldClientIp(req({ 'eo-connecting-ip': '1.2.3.4' }))).toBeNull();
        expect(S.shieldClientIp(req({ 'x-kyg-shield': 'sekret-2', 'eo-connecting-ip': '1.2.3.4' }))).toBeNull();
        expect(S.shieldClientIp(req({ 'x-kyg-shield': 'sekret', 'eo-connecting-ip': '1.2.3.4' }))).toBeNull();
    });
    it('密钥对但 IP 头不是 IP：不采用', () => {
        S.bindShieldEnv({ env: { SHIELD_SECRET: 'sekret-1' } });
        expect(S.shieldClientIp(req({ 'x-kyg-shield': 'sekret-1', 'eo-connecting-ip': '1.2.3.4, 5.6.7.8' }))).toBeNull();
        expect(S.shieldClientIp(req({ 'x-kyg-shield': 'sekret-1' }))).toBeNull();
    });
});
