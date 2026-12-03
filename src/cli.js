import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSentinel } from './proxy.js';
import { buildReport, renderMarkdown, renderTerminal } from './report.js';
import { DEFAULTS, loadConfig, writeDefaultConfig } from './config.js';
import { color } from './util.js';

function mockUpstream() {
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      const messages = body.messages || [];
      const round = messages.filter((m) => m.role === 'tool').length + 1;
      const promptTokens = 3200 + round * 900;
      const payload = {
        id: `chatcmpl-mock-${round}`,
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: body.model || 'gpt-4o-mini',
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: `call_${round}`,
                  type: 'function',
                  function: { name: 'search_web', arguments: '{"q":"AI agent 教程"}' },
                },
              ],
            },
            finish_reason: 'tool_calls',
          },
        ],
        usage: { prompt_tokens: promptTokens, completion_tokens: 118, total_tokens: promptTokens + 118 },
      };
      const text = JSON.stringify(payload);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(text);
    });
  });
  return server;
}

export async function runDemo() {
  const home = path.join(os.tmpdir(), 'token-sentinel-demo');
  fs.rmSync(home, { recursive: true, force: true });
  process.env.TS_HOME = home;

  const mock = mockUpstream();
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
  const mockPort = mock.address().port;

  const sentinel = createSentinel(
    { port: 0, host: '127.0.0.1', upstream: `http://127.0.0.1:${mockPort}/v1`, budgetCny: 100, loopWarnAt: 4, loopBlockAt: 7 },
    { quiet: true },
  );
  const address = await sentinel.listen(0, '127.0.0.1');

  const base = `http://127.0.0.1:${address.port}/v1`;
  console.log('');
  console.log(color.bold('Token 哨兵 · 60 秒演示'));
  console.log(color.dim('场景：一个 Agent 卡在 search_web 上反复调用，参数一模一样。'));
  console.log(color.dim('全程本地模拟，不需要 API Key，不会产生任何真实费用。'));
  console.log('');

  const messages = [
    { role: 'system', content: '你是一个研究助手，必要时调用 search_web。' },
    { role: 'user', content: '帮我查一下 AI agent 怎么省钱。' },
  ];

  for (let round = 1; round <= 9; round += 1) {
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-4o-mini', messages }),
    });
    const data = await res.json();

    if (res.status === 429) {
      console.log(`${color.dim(`第 ${round} 轮`)}  ${color.red('✋ 429 已拦截')}  ${data.error.message}`);
      break;
    }

    const call = data.choices[0].message.tool_calls[0];
    const stats = await (await fetch(`http://127.0.0.1:${address.port}/__sentinel/stats`)).json();
    const spent = `¥${stats.spentCny.toFixed(4)}`;

    let marker = color.green(' ✓ 放行');
    if (round === 4) marker = color.yellow(' ⚠ 打转预警（不拦，只提示）');
    console.log(`${color.dim(`第 ${round} 轮`)}  ${marker}  累计 ${spent}   ${color.dim(`工具 ${call.function.name} 参数 ${call.function.arguments}`)}`);

    messages.push({ role: 'assistant', content: null, tool_calls: data.choices[0].message.tool_calls });
    messages.push({ role: 'tool', content: `第 ${round} 次搜索结果：${'这是一段很长的网页正文。'.repeat(60)}` });
  }

  console.log('');
  const report = buildReport({ days: 1, fx: 7.2 });
  console.log(renderTerminal(report));
  console.log(color.dim('  真实使用时：只改一行 base_url，其余照旧。'));
  console.log('');

  await sentinel.close();
  await new Promise((resolve) => mock.close(resolve));
}

export async function runStart(argv) {
  const config = loadConfig();
  const port = Number(argv.port ?? config.port);
  const host = String(argv.host ?? config.host);
  const upstream = String(argv.upstream ?? config.upstream);
  const budgetCny = Number(argv.budget ?? config.budgetCny);

  const sentinel = createSentinel({ ...config, port, host, upstream, budgetCny });
  const address = await sentinel.listen(port, host);
  const base = `http://${host}:${address.port}/v1`;

  console.log('');
  console.log(`${color.green('●')} ${color.bold('Token 哨兵已启动')}`);
  console.log(`  ${color.dim('监听')}       ${color.cyan(base)}`);
  console.log(`  ${color.dim('上游')}       ${upstream}`);
  console.log(`  ${color.dim('预算')}       ¥${budgetCny.toFixed(2)} / 会话`);
  console.log(`  ${color.dim('打转拦截')}   同一工具 + 同一参数 重复 ${config.loopBlockAt} 次`);
  console.log('');
  console.log(color.bold('  改一行 base_url 就能接入：'));
  console.log(color.dim('    macOS / Linux  ') + `export OPENAI_BASE_URL=${base}`);
  console.log(color.dim('    Windows        ') + `$env:OPENAI_BASE_URL="${base}"`);
  console.log(color.dim('    Python SDK     ') + `OpenAI(base_url="${base}", api_key="任意非空")`);
  console.log('');
  console.log(color.dim(`  Ctrl+C 退出 · 查看账单：token-sentinel report`));
  console.log('');

  const shutdown = async () => {
    console.log('');
    console.log(renderTerminal(buildReport({ days: 1, fx: config.fx })));
    await sentinel.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

export async function runReport(argv) {
  const config = loadConfig();
  const days = Number(argv.days ?? 7);
  const report = buildReport({ days, fx: config.fx });

  if (argv.json) {
    console.log(
      JSON.stringify(
        {
          days,
          range: [report.firstDay, report.lastDay],
          ...report.summary,
          byModel: Object.fromEntries(report.summary.byModel),
          byDay: Object.fromEntries(report.summary.byDay),
          byTool: Object.fromEntries(report.summary.byTool),
          blockedReasons: Object.fromEntries(report.summary.blockedReasons),
        },
        null,
        2,
      ),
    );
    return;
  }

  const markdown = renderMarkdown(report);
  if (argv.md) {
    fs.writeFileSync(String(argv.md), markdown, 'utf8');
    console.log(renderTerminal(report));
    console.log(`${color.green('✓')} Markdown 已写入 ${argv.md}`);
    return;
  }

  console.log(renderTerminal(report));
}

export async function runStats(argv) {
  const config = loadConfig();
  const port = Number(argv.port ?? config.port);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/__sentinel/stats`);
    const data = await res.json();
    console.log(JSON.stringify(data, null, 2));
  } catch (error) {
    console.log(color.yellow(`连不上正在运行的哨兵（${port} 端口）：${error.message}`));
    console.log(color.dim('先执行 token-sentinel start 再试。'));
    process.exitCode = 1;
  }
}

export function runInit(argv) {
  const { file, created } = writeDefaultConfig(Boolean(argv.force));
  if (created) console.log(`${color.green('✓')} 已写入配置模板：${file}`);
  else console.log(`${color.yellow('•')} 配置已存在：${file}（加 --force 覆盖）`);
}

export const HELP = `
${color.bold('token-sentinel')}  ·  Agent 花钱的实时看门人

${color.dim('用法')}
  token-sentinel                启动哨兵（默认端口 ${DEFAULTS.port}）
  token-sentinel start [--port 8787] [--upstream <url>] [--budget 10]
  token-sentinel report [--days 7] [--md 账单.md] [--json]
  token-sentinel demo           本地模拟一个打转的 Agent，看它被拦下
  token-sentinel stats          查看正在运行的实例状态
  token-sentinel init [--force] 生成配置文件

${color.dim('示例')}
  # 1. 启动，并指向你的模型服务
  token-sentinel start --upstream https://ark.cn-beijing.volces.com/api/v3 --budget 5

  # 2. 改一行 base_url
  export OPENAI_BASE_URL=http://127.0.0.1:8787/v1

  # 3. 第二天看账
  token-sentinel report --days 1 --md 昨天的账单.md
`;
