/**
 * 条目详情页用的 transport：藏掉 getTextManifest／getTextIndex。
 *
 * book-index-ui 的 BookDetailLayout 对有文本的条目会在浏览器里取 manifest＋默认版本 index.json 来画「回目网格」；
 * 这两个方法缺失时它不取、不画（见其 Re 回调）。大书（四库总目、全唐文）的目录几百 KB 到几 MB，画出来也没人看，
 * 每次打开详情页还白花两次请求。12-13 Sheldon：元数据页不再显示目录。
 * 阅读页另用 getTransport 的原实例，目录照常。
 */
const HIDDEN = new Set<PropertyKey>(['getTextManifest', 'getTextIndex']);

export function withoutTextToc<T extends object>(transport: T): T {
    return new Proxy(transport, {
        get(target, prop) {
            if (HIDDEN.has(prop)) return undefined;
            const v = Reflect.get(target, prop, target);
            return typeof v === 'function' ? v.bind(target) : v;
        },
        has(target, prop) {
            return HIDDEN.has(prop) ? false : Reflect.has(target, prop);
        },
    });
}
