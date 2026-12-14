/**
 * 界面文字的繁体显示：选了「繁」时，把页面里手写的简体界面文字（没走 i18n 字典的）当场转成繁体。
 *
 * 为什么在 DOM 上做：字典（i18n/messages）只覆盖登记过的文案，讨论区、字典页等页面里还有大量手写简体；
 * 一处接入（LayoutWrapper）全站生效，页面不必各自带繁简逻辑。
 *
 * 只转「界面文字」，不转数据：存储文本绝不做简→繁（会把「于云余后」等本字改错，见 to-simplified-core）。
 * 数据（书名、帖子正文、字典里的字形……）所在元素加 data-no-convert（或 translate="no"）即整棵跳过；
 * 已由组件库 useConvert 处理的页面，LayoutWrapper 传 convertText={false} 整页关掉。
 *
 * opencc-js 的 cn2t 只在选繁体时动态加载，简体用户一个字节也不下。
 * 回到简体时按记下的原文还原。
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
    converter ??= import('opencc-js/cn2t').then(({ Converter }) => Converter({ from: 'cn', to: 't' }));
    return converter;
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
 * zh-Hant：转换现有与之后新增、改动的文字；zh-Hans：还原并不再监听。
 */
export function applyUiLocale(root: Element, locale: SiteLocale): () => void {
    if (locale !== 'zh-Hant') return () => {};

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
