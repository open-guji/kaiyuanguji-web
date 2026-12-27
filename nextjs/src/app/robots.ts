import { MetadataRoute } from 'next';
import { SITE_URL, IS_STAGING } from '@/lib/constants';

export const dynamic = 'force-static';

/** AI 训练／语料爬虫（12-08 用户定全禁）。AI 搜索和代读（OAI-SearchBot、ChatGPT-User、Claude-SearchBot、Claude-User、PerplexityBot 等）不在内：12-27 用户定可以抓普通页面，只是不许碰接口 */
const AI_TRAINING_BOTS = [
    'GPTBot', 'ClaudeBot', 'anthropic-ai', 'CCBot', 'Google-Extended', 'Applebot-Extended',
    'Amazonbot', 'meta-externalagent', 'FacebookBot', 'cohere-ai', 'cohere-training-data-crawler',
    'Diffbot', 'Omgilibot', 'omgili', 'ImagesiftBot', 'Timpibot', 'AI2Bot', 'Ai2Bot-Dolma', 'Reflectionbot',
    // 12-21：Exa 的搜索爬虫（渲染页面并反复拉全部 _next/static，12-19 起占 Pages 请求过半、日流量最高约 110GB，是 Makers 套餐费用暴涨主因）
    'ExaBot', 'ExaSearchBot',
    // 12-26 用户定：和 SERankingBacklinksBot 一起挡（合占付费 Pages 请求约一成），边缘另有按 UA 拦的规则（ops/edgeone_ip_block.py）
    'ElevenlabsCrawler',
];

export default function robots(): MetadataRoute.Robots {
    // T1 测试站：全站不许被抓、不发 sitemap（内容与正式站重复，收录了也没用）
    if (IS_STAGING) {
        return {
            rules: {
                userAgent: '*',
                disallow: '/',
            },
        };
    }
    return {
        rules: [
            { userAgent: '*', allow: '/', disallow: ['/private/', '/api/', '/oauth/'] },
            // 云函数额度（11-30 用尽）：纯 SEO／数据贩卖爬虫（不含任何搜索引擎：谷歌、百度、必应、搜狗、360、神马、花瓣、头条（Bytespider）一概放行）对开源古籍没有价值，却会逐条抓条目页，全部禁掉
            { userAgent: ['SemrushBot', 'AhrefsBot', 'MJ12bot', 'DotBot', 'BLEXBot', 'DataForSeoBot', 'SERankingBacklinksBot'], disallow: '/' },
            // 12-08 用户定：禁 AI 训练爬虫（逐条抓条目页，带出大量 COS 读）。Google-Extended／Applebot-Extended 只管训练用途，不影响搜索收录；
            // 搜索引擎（含 Bytespider，按上面口径算头条搜索）照旧放行，sitemap 保留。
            { userAgent: AI_TRAINING_BOTS, disallow: '/' },
        ],
        // 全栈构建的 /sitemap.xml 只列静态页，条目在 /sitemaps/* 分片里，由 sitemap-index.xml 汇总
        sitemap: process.env.KYG_RENDER_MODE === 'fullstack'
            ? `${SITE_URL}/sitemap-index.xml`
            : `${SITE_URL}/sitemap.xml`,
    };
}
