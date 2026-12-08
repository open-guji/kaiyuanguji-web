# COS 桶根目录的手放文件

`robots.txt`：data.openguji.com 的爬虫规则（2026-12-08 手工上传到桶根 `robots.txt`，Cache-Control 1 天）。
只放搜索引擎，其余不抓，省 COS 读请求与回源流量。改了这里要手工重传并清 `https://data.openguji.com/robots.txt` 缓存。
