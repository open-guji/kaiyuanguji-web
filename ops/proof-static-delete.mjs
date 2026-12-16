/**
 * proof-static-delete.mjs — 删 COS [前缀/]proof/<相对路径> 下的一个静态文件（proof-static-upload 的反向，只删一个对象）。
 * 环境：COS_SECRET_ID／COS_SECRET_KEY／COS_BUCKET、COS_REGION（默认 ap-shanghai）、COS_PATH_PREFIX（staging）、REL（proof/ 之后的相对路径，必填）、
 *       DRY_RUN=1 只检查对象在不在、不删、PURGE_URLS_OUT（写要清缓存的数据域名地址）。不打印任何密钥。
 */
import { writeFileSync } from 'node:fs';
import { DATA_ORIGIN } from '../config/hosts.mjs';

const REL = (process.env.REL || '').replace(/^\/+/, '');
const PREFIX = (process.env.COS_PATH_PREFIX || '').replace(/^\/+|\/+$/g, '');
const DRY = process.env.DRY_RUN === '1';
if (!REL || REL.includes('..') || !/^[A-Za-z0-9_\-./]+$/.test(REL)) { console.error('❌ REL 为空或不合法'); process.exit(1); }
const key = `${PREFIX ? `${PREFIX}/` : ''}proof/${REL}`;
const bucket = process.env.COS_BUCKET, region = process.env.COS_REGION || 'ap-shanghai';
if (!process.env.COS_SECRET_ID || !process.env.COS_SECRET_KEY || !bucket) { console.error('❌ 缺 COS_SECRET_ID／COS_SECRET_KEY／COS_BUCKET'); process.exit(1); }
const { requireCosSdk } = await import('../nextjs/scripts/lib/h1-sync-core.mjs');
const COS = requireCosSdk();
const cos = new COS({ SecretId: process.env.COS_SECRET_ID, SecretKey: process.env.COS_SECRET_KEY, Timeout: 60 * 1000 });
const call = (fn, p) => new Promise((ok, ko) => cos[fn](p, (e, d) => (e ? ko(e) : ok(d))));
let exists = true;
try { const h = await call('headObject', { Bucket: bucket, Region: region, Key: key }); console.log(`· 对象在：${key}（${h.headers?.['content-length'] ?? '?'} 字节）`); }
catch (e) { if (e.statusCode === 404) { exists = false; console.log(`· 对象不存在：${key}`); } else throw e; }
if (exists && !DRY) { await call('deleteObject', { Bucket: bucket, Region: region, Key: key }); console.log(`✓ 已删 ${key}`); }
const url = `${DATA_ORIGIN}/${key.split('/').map(encodeURIComponent).join('/')}`;
if (process.env.PURGE_URLS_OUT) writeFileSync(process.env.PURGE_URLS_OUT, `${url}\n`);
console.log(`PURGE ${url}`);
