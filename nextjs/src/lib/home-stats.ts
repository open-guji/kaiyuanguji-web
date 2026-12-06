/**
 * 首页「我们在做的事」进度数字的折算：不足一万直接写整数，万以上折成「x.x 万」，亿以上折成「x.xx 亿」。
 * 返回字典键＋{n}，调用处 t(key, { n }) 得到繁简对应的文字，数字紧凑、一眼能读。
 */
export function compactCount(v: number): { key: 'home.stats.wan' | 'home.stats.yi' | null; n: string } {
  const n = Math.max(0, Math.floor(v));
  if (n >= 100_000_000) return { key: 'home.stats.yi', n: trim(n / 100_000_000, 2) };
  if (n >= 10_000) return { key: 'home.stats.wan', n: trim(n / 10_000, n >= 1_000_000 ? 0 : 1) };
  return { key: null, n: String(n) };
}

function trim(x: number, digits: number): string {
  return x.toFixed(digits).replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');
}
