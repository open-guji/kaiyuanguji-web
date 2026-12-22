// 经「缓存层」（openguji.com 免费 EdgeOne 站点，挡在 Pages 前面）回源时的客户端 IP。
//
// 为什么要它：请求先到缓存层再回源到 Pages，这时 request.eo.clientIp 是缓存层的节点 IP，所有读者看起来是同几个人，
// 限速、来源统计会全部落在这几个 IP 上。真实访客 IP 由缓存层写进 eo-connecting-ip 头。
// 但这个头谁都能自己带（直接访问 origin 域名就能伪造），所以只在请求同时带着对得上的 X-Kyg-Shield 密钥时才采用——
// 密钥只在缓存层规则与本项目的环境变量 SHIELD_SECRET 里，每次回源由缓存层加上。其余一律照旧只认 request.eo.clientIp
// （仍不信 X-Forwarded-For：FX3b）。没配 SHIELD_SECRET 时本模块等于不存在。
//
// 平台把环境变量只放在 context.env 里（构建时烘进来），所以每个处理函数入口先 bindShieldEnv(context)。

let boundSecret = '';

export function bindShieldEnv(context) {
  const s = context && context.env && context.env.SHIELD_SECRET;
  if (typeof s === 'string' && s) boundSecret = s;
}

const IP_RE = /^[0-9a-fA-F:.]{2,45}$/;

function sameString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** 缓存层回源且密钥对得上时返回真实访客 IP，否则 null（调用方退回 request.eo.clientIp） */
export function shieldClientIp(request) {
  if (!boundSecret || !request || !request.headers) return null;
  if (!sameString(request.headers.get('x-kyg-shield') || '', boundSecret)) return null;
  const ip = (request.headers.get('eo-connecting-ip') || '').trim();
  return IP_RE.test(ip) ? ip : null;
}
