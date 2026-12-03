import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** 允许用 TS_HOME 覆盖数据目录，方便测试与演示时不污染真实账本 */
export function homeDir() {
  return process.env.TS_HOME || path.join(os.homedir(), '.token-sentinel');
}

export function configPath() {
  return path.join(homeDir(), 'config.json');
}

export function ledgerPath() {
  return path.join(homeDir(), 'ledger.jsonl');
}

export const DEFAULTS = {
  port: 8787,
  host: '127.0.0.1',
  upstream: 'https://api.openai.com/v1',
  /** 单个会话（本次进程启动以来）的预算上限，单位：元。超过后直接拦截，不再发往上游 */
  budgetCny: 10,
  /** 汇率，仅用于把美元价格换算成人民币展示 */
  fx: 7.2,
  /** 同一个工具调用（名称 + 参数完全一致）重复到多少次开始告警 */
  loopWarnAt: 4,
  /** 重复到多少次直接拦截 */
  loopBlockAt: 7,
  /** 只检查最近多少条消息里的工具调用 */
  loopScanMessages: 24,
  pricing: {},
};

export function loadConfig() {
  let fileConfig = {};
  try {
    fileConfig = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
  } catch {
    fileConfig = {};
  }
  return { ...DEFAULTS, ...fileConfig };
}

export function writeDefaultConfig(force = false) {
  const dir = homeDir();
  fs.mkdirSync(dir, { recursive: true });
  const file = configPath();
  if (fs.existsSync(file) && !force) return { file, created: false };
  fs.writeFileSync(file, `${JSON.stringify(DEFAULTS, null, 2)}\n`, 'utf8');
  return { file, created: true };
}

export function ensureHome() {
  fs.mkdirSync(homeDir(), { recursive: true });
}
