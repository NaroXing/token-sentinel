import crypto from 'node:crypto';

/** JSON 稳定序列化：保证同样的对象永远得到同样的字符串，用于判断"同一个工具调用" */
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

export function sha1(input) {
  return crypto.createHash('sha1').update(input).digest('hex');
}

/** 没有 usage 时的兜底估算：中日韩字符约 1 字 = 1 token，其余约 4 字符 = 1 token */
export function estimateTokens(text) {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (const ch of String(text)) {
    if (/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(ch)) cjk += 1;
    else other += 1;
  }
  return Math.ceil(cjk + other / 4);
}

/** 终端中文对齐用：CJK 字符占两格 */
export function displayWidth(str) {
  let width = 0;
  for (const ch of String(str)) {
    width += /[\u1100-\u115f\u2e80-\ua4cf\ua960-\ua97f\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/.test(ch) ? 2 : 1;
  }
  return width;
}

export function padEndWide(str, width) {
  const gap = width - displayWidth(str);
  return gap > 0 ? str + ' '.repeat(gap) : str;
}

export function padStartWide(str, width) {
  const gap = width - displayWidth(str);
  return gap > 0 ? ' '.repeat(gap) + str : str;
}

export function money(usd, fx = 7.2) {
  const cny = usd * fx;
  if (cny >= 100) return `¥${cny.toFixed(0)}`;
  if (cny >= 1) return `¥${cny.toFixed(2)}`;
  return `¥${cny.toFixed(3)}`;
}

export function compactNumber(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(n);
}

export function timestamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`;
}

export function dayKey(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
}

export const color = {
  dim: (s) => (process.env.NO_COLOR ? s : `\u001b[2m${s}\u001b[0m`),
  green: (s) => (process.env.NO_COLOR ? s : `\u001b[32m${s}\u001b[0m`),
  yellow: (s) => (process.env.NO_COLOR ? s : `\u001b[33m${s}\u001b[0m`),
  red: (s) => (process.env.NO_COLOR ? s : `\u001b[31m${s}\u001b[0m`),
  cyan: (s) => (process.env.NO_COLOR ? s : `\u001b[36m${s}\u001b[0m`),
  bold: (s) => (process.env.NO_COLOR ? s : `\u001b[1m${s}\u001b[0m`),
};
