/**
 * cos-domain.mjs — 数据发布的 COS 上传走哪个域名。
 *
 * 2026-12-22：GitHub 美国机器往上海 COS「标准域名」上传（PUT）被严重限速（读、删正常）：同一时刻实测，
 * 30KB 小文件并发 1 时单个 3.8 秒、并发 8 时 14 秒、并发 32 时 55 秒（吞吐钉在约 0.5 个文件/秒，并发再多也只是排队），
 * 1MB 单个 206 秒；而走全球加速域名（桶 12-20 已开）并发 8 的 24 个文件 5 秒传完、单个 1.4 秒。
 * 快路径因此 14:31Z、14:33Z 两趟都在「单个请求 300 秒没返回」上失败，1095 项只传出 27 项。
 * （12-20 量过的结论正好相反：当时加速域名上传慢三倍——上传方向的跨境链路状况会变，所以做成开关，别写死。）
 *
 * 用法：环境变量 COS_UPLOAD_ACCELERATE=1 时，COS 客户端用 `<桶>.cos.accelerate.myqcloud.com`；没设就是 SDK 默认的标准域名。
 * 只给「数据发布」的上传客户端用；网站读数据（data.openguji.com 回源）不受影响。要退回就把 workflow 里这个变量删掉。
 * 加速域名的上传按跨境加速流量计费（约 1.25 元/GB），数据发布每次只传增量，量很小。
 */
export function cosUploadClientOptions(env = process.env, bucket = env.COS_BUCKET) {
    if (env.COS_UPLOAD_ACCELERATE !== '1') return {};
    if (!bucket) return {};
    return { Domain: `${bucket}.cos.accelerate.myqcloud.com` };
}
