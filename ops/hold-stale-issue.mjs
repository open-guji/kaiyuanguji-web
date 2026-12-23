#!/usr/bin/env node
/**
 * hold-stale-issue.mjs — 书文暂缓超过 7 天没解除：在本仓开一张单（已有同名未关的单就不重复开）。
 * 读 apply-hold.mjs 的 --state-out 文件里的 stale；用 gh api（REST）。用法：
 *   GH_TOKEN=… node ops/hold-stale-issue.mjs --state <状态文件> --repo <owner/repo> [--run-url <本趟 run 地址>]
 * 开单失败只警告，不拦发布。
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

export const issueTitle = (r) => `书文暂缓超期：${r.book}/${r.vol}`;

export function issueBody(r, runUrl) {
    return [
        `book-text 的 publish-hold.json 里 \`${r.book}\` 第 \`${r.vol}\` 册自 ${r.since} 起暂缓发布，已超过 7 天没有解除。`,
        '',
        `- 原因：${r.reason}`,
        `- 预计解除：${r.until || '（没填）'}`,
        `- 钉住的版本：\`${r.pin}\`（线上这一册一直停在这一版）`,
        runUrl ? `- 发现于：${runUrl}` : '',
        '',
        '解除办法：由 GM2 把该行从 publish-hold.json 删掉并合进 main；下一趟发布会自动把这一册补发。',
        '这张单在该行解除后可以直接关。',
    ].filter((x) => x !== '').join('\n');
}

function gh(args, input) {
    return execFileSync('gh', ['api', ...args], { encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024 });
}

function arg(name) {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 ? process.argv[i + 1] : '';
}

function main() {
    const state = JSON.parse(readFileSync(arg('state'), 'utf8'));
    const repo = arg('repo');
    if (!state.stale?.length) return;
    let open = [];
    try {
        for (let page = 1; page <= 5; page++) {
            const part = JSON.parse(gh(['-X', 'GET', `repos/${repo}/issues`, '-f', 'state=open', '-f', 'per_page=100', '-f', `page=${page}`]));
            open.push(...part.filter((x) => !x.pull_request));
            if (part.length < 100) break;
        }
    } catch (e) {
        console.error(`⚠ 查已有的单失败，不开新单：${String(e.message).split('\n')[0]}`);
        return;
    }
    for (const r of state.stale) {
        const title = issueTitle(r);
        if (open.some((x) => x.title === title)) { console.log(`· 已有单：${title}`); continue; }
        try {
            const out = JSON.parse(gh(['-X', 'POST', `repos/${repo}/issues`, '-f', `title=${title}`, '-f', `body=${issueBody(r, arg('run-url'))}`]));
            console.log(`🔔 已开单 #${out.number}：${title}`);
        } catch (e) {
            console.error(`⚠ 开单失败（不拦发布）：${String(e.message).split('\n')[0]}`);
        }
    }
}

if (import.meta.url === new URL(process.argv[1] || '', 'file://').href) main();
