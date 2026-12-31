import type { Metadata, Viewport } from "next";
import { Suspense } from "react";
import "book-index-ui/tokens.css"; // 变量默认值；须在 globals.css 之前
import "book-index-ui/palette.css"; // 调色板＋由它推出的语义变量；globals.css 只覆盖 --bim-palette-*（品牌色）
import "./globals.css";
import "./zi-fonts.css";
import { SITE_NAME, SITE_DESCRIPTION, SITE_URL, IS_STAGING } from "@/lib/constants";
import { SourceProvider } from "@/components/common/SourceContext";
import ErrorMonitor from "@/components/common/ErrorMonitor";
import NavRetryWorker from "@/components/common/NavRetryWorker";
import AwardToast from "@/components/common/AwardToast";
import Analytics from "@/components/common/Analytics";
import StagingBadge from "@/components/layout/StagingBadge";
import MovedBanner from "@/components/layout/MovedBanner";
import { CN_MODE_INIT_SCRIPT } from "@/lib/cn-mode";
import { DEFAULT_THEME, DEFAULT_LAYOUT, THEME_COLOR, THEME_INIT_SCRIPT } from "@/lib/theme";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: SITE_NAME,
    template: `%s - ${SITE_NAME}`,
  },
  description: SITE_DESCRIPTION,
  icons: {
    icon: "/images/favicon-32.png",
    apple: "/images/apple-touch-icon-180.png",
  },
  keywords: ["古籍", "数字化", "开源", "传统文化", "古籍数字化"],
  authors: [{ name: SITE_NAME }],
  alternates: {
    canonical: "/",
  },
  // 站长平台归属验证（overview#275／#290）：百度搜索资源平台 HTML 标签验证，只是一条公开的 meta，不是凭证
  verification: {
    other: { "baidu-site-verification": "codeva-vDYWNW13nd" },
  },
  openGraph: {
    title: SITE_NAME,
    description: SITE_DESCRIPTION,
    url: SITE_URL,
    siteName: SITE_NAME,
    images: [
      {
        url: "/images/og-image.png",
        width: 1200,
        height: 630,
        alt: SITE_NAME,
      },
    ],
    type: "website",
    locale: "zh_CN",
  },
  twitter: {
    card: "summary_large_image",
    title: SITE_NAME,
    description: SITE_DESCRIPTION,
    images: ["/images/og-image.png"],
  },
};

/** theme-color 随主题变：SSR 默认靛青，AppearancePicker／防闪脚本按主题改 content */
export const viewport: Viewport = { themeColor: THEME_COLOR[DEFAULT_THEME] };

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // 静态导出环境下不能在 Server Component 中使用 cookies()
  return (
    <html lang="zh-CN" data-theme={DEFAULT_THEME} data-layout={DEFAULT_LAYOUT} suppressHydrationWarning>
      <head>
        {/* 国内模式（调试，?cn=1）：必须是第一个脚本，CSP 只管它之后发起的加载；平时不带参数时什么也不做 */}
        <script dangerouslySetInnerHTML={{ __html: CN_MODE_INIT_SCRIPT }} />
        {/* 外观防闪：首帧前按 localStorage 设 <html data-theme／data-layout>；没存过或读不了就是默认（靛青＋疏朗） */}
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        {/* 线上前端版本的唯一可查证来源。运维排查（「线上到底是不是新版？」）
            和 e2e 前置条件都读它；由 next.config.ts 从 node_modules 实际解析
            到的 book-index-ui 版本注入，不是 package.json 里的 ^ 区间。 */}
        <meta name="bim-ui-version" content={process.env.NEXT_PUBLIC_BIM_UI_VERSION ?? ''} />
        {/* T1 测试站：不被搜索引擎收录（robots.txt 全禁是另一道闸，见 app/robots.ts） */}
        {IS_STAGING && <meta name="robots" content="noindex" />}
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              "@context": "https://schema.org",
              "@type": "WebSite",
              name: SITE_NAME,
              alternateName: ["开源古籍", "kaiyuanguji"],
              url: SITE_URL,
            }),
          }}
        />
      </head>
      <body className="antialiased">
        <MovedBanner />
        <StagingBadge />
        <ErrorMonitor />
        <NavRetryWorker />
        <AwardToast />
        <Suspense fallback={null}>
          <Analytics />
        </Suspense>
        <SourceProvider>
          {children}
        </SourceProvider>
      </body>
    </html>
  );
}
