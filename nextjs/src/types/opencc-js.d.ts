// opencc-js 没带类型声明；只声明用到的子路径（服务端繁简转换，lib/server/simplify.ts）
declare module 'opencc-js/t2cn' {
    export function Converter(options: { from: string; to: string }): (text: string) => string;
}

// 界面文字简→繁（lib/ui-hant，只在选了繁体时动态加载）
declare module 'opencc-js/cn2t' {
    export function Converter(options: { from: string; to: string }): (text: string) => string;
}
