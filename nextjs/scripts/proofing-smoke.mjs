#!/usr/bin/env node
/**
 * 精校页读者侧冒烟（GUJI-730 P0-2）：proofing-sync 发布之后跑，也可单独跑。
 *   PROOF_STAGING=1  看 staging 前缀（演练）；数据域名取 config/hosts.json
 *   SITE_BASE=…      网站根（读 /api/pending），默认正式站
 *   SMOKE_SAMPLE=N   每次只抽 N 章（按小时轮转）；不设＝全取（发布后用）。每小时的健康检查设它，省边缘函数调用
 *   ONLY=书/章,…     只把所指章节的问题算失败；别章有问题只告警不失败
 * 有问题退出码 1；只出计数和文件名（公开仓）。
 */
import { appendFileSync } from 'node:fs';
import { DATA_ORIGIN, SITE_ORIGIN } from '../../config/hosts.mjs';
import { runProofingSmoke } from './lib/proofing-smoke.mjs';
import { onlyFilter } from './lib/proofing-sync-run.mjs';

const base = DATA_ORIGIN.replace(/\/$/, '') + (process.env.PROOF_STAGING === '1' ? '/staging' : '');
const fetchFn = async (url, { method }) => {
    const r = await fetch(url, { method, headers: { 'User-Agent': 'kaiyuanguji-web/proofing-smoke' } });
    const body = await r.text().catch(() => '');   // 读完放掉连接；proof/index.json 要解析，所以连正文一起带回（lib 里 idxRes.json()）
    return { ok: r.ok, status: r.status, json: async () => JSON.parse(body) };
};
const site = (process.env.SITE_BASE || SITE_ORIGIN).replace(/\/+$/, '');
const only = onlyFilter(process.env.ONLY);
const sample = Number(process.env.SMOKE_SAMPLE) || null;
const { lists, problems, warnings } = await runProofingSmoke({ base, site, fetchFn, only, concurrency: 16, sample, rotate: Math.floor(Date.now() / 3_600_000) });
const lines = [`精校页冒烟（${base}）：在线待审单 ${lists} 张${sample ? `（抽样 ${sample} 章，按小时轮转）` : ''}，问题 ${problems.length} 个`,
    ...problems.slice(0, 50).map((p) => `- ${p}`), ...(problems.length > 50 ? [`- …另 ${problems.length - 50} 个`] : []),
    ...(warnings.length ? [`范围外章节告警 ${warnings.length} 个（不算失败）：`, ...warnings.slice(0, 20).map((p) => `- ${p}`)] : [])];
for (const w of warnings) console.log(`::warning::${w}`);
console.log(lines.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
process.exit(problems.length ? 1 : 0);
