import fs from 'node:fs';
import { ensureHome, ledgerPath } from './config.js';
import { dayKey } from './util.js';

export function append(entry) {
  ensureHome();
  const record = { ts: new Date().toISOString(), day: dayKey(), ...entry };
  fs.appendFileSync(ledgerPath(), `${JSON.stringify(record)}\n`, 'utf8');
  return record;
}

export function readAll() {
  let raw = '';
  try {
    raw = fs.readFileSync(ledgerPath(), 'utf8');
  } catch {
    return [];
  }
  const rows = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      /* 半行写入（进程被杀）直接跳过，不让账本整体不可读 */
    }
  }
  return rows;
}

/** 过滤出最近 days 天的记录；days=0 表示只看今天 */
export function recent(days = 7, rows = readAll()) {
  const cutoff = new Date();
  cutoff.setHours(0, 0, 0, 0);
  cutoff.setDate(cutoff.getDate() - Math.max(0, days - 1));
  return rows.filter((r) => new Date(r.ts) >= cutoff);
}

export function aggregate(rows) {
  const summary = {
    calls: 0,
    blocked: 0,
    input: 0,
    output: 0,
    usd: 0,
    estimated: 0,
    byModel: new Map(),
    byDay: new Map(),
    byTool: new Map(),
    blockedReasons: new Map(),
    priciest: null,
  };

  for (const row of rows) {
    const model = row.model || 'unknown';
    const bucket = summary.byModel.get(model) || { calls: 0, input: 0, output: 0, usd: 0, blocked: 0 };
    const dayBucket = summary.byDay.get(row.day) || { calls: 0, usd: 0, blocked: 0 };

    if (row.blocked) {
      summary.blocked += 1;
      bucket.blocked += 1;
      dayBucket.blocked += 1;
      const reason = row.reason || 'blocked';
      summary.blockedReasons.set(reason, (summary.blockedReasons.get(reason) || 0) + 1);
      summary.byModel.set(model, bucket);
      summary.byDay.set(row.day, dayBucket);
      continue;
    }

    summary.calls += 1;
    summary.input += row.input || 0;
    summary.output += row.output || 0;
    summary.usd += row.costUsd || 0;
    if (row.estimated) summary.estimated += 1;

    bucket.calls += 1;
    bucket.input += row.input || 0;
    bucket.output += row.output || 0;
    bucket.usd += row.costUsd || 0;
    dayBucket.calls += 1;
    dayBucket.usd += row.costUsd || 0;

    summary.byModel.set(model, bucket);
    summary.byDay.set(row.day, dayBucket);

    if (row.tool) {
      summary.byTool.set(row.tool, (summary.byTool.get(row.tool) || 0) + 1);
    }
    if (!summary.priciest || (row.costUsd || 0) > summary.priciest.costUsd) {
      summary.priciest = row;
    }
  }

  summary.avgCostUsd = summary.calls ? summary.usd / summary.calls : 0;
  summary.savedUsd = summary.avgCostUsd * summary.blocked;
  return summary;
}
