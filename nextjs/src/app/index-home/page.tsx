// 「目录」（对外地址 /index）：原「元数据」页（/book-index）的新家，顶栏「目录」「元数据」合并后的唯一入口（12-11 Sheldon 定）。
// 物理路径不能叫 /index（Next 把它当成 /，构建报 client reference manifest 不存在），由免费站点缓存层规则（ops/edgeone-rules/apply.py）把 /index 回源路径改写到这里，地址栏不变。
// （#1188 合并后 verify 因一条 e2e 断言旧地址红了、没晋升正式站；e2e 已在 #1191 改好，这行注释用来重新触发一次部署。）
// 页面内容与检索结果都在 book-index 的客户端组件里；/book-index（无 id）由中间件 308 到 /index，带 id 的旧详情地址照旧。
export { default, generateMetadata } from '../book-index/page';
