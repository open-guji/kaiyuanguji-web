'use client';

import { useCallback, useEffect, useMemo } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import LayoutWrapper from '@/components/layout/LayoutWrapper';
import { getTransport } from '@/lib/transport';
import { withoutTextToc } from '@/lib/detail-transport';
import { isLocalMode } from '@/lib/constants';
import { COS_BASE } from '@/lib/cos-storage';
import { CANONICAL_HOST } from '@/lib/site-hosts';
import {
    BookDetailLayout,
    type ExtraTab,
    type SourceLinkContext,
    type ReadLinkContext,
    type IndexEntry,
    type IndexDetailData,
} from 'book-index-ui';
import { useSource } from '@/components/common/SourceContext';
import BidLink from './BidLink';
import BookGaps from './BookGaps';
import CitationBar from './CitationBar';
import DigitalizationView from './DigitalizationView';
import RailSearch from './RailSearch';
import TenureList, { tenureModeOf } from './TenureList';
import { readerPath } from '@/lib/reader-route';
import { legacyChapter } from '@/lib/legacy-reader';
import { buildSourceLinks } from '@/lib/repo-source';
import { detailUrl } from '@/lib/item-query';
import { entryHref, parseItemId } from '@/lib/item-id';
import type { DigitalAssets } from '@/types';
import { useSiteT } from '@/i18n/use-site-t';
import { metaRecordType } from '@/lib/meta';
import { useCardEditApi } from './CardEdit';
import { defaultReadTarget, readTextsOf } from '@/lib/read-texts';

interface BookDetailContentProps {
    id: string;
    /**
     * 服务端（/item/[id]）已取好的条目 JSON，作为详情首屏种子，主条目不再重取。
     * 服务端已处理过升格／被并跳转，所以带了种子就不再跑下面的客户端重定向探测。
     */
    initialDetail?: Record<string, unknown>;
}

/** 详情数据 + 网站特有字段 */
type DetailWithAssets = IndexDetailData & {
    digital_assets?: DigitalAssets;
};

/** 本地模式下注入数字化资源信息（仅 has_digitalization: true 的条目） */
function enrichDigitalAssets(id: string, entry: IndexEntry, detail: DetailWithAssets): void {
    if (typeof window === 'undefined' || !isLocalMode) return;
    if (!(detail as unknown as Record<string, unknown>).has_digitalization) return;

    const pathParts = (entry.path || '').split('/');
    pathParts.pop();
    const baseDir = pathParts.join('/');
    const assetPath = baseDir ? `${baseDir}/${id}` : id;
    const basePath = `/local-data/${assetPath}`;

    detail.digital_assets = {
        image_manifest_url: `${basePath}/images/image_manifest.json`,
        tex_files: ['ce01.tex'],
    };
}

/**
 * localhost 下走正式站 feedback API（开发联调用），否则同源。
 * 用规范域名：旧域名 www.kaiyuanguji.com 的 /api/* 在国内一律 404（GUJI-706）。
 */
function resolveFeedbackUrl(): string {
    if (typeof window !== 'undefined' && window.location.hostname === 'localhost') {
        return `https://${CANONICAL_HOST}/api/feedback`;
    }
    return '/api/feedback';
}

export default function BookDetailContent({ id, initialDetail }: BookDetailContentProps) {
    const { source } = useSource();
    const router = useRouter();
    const searchParams = useSearchParams();
    const pathname = usePathname();
    const t = useSiteT();

    const transport = useMemo(() => getTransport(source), [source]);
    // 元数据页不显示目录（回目网格）：藏掉取目录的两个方法，详情页也不再白取 manifest＋index.json
    const detailTransport = useMemo(() => withoutTextToc(transport), [transport]);
    // 提要卡原位编辑：只对正式库的作品／版本／丛编开放（人物、草稿库首期不收纠错）
    const cardEditApi = useCardEditApi(id, typeof initialDetail?.title === 'string' ? initialDetail.title : '');
    const mrt = metaRecordType(id);
    const cardEdit = mrt && !mrt.draft && (mrt.type === 'work' || mrt.type === 'book' || mrt.type === 'collection') ? cardEditApi : undefined;

    // Draft → Production 重定向逻辑
    //   - 默认行为：若当前 id 是已升格的 draft，自动 replace 到 production id，
    //     同时把原 draft id 写到 ?redirected_from=...，给 banner 用。
    //   - 用户在 banner 上点「返回草稿」会跳到 ?id=<draft>&no_redirect=true，
    //     此时跳过自动 redirect，让用户看 tombstone 内容。
    const seeded = !!initialDetail;
    const noRedirect = searchParams.get('no_redirect') === 'true';
    const redirectedFrom = searchParams.get('redirected_from');

    useEffect(() => {
        if (noRedirect || seeded) return;
        let cancelled = false;
        if (!transport.getEntry) return;
        transport.getEntry(id).then((entry) => {
            if (cancelled || !entry) return;
            const entryRedirectedFrom = (entry as { redirected_from?: string }).redirected_from;
            if (entryRedirectedFrom && entry.id && entry.id !== id) {
                const params = new URLSearchParams(searchParams.toString());
                params.set('redirected_from', id);  // 当前 id 就是被升级的 draft id
                router.replace(detailUrl(pathname, entry.id, params), { scroll: false });
            }
        }).catch(() => { /* 静默：详情正常加载会自己报错 */ });
        return () => { cancelled = true; };
    }, [id, transport, router, pathname, searchParams, noRedirect, seeded]);

    // 与 cos-storage 的 getItem 同一处理：Entity 的 primary_name 同步成 title
    const seedDetail = useMemo(() => {
        if (!initialDetail) return undefined;
        const d = { ...initialDetail };
        if (d.type === 'entity' && !d.title && d.primary_name) d.title = d.primary_name;
        return d as unknown as IndexDetailData;
    }, [initialDetail]);

    const handleReturnToDraft = useCallback(() => {
        if (!redirectedFrom) return;
        const params = new URLSearchParams(searchParams.toString());
        params.set('id', redirectedFrom);
        params.delete('redirected_from');
        params.set('no_redirect', 'true');
        router.push(`/book-index?${params.toString()}`, { scroll: false });
    }, [redirectedFrom, router, searchParams]);

    const activeTab = searchParams.get('tab') || 'basic';
    const initialPage = parseInt(searchParams.get('page') || '1') || 1;
    const lineageMode = (searchParams.get('mode') === 'graph' ? 'graph' : 'list') as 'list' | 'graph';
    const lineageCollection = searchParams.get('collection') || undefined;
    const activeJuan = searchParams.get('juan');

    // ── URL 同步 ──
    const updateParams = useCallback((updater: (params: URLSearchParams) => void, replace = false) => {
        const params = new URLSearchParams(searchParams.toString());
        updater(params);
        const url = detailUrl(pathname, id, params);
        if (replace) router.replace(url, { scroll: false });
        else router.push(url, { scroll: false });
    }, [router, pathname, searchParams, id]);

    const handleTabChange = useCallback((tab: string) => {
        updateParams((p) => {
            p.set('tab', tab);
            if (tab !== 'collated' && tab !== 'fulltext') {
                p.delete('juan');
            }
            if (tab === 'basic') {
                p.delete('page');
            }
            if (tab !== 'lineage') {
                p.delete('mode');
                p.delete('collection');
            }
        });
    }, [updateParams]);

    const handleJuanChange = useCallback((juan: string | null) => {
        updateParams((p) => {
            if (juan) p.set('juan', juan);
            else p.delete('juan');
            const cur = p.get('tab');
            if (cur !== 'collated' && cur !== 'fulltext') {
                p.set('tab', 'collated');
            }
        }, true);
    }, [updateParams]);

    const handleLineageModeChange = useCallback((mode: 'list' | 'graph') => {
        updateParams((p) => {
            if (mode === 'graph') p.set('mode', 'graph');
            else p.delete('mode');
            p.set('tab', 'lineage');
        }, true);
    }, [updateParams]);

    const handleLineageCollectionChange = useCallback((key: string) => {
        updateParams((p) => {
            if (key) p.set('collection', key);
            else p.delete('collection');
            p.set('tab', 'lineage');
        }, true);
    }, [updateParams]);

    const handleNavigate = useCallback((targetId: string) => {
        if (typeof window !== 'undefined') {
            window.location.href = entryHref(targetId);
        }
    }, []);

    const handleBack = useCallback(() => {
        router.push('/index');
    }, [router]);

    // ── 源文件链接解析 ──
    const getSourceLink = useCallback((ctx: SourceLinkContext) => {
        const links = buildSourceLinks(ctx.entry);
        if (ctx.activeTab === 'basic' || ctx.activeTab === 'emendated') return links.basic;
        if (ctx.activeTab === 'lineage') return links.lineage;
        if (ctx.activeTab.startsWith('catalog:')) {
            const rid = ctx.activeTab.slice('catalog:'.length);
            if (rid === 'loading') return null;
            return links.catalog(rid);
        }
        return null;
    }, []);

    // ── 「阅读全文」主按钮 → 阅读页（地址约定见 lib/reader-route.ts，新结构路径式 URL，overview#307） ──
    // 条目 JSON 由打包注入 text_count（有几份可读文本，见 scripts/bundle-data.mjs）：没有就不出按钮。
    // bim 0.30 起 BookDetailLayout 也只看 text_count（ctx.kind 仅为 'text' | null），版本页回目网格由 manifest＋默认版本目录取。
    // 版本页回目网格的每一回（ctx.juan，章文件名去扩展名）直接打开那一章。
    const readLink = useCallback((ctx: ReadLinkContext) => {
        // 作品下各条目都有文本时（read_texts，打包算好，自建本在前）：入口默认去第一份，章号是别的条目的不带过去
        // （只对作品：某个版本自己的页面，入口仍是它自己的文本）
        const target = parseItemId(id)?.type === 'work' ? defaultReadTarget(id, readTextsOf(ctx.detail)) : null;
        if (target) return target;
        const textCount = (ctx.detail as { text_count?: number } | undefined)?.text_count;
        if (!(typeof textCount === 'number' && textCount > 0)) return null;
        return readerPath(id, { chapter: legacyChapter(ctx.juan) });
    }, [id]);

    // ── 数字化 tab（kyg 特有，via extraTabs slot） ──
    const extraTabs: ExtraTab[] = useMemo(() => [
        {
            key: 'digital',
            label: t('bookIndex.detail.digitalTab'),
            shouldShow: (detail) => !!(detail as DetailWithAssets).digital_assets,
            position: 'before-feedback',
            render: ({ detail }) => {
                const assets = (detail as DetailWithAssets).digital_assets;
                if (!assets) return null;
                return (
                    <div className="px-4 pb-8">
                        <DigitalizationView id={id} assets={assets} initialPage={initialPage} />
                    </div>
                );
            },
        },
        // 官职页「历任者」／地名页「历任长官」：数据是 build 派生的任官反查（_holders／_officials），没有就不出标签
        {
            key: 'holders',
            label: t('bookIndex.detail.holdersTab'),
            shouldShow: (detail) => tenureModeOf(detail) === 'holders',
            position: 'before-feedback',
            render: ({ detail }) => <TenureList detail={detail} />,
        },
        {
            key: 'officials',
            label: t('bookIndex.detail.officialsTab'),
            shouldShow: (detail) => tenureModeOf(detail) === 'officials',
            position: 'before-feedback',
            render: ({ detail }) => <TenureList detail={detail} />,
        },
    ], [id, initialPage, t]);

    /*
     * 2026-09 版式重构：详情页改为文档流滚动，不再是「固定高度 + 内部滚动」。
     * 旧代码在这里算 calc(100vh - …) 传给 BookDetailLayout，于是史記
     * 4914px 的内容被塞进 836px 的窗口，滚动条出现在页面中央，浏览器原生的
     * 滚动位置记忆、Ctrl+F、锚点跳转全部失效。现在整页随文档流滚动，
     * 版本信息（原 CitationBar）作为 footerExtra 并入页脚一行。
     */

    return (
        <LayoutWrapper hideFooter convertText={false}>
            {redirectedFrom && (
                <div
                    role="status"
                    style={{ height: '2rem' }}
                    className="bg-amber-50 border-b border-amber-200 px-4 flex items-center justify-center gap-3 text-xs"
                >
                    <span className="text-amber-800">
                        {t('bookIndex.detail.redirectedBefore')}<code className="font-mono text-amber-700">{redirectedFrom}</code>{t('bookIndex.detail.redirectedAfter')}
                    </span>
                    <button
                        type="button"
                        onClick={handleReturnToDraft}
                        className="text-amber-700 hover:text-amber-900 underline underline-offset-2"
                    >
                        {t('bookIndex.detail.returnToDraft')}
                    </button>
                </div>
            )}
            <BookDetailLayout
                id={id}
                transport={detailTransport}
                initialDetail={seedDetail}
                cardEdit={cardEdit}
                activeTab={activeTab}
                onTabChange={handleTabChange}
                activeJuan={activeJuan}
                onJuanChange={handleJuanChange}
                lineageMode={lineageMode}
                onLineageModeChange={handleLineageModeChange}
                lineageCollection={lineageCollection}
                onLineageCollectionChange={handleLineageCollectionChange}
                initialPage={initialPage}
                onNavigate={handleNavigate}
                onBack={handleBack}
                backLabel={t('bookIndex.detail.backToIndex')}
                renderLink={(linkId, label, ctx) => (
                    // 表格/chip 里（ctx.dense）不显示类型图标：整列同类型时，
                    // 每行前面挂一个一模一样的小图标只是噪音
                    <BidLink id={linkId} showIcon={!ctx?.dense}>{label}</BidLink>
                )}
                enrichDetail={(entry, detail) => enrichDigitalAssets(id, entry, detail as DetailWithAssets)}
                getSourceLink={getSourceLink}
                readLink={readLink}
                railTop={<RailSearch />}
                /* 「数字化」在三栏版里出现在左栏「更多」 */
                extraTabs={extraTabs}
                feedbackApiUrl={resolveFeedbackUrl}
                /* 印影图资源根（GUJI-544）：与数据同域同前缀，staging 构建的 COS_BASE 带 /staging，自然落到 staging/asset/；本地模式无 COS_BASE 则不出图 */
                assetBase={COS_BASE ? `${COS_BASE}/asset/` : undefined}
                footerExtra={
                    <>
                        <CitationBar id={id} transport={transport} redirectedFrom={redirectedFrom} />
                        <BookGaps id={id} transport={transport} />
                    </>
                }
                /* 繁简切换在全站顶栏（9-30 反馈，overview#322）：页内顶部不再放繁简与 GitHub 图标；
                   数据来源链接在页脚右侧（组件库「数据与许可」）。book-index-ui 0.30.0 起 */
                hideHeaderControls
            />
        </LayoutWrapper>
    );
}
