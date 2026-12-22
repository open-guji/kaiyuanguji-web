# EdgeOne Pages（Makers Pro）费用暴涨排查（2026-12-21）

站点：`default-pages-zone`（`zone-3l07bqnx3ems`，Pages，新加坡/海外），套餐 `edgeone-3yl8b4063lxv`（Makers Pro，12-14 购买，月付约 $10～20）。
同一站点下挂 `sv_edgeone_*_hour` 按量项：安全加速流量、请求数、Edge Functions 次数与 CPU 时间、Makers 用量单位（MU，云函数用）。

## 套餐内含额度（pages.edgeone.ai/pricing，12-21）
流量 200GB、请求 1000 万、Edge Functions 1000 万次、Edge Functions CPU 1000 万 ms；云函数 20 MU/万次，每月共享 14 万 MU；超出后按小时后付费（单价页面未列）。

## 近 30 天用量（控制台截图）与超额倍数
| 项 | 用量 | 内含 | 倍数 |
|---|---|---|---|
| 请求 | 6826 万 | 1000 万 | 6.8× |
| 流量 | 1.27 TB | 200 GB | 6.4× |
| Edge Functions 次数 | 6655 万 | 1000 万 | 6.7× |
| Edge Functions CPU | 10.31 亿 ms | 1000 万 ms | 103× |
| Cloud Functions | 2857 万次 ≈ 5.7 万 MU | 共享 14 万 MU | 未超 |

Edge Functions CPU 倍数最大。账单合计 57.49 美元（含套餐费）；API 密钥无账单读权限，分项金额需在控制台看。

## 原因（TEO 统计，UTC 日）
1. **12-18 前后第一波**：谷歌云 35.208.x.x 的 Linux Chrome/156，一天约 390 万次、53GB，抓首页、/about、/discuss、/zi、/read（全站 JS 都拉）。约 12-19 后基本停。
2. **12-19 起第二波（主因）**：`ExaSearchBot`（crawler.exa.ai，IP 198.15.137.0/24）渲染页面并反复拉全部 `_next/static` JS。近 7 天 1413 万次请求（占一半），12-21 一天 605 万次、约 110GB，仍在涨。
3. **日流量**（GB）：12-16 2.3 → 12-17 18.7 → 12-18 73.7 → 12-19 61.1 → 12-20 175.7 → 12-21（到 21 点）126.7。
4. **Edge Functions 近似每个请求计一次（12-22 查明原因）**：计费口径日次数（北京日）12-19 起 475 万 → 728 万 → 819 万，与每天请求数接近 1:1（含静态 JS）。原因：EdgeOne 的 Next 适配器把 `middleware.ssr.ts` 的 matcher 转成平台层触发规则（产物 `.edgeone/edge-functions/config.json` 的 `middleware.matcher`），**含正则或 has／missing 的项转不了，整个退成 `/:path*`**。我们 matcher 的末项（`/((?!api/|oauth/|…|_next/).*)` ＋ `missing host`）就是这样让每个请求，包括 `_next/static` 的 JS 和图片，都进一次边缘函数（平均 9 毫秒 CPU）。三种写法的构建对照：只留字面量项 → 平台 matcher 只剩这些字面量；字面量＋无 missing 的正则 → 仍是 `/:path*`；只留条目与阅读 → 只剩这两项。修法：matcher 只写字面量路径（旧域名对其他页面的跳转改交 EdgeOne 站点规则）。
5. **页面没被边缘缓存**：`/about` 等页是 `Cache-Control: public,max-age=0,must-revalidate`，实测 `EO-Cache-Status: Cache Miss`，每次都进函数现渲染。
6. robots.txt 12-08 禁了 GPTBot、ClaudeBot 等，漏了 Exa。

## 已做／待做
- 本 PR：robots.txt 禁 `ExaBot`／`ExaSearchBot`（君子协定，见效慢）。
- 待 Sheldon 点头：Pages 站点 WAF 自定义规则硬拦 Exa（UA＋IP 段，Deny；删规则即回滚）。安全策略 API 对该站点可读，自定义规则当前为空。
- 待做：Pages 站点用量日检与超额告警（现有 `edgeone-usage.yml` 只覆盖数据站与旧站点）；页面 HTML 加边缘缓存；削减 Edge Function 次数（与「阅读页与目录页慢」线程的中间件改动合并评估）；压 360KB 的 2859 号 chunk。
