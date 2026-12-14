/**
 * 界面文字的繁简：站内固定文本（界面文字、标签、说明）一律按繁体写，选了「简」时用 opencc 转成简体
 * （2026-12-14 Sheldon 定：固定文本与元数据都用繁体录入，简体随时 opencc 转；用户输入、讨论内容不转）。
 *
 * 为什么在 DOM 上做：i18n 字典（i18n/messages）只覆盖登记过的文案，讨论区、字典页等页面里的固定文本直接写在组件里，
 * 一处接入（LayoutWrapper 的 convertText）就全页生效，页面不必各自带繁简逻辑。
 *
 * 只转「界面文字」，不转数据：帖子、回复、字典字形、IDS 等所在元素加 data-no-convert（或 translate="no"）整棵跳过；
 * 整段只有一个汉字的文本节点不转（字典的字头、字形按钮）。
 *
 * 转换走全站唯一入口 lib/server/simplify 的 toSimplified（t2cn＋异体字归一，转换前后等长），只在选简体时动态加载。
 * 回到繁体时按记下的原文还原。
 */
import type { SiteLocale } from '@/lib/site-locale';

export const NO_CONVERT_ATTR = 'data-no-convert';

const ATTRS = ['placeholder', 'title', 'aria-label'] as const;
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'CODE', 'PRE', 'NOSCRIPT']);

/** 至少两个汉字才转：整段只有一个字的文本节点几乎都是数据（字典里的字头、字形按钮），界面文字没有这么短的 */
const HAN2 = /[\u3400-\u9fff][^\u3400-\u9fff]*[\u3400-\u9fff]/;

type Convert = (text: string) => string;
let converter: Promise<Convert> | null = null;

function loadConverter(): Promise<Convert> {
    converter ??= import('@/lib/server/simplify').then((m) => m.toSimplified);
    return converter;
}

/** 一段繁体固定文本按偏好显示（document.title 这类不在 DOM 文本里的地方用）；简体下转，繁体原样 */
export async function localizeText(text: string, locale: SiteLocale): Promise<string> {
    return locale === 'zh-Hans' ? (await loadConverter())(text) : text;
}

function skipped(el: Element | null, root: Element): boolean {
    for (let cur = el; cur && cur !== root.parentElement; cur = cur.parentElement) {
        if (SKIP_TAGS.has(cur.tagName)) return true;
        if (cur.hasAttribute(NO_CONVERT_ATTR) || cur.getAttribute('translate') === 'no') return true;
        if ((cur as HTMLElement).isContentEditable) return true;
    }
    return false;
}

/**
 * 让 root 之下的界面文字跟随繁简偏好。返回清理函数。
 * zh-Hans：转换现有与之后新增、改动的文字；zh-Hant：原样（源文本就是繁体），不监听。
 */
export function applyUiLocale(root: Element, locale: SiteLocale): () => void {
    if (locale !== 'zh-Hans') return () => {};

    const texts = new WeakMap<Text, { orig: string; conv: string }>();
    const attrs = new WeakMap<Element, Map<string, { orig: string; conv: string }>>();
    const touchedTexts = new Set<Text>();
    const touchedEls = new Set<Element>();
    let cancelled = false;
    let observer: MutationObserver | null = null;

    const convertText = (node: Text, convert: Convert) => {
        const cur = node.nodeValue ?? '';
        const rec = texts.get(node);
        if (rec && rec.conv === cur) return; // 自己刚转过的
        if (!HAN2.test(cur) || skipped(node.parentElement, root)) return;
        const conv = convert(cur);
        if (conv === cur) return;
        texts.set(node, { orig: cur, conv });
        touchedTexts.add(node);
        node.nodeValue = conv;
    };

    const convertAttrs = (el: Element, convert: Convert) => {
        for (const name of ATTRS) {
            const cur = el.getAttribute(name);
            if (!cur || !HAN2.test(cur)) continue;
            const rec = attrs.get(el)?.get(name);
            if (rec && rec.conv === cur) continue;
            if (skipped(el, root)) return;
            const conv = convert(cur);
            if (conv === cur) continue;
            if (!attrs.has(el)) attrs.set(el, new Map());
            attrs.get(el)!.set(name, { orig: cur, conv });
            touchedEls.add(el);
            el.setAttribute(name, conv);
        }
    };

    const walk = (start: Node, convert: Convert) => {
        if (start.nodeType === Node.TEXT_NODE) return convertText(start as Text, convert);
        if (start.nodeType !== Node.ELEMENT_NODE) return;
        const w = document.createTreeWalker(start, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
        if (start instanceof Element) convertAttrs(start, convert);
        for (let n = w.nextNode(); n; n = w.nextNode()) {
            if (n.nodeType === Node.TEXT_NODE) convertText(n as Text, convert);
            else convertAttrs(n as Element, convert);
        }
    };

    void loadConverter().then((convert) => {
        if (cancelled) return;
        walk(root, convert);
        observer = new MutationObserver((records) => {
            for (const r of records) {
                if (r.type === 'characterData') convertText(r.target as Text, convert);
                else if (r.type === 'attributes') convertAttrs(r.target as Element, convert);
                else r.addedNodes.forEach((n) => walk(n, convert));
            }
        });
        observer.observe(root, {
            subtree: true, childList: true, characterData: true,
            attributes: true, attributeFilter: [...ATTRS],
        });
    });

    return () => {
        cancelled = true;
        observer?.disconnect();
        for (const node of touchedTexts) {
            const rec = texts.get(node);
            if (rec && node.nodeValue === rec.conv) node.nodeValue = rec.orig;
        }
        for (const el of touchedEls) {
            for (const [name, rec] of attrs.get(el) ?? []) {
                if (el.getAttribute(name) === rec.conv) el.setAttribute(name, rec.orig);
            }
        }
    };
}
