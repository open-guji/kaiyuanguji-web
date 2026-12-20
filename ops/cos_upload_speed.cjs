// 临时：比较普通域名与全球加速域名的上传速度（写 _speedtest/ 前缀，测完删除）。
const COS = require(process.cwd() + '/nextjs/node_modules/cos-nodejs-sdk-v5');
const { COS_SECRET_ID, COS_SECRET_KEY, COS_BUCKET } = process.env;
const REGION = 'ap-shanghai';
const body = Buffer.alloc(200 * 1024, 'a');
const N = 40;
function mk(acc) { return new COS({ SecretId: COS_SECRET_ID, SecretKey: COS_SECRET_KEY, Timeout: 30000, UseAccelerate: acc }); }
const p = (cos, fn, a) => new Promise((ok, ng) => cos[fn]({ Bucket: COS_BUCKET, Region: REGION, ...a }, (e, d) => (e ? ng(e) : ok(d))));
async function run(name, acc) {
  const cos = mk(acc); const lat = []; let fail = 0; const errs = {};
  const t0 = Date.now();
  let i = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (i < N) {
      const k = i++; const t = Date.now();
      try { await p(cos, 'putObject', { Key: `_speedtest/${name}/${k}.bin`, Body: body }); lat.push(Date.now() - t); }
      catch (e) { fail++; const m = (e.code || e.message || '').toString().slice(0, 60); errs[m] = (errs[m] || 0) + 1; }
    }
  }));
  lat.sort((a, b) => a - b);
  console.log(name, `ok=${lat.length} fail=${fail}`, `p50=${lat[lat.length >> 1]}ms p90=${lat[Math.floor(lat.length * .9)]}ms max=${lat[lat.length - 1]}ms total=${Date.now() - t0}ms`, JSON.stringify(errs));
  for (let k = 0; k < N; k++) await p(cos, 'deleteObject', { Key: `_speedtest/${name}/${k}.bin` }).catch(() => {});
}
(async () => { for (const r of [['normal', false], ['accel', true], ['normal2', false], ['accel2', true]]) await run(...r); })();
