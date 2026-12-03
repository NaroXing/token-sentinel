/**
 * 模型价格表：美元 / 百万 tokens（输入, 输出）
 * 数据为 2026-11 手工整理，厂商随时调价 —— 请以官方价目为准。
 * 你可以在 ~/.token-sentinel/config.json 的 "pricing" 字段里覆盖任意模型：
 *   { "pricing": { "my-model": { "input": 0.5, "output": 1.5 } } }
 */
export const DEFAULT_PRICING = {
  'gpt-4o-mini': { input: 0.15, output: 0.6 },
  'gpt-4o': { input: 2.5, output: 10 },
  'gpt-4.1-mini': { input: 0.4, output: 1.6 },
  'gpt-4.1': { input: 2, output: 8 },
  'o4-mini': { input: 1.1, output: 4.4 },
  o3: { input: 2, output: 8 },
  'claude-3-5-haiku': { input: 0.8, output: 4 },
  'claude-sonnet-4': { input: 3, output: 15 },
  'claude-opus-4': { input: 15, output: 75 },
  'deepseek-chat': { input: 0.27, output: 1.1 },
  'deepseek-reasoner': { input: 0.55, output: 2.19 },
  'qwen-max': { input: 1.6, output: 6.4 },
  'qwen-plus': { input: 0.4, output: 1.2 },
  'doubao-pro-32k': { input: 0.11, output: 0.28 },
  'glm-4-plus': { input: 0.7, output: 0.7 },
  'gemini-2.5-pro': { input: 1.25, output: 10 },
};

const UNKNOWN = { input: 1, output: 3 };

/** 先精确匹配，再按最长前缀匹配（这样 gpt-4o-2024-08-06 能命中 gpt-4o-mini 之外的 gpt-4o） */
export function resolvePrice(model, overrides = {}) {
  const table = { ...DEFAULT_PRICING, ...overrides };
  const name = String(model || '').toLowerCase();
  if (table[name]) return { ...table[name], matched: name };
  const keys = Object.keys(table).sort((a, b) => b.length - a.length);
  const hit = keys.find((k) => name.startsWith(k.toLowerCase()));
  if (hit) return { ...table[hit], matched: hit };
  return { ...UNKNOWN, matched: null };
}

export function costOf(model, usage, { overrides = {}, fx = 7.2 } = {}) {
  const price = resolvePrice(model, overrides);
  const input = Number(usage?.input) || 0;
  const output = Number(usage?.output) || 0;
  const usd = (input / 1e6) * price.input + (output / 1e6) * price.output;
  return { usd, cny: usd * fx, known: Boolean(price.matched) };
}
