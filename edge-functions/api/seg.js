// 审阅卡「调整切分」的票字段 seg/1 校验（Sheldon 12-29，设计 docs/审阅卡切分调整-设计.md 第二节）。
//
// 规则与网页 nextjs/src/components/proof/segedit/shape.ts（validateShape）、Worker guji-workspace-data worker/src/service/segadjust.ts
// 是同一套，改一处要三处一起改：
//   · 形状＝上折线 top＋下折线 bottom（都从左到右、x 严格递增、相邻差 ≥1），各 2–24 点；左右边是连两线首、尾端点的直线；
//   · 两线首（尾）端点 x 差 ≤2（左右边近似竖直），宽 ≥4；上线处处在下线之上 ≥4px；
//   · 点在 [0,W]×[0,H] 内，外接框面积 ≤ 整页 1/4；
//   · space 只认 page_px@top-left（同 cord，canvas 像素、左上原点）；wh＝[W,H] 正数；mode simple｜fine；from cut｜box｜cutbox｜est；
//     cells_sha 可选（≤200 字、无控制字符）；orig＝起改形状（同样的写法，只查形状，不查与现形状的关系）。
// 合法返回 { value }（只留这些键，坐标原样），不合法返回 { error }。没带（undefined／null）返回 {}。

export const SEG_MAX_PTS = 24;
export const SEG_MIN_GAP = 4;
export const SEG_SIDE_TOL = 2;
export const SEG_MIN_WIDTH = 4;
const MODES = ['simple', 'fine'];
const FROMS = ['cut', 'box', 'cutbox', 'est'];

function okLine(l) {
  if (!Array.isArray(l) || l.length < 2 || l.length > SEG_MAX_PTS) return false;
  for (let i = 0; i < l.length; i++) {
    const p = l[i];
    if (!Array.isArray(p) || p.length !== 2 || !p.every((v) => typeof v === 'number' && Number.isFinite(v))) return false;
    if (i > 0 && !(p[0] - l[i - 1][0] >= 1)) return false;
  }
  return true;
}

function yAt(line, x) {
  if (x <= line[0][0]) return line[0][1];
  for (let i = 1; i < line.length; i++) {
    const [xa, ya] = line[i - 1];
    const [xb, yb] = line[i];
    if (x <= xb) return xb === xa ? yb : ya + ((yb - ya) * (x - xa)) / (xb - xa);
  }
  return line[line.length - 1][1];
}

/** 形状本身合法返回 null，否则返回原因（同 shape.ts validateShape） */
export function shapeError(s, wh) {
  if (!s || typeof s !== 'object') return '形状须为对象';
  if (!okLine(s.top)) return `上边须为 2–${SEG_MAX_PTS} 个点、从左到右`;
  if (!okLine(s.bottom)) return `下边须为 2–${SEG_MAX_PTS} 个点、从左到右`;
  const t = s.top, b = s.bottom;
  if (Math.abs(t[0][0] - b[0][0]) > SEG_SIDE_TOL || Math.abs(t[t.length - 1][0] - b[b.length - 1][0]) > SEG_SIDE_TOL) return '左右边须近似竖直（上下两线端点 x 要对齐）';
  const lo = Math.max(t[0][0], b[0][0]), hi = Math.min(t[t.length - 1][0], b[b.length - 1][0]);
  if (hi - lo < SEG_MIN_WIDTH) return '太窄';
  for (const x of [lo, hi, ...t.map((p) => p[0]), ...b.map((p) => p[0])]) {
    if (x >= lo && x <= hi && yAt(b, x) - yAt(t, x) < SEG_MIN_GAP) return '上边须在下边之上';
  }
  if (wh) {
    const [W, H] = wh;
    const pts = [...t, ...b];
    if (pts.some(([x, y]) => x < 0 || y < 0 || x > W || y > H)) return '点超出页面';
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    if ((Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys)) > (W * H) / 4) return '范围太大（超过整页四分之一）';
  }
  return null;
}

/** 票里的 seg → { value } | { error } | {}（没带）。choice＝ai_confirm_none（非字）不收 */
export function validateSeg(raw, choice) {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) return { error: 'seg 须为对象' };
  if (choice === 'ai_confirm_none') return { error: '非字不带切分调整（seg）' };
  if (raw.v !== 1) return { error: 'seg.v 须为 1' };
  if (raw.space !== 'page_px@top-left') return { error: 'seg.space 须为 page_px@top-left' };
  if (!MODES.includes(raw.mode)) return { error: 'seg.mode 无效' };
  if (!FROMS.includes(raw.from)) return { error: 'seg.from 无效' };
  const wh = raw.wh;
  if (!Array.isArray(wh) || wh.length !== 2 || !wh.every((v) => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 100000)) return { error: 'seg.wh 无效' };
  if (raw.cells_sha !== undefined && raw.cells_sha !== null && (typeof raw.cells_sha !== 'string' || raw.cells_sha.length > 200 || /[\u0000-\u001f\u007f]/.test(raw.cells_sha))) return { error: 'seg.cells_sha 无效' };
  const e = shapeError({ top: raw.top, bottom: raw.bottom }, wh);
  if (e) return { error: `seg：${e}` };
  const o = raw.orig;
  const eo = shapeError(o && typeof o === 'object' ? { top: o.top, bottom: o.bottom } : null, wh);
  if (eo) return { error: `seg.orig：${eo}` };
  return {
    value: {
      v: 1, mode: raw.mode, space: raw.space, wh: [wh[0], wh[1]],
      ...(raw.cells_sha ? { cells_sha: raw.cells_sha } : {}),
      from: raw.from, orig: { top: o.top, bottom: o.bottom }, top: raw.top, bottom: raw.bottom,
    },
  };
}
