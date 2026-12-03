import { aggregate, readAll, recent } from './ledger.js';
import { color, compactNumber, money, padEndWide, padStartWide } from './util.js';

function sortByCost(map) {
  return [...map.entries()].sort((a, b) => (b[1].usd || 0) - (a[1].usd || 0));
}

function sortByDay(map) {
  return [...map.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

export function buildReport({ days = 7, fx = 7.2, rows = null } = {}) {
  const source = rows ?? (days > 0 ? recent(days) : readAll());
  const summary = aggregate(source);
  const firstDay = source.length ? source[0].day : null;
  const lastDay = source.length ? source[source.length - 1].day : null;
  return { summary, rows: source, firstDay, lastDay, days, fx };
}

export function renderTerminal(report) {
  const { summary, firstDay, lastDay, days, fx } = report;
  const out = [];
  const range = firstDay ? `${firstDay} → ${lastDay}` : '暂无记录';
  out.push('');
  out.push(color.bold(`Token 哨兵 · 近 ${days} 天（${range}）`));
  out.push('');
  if (!summary.calls && !summary.blocked) {
    out.push(color.dim('  还没有任何调用记录。先启动 `token-sentinel`，把你的 base_url 指过来。'));
    out.push('');
    return out.join('\n');
  }

  const row = (label, value) => out.push(`  ${padEndWide(label, 10)}${value}`);
  row('调用', `${summary.calls} 次${summary.estimated ? color.dim(`（其中 ${summary.estimated} 次为估算值）`) : ''}`);
  row('输入', `${compactNumber(summary.input)} tokens`);
  row('输出', `${compactNumber(summary.output)} tokens`);
  row('花费', `${color.bold(money(summary.usd, fx))}  ${color.dim(`$${summary.usd.toFixed(4)}`)}`);
  if (summary.blocked) {
    row('拦截', color.red(`${summary.blocked} 次`) + color.dim(`，按均价估算省下约 ${money(summary.savedUsd, fx)}`));
  }
  out.push('');

  if (summary.byModel.size) {
    out.push(color.dim('  按模型'));
    const header = `  ${padEndWide('模型', 24)}${padStartWide('调用', 6)}${padStartWide('输入', 10)}${padStartWide('输出', 10)}${padStartWide('花费', 10)}`;
    out.push(color.dim(header));
    for (const [model, item] of sortByCost(summary.byModel)) {
      out.push(
        `  ${padEndWide(model.length > 23 ? `${model.slice(0, 22)}…` : model, 24)}` +
          `${padStartWide(String(item.calls), 6)}` +
          `${padStartWide(compactNumber(item.input), 10)}` +
          `${padStartWide(compactNumber(item.output), 10)}` +
          `${padStartWide(money(item.usd, fx), 10)}`,
      );
    }
    out.push('');
  }

  if (summary.byDay.size > 1) {
    out.push(color.dim('  按天'));
    for (const [day, item] of sortByDay(summary.byDay)) {
      const bar = '█'.repeat(Math.min(30, Math.max(1, Math.round((item.usd / (summary.usd || 1)) * 30))));
      out.push(`  ${day}  ${padStartWide(String(item.calls).padStart(4), 5)}  ${padStartWide(money(item.usd, fx), 9)}  ${color.dim(bar)}`);
    }
    out.push('');
  }

  if (summary.priciest) {
    const localTime = new Date(summary.priciest.ts).toLocaleTimeString('zh-CN', { hour12: false });
    out.push(
      `  ${color.dim('最贵一次')}  ${money(summary.priciest.costUsd || 0, fx)}  ` +
        `${summary.priciest.model}  ${color.dim(localTime)}`,
    );
    out.push('');
  }

  if (summary.blockedReasons.size) {
    out.push(color.dim('  拦截原因'));
    for (const [reason, count] of summary.blockedReasons) {
      const label = reason === 'tool_loop' ? '工具调用打转' : reason === 'budget' ? '超出预算' : reason;
      out.push(`  ${padEndWide(label, 14)}${count} 次`);
    }
    out.push('');
  }

  return out.join('\n');
}

export function renderMarkdown(report) {
  const { summary, firstDay, lastDay, days, fx } = report;
  const lines = [];
  lines.push(`# Token 哨兵账单（近 ${days} 天）`);
  lines.push('');
  lines.push(`统计区间：${firstDay || '-'} → ${lastDay || '-'}`);
  lines.push('');
  lines.push('| 指标 | 数值 |');
  lines.push('| --- | --- |');
  lines.push(`| 调用次数 | ${summary.calls} |`);
  lines.push(`| 输入 tokens | ${summary.input.toLocaleString('en-US')} |`);
  lines.push(`| 输出 tokens | ${summary.output.toLocaleString('en-US')} |`);
  lines.push(`| 花费 | ${money(summary.usd, fx)}（$${summary.usd.toFixed(4)}） |`);
  lines.push(`| 被拦截 | ${summary.blocked} 次 |`);
  lines.push(`| 估算省下 | ${money(summary.savedUsd, fx)} |`);
  lines.push('');
  if (summary.byModel.size) {
    lines.push('| 模型 | 调用 | 输入 | 输出 | 花费 |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const [model, item] of sortByCost(summary.byModel)) {
      lines.push(`| ${model} | ${item.calls} | ${item.input} | ${item.output} | ${money(item.usd, fx)} |`);
    }
    lines.push('');
  }
  return lines.join('\n');
}
