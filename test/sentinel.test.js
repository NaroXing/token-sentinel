import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TS_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'token-sentinel-test-'));
process.env.TS_HOME = TS_HOME;

const { scanLoops, extractUsage, joinUpstream, createSentinel } = await import('../src/proxy.js');
const { costOf, resolvePrice } = await import('../src/pricing.js');
const { readAll, aggregate } = await import('../src/ledger.js');
const { estimateTokens } = await import('../src/util.js');

function toolCall(name, args, count) {
  const messages = [];
  for (let i = 0; i < count; i += 1) {
    messages.push({ role: 'assistant', content: null, tool_calls: [{ function: { name, arguments: args } }] });
    messages.push({ role: 'tool', content: `结果 ${i}` });
  }
  return messages;
}

test('scanLoops 识别重复的工具调用', () => {
  const messages = toolCall('search_web', '{"q":"x"}', 3);
  const loop = scanLoops(messages, { loopWarnAt: 3, loopBlockAt: 5 });
  assert.equal(loop.name, 'search_web');
  assert.equal(loop.count, 3);
  assert.equal(loop.level, 'warn');
});

test('scanLoops 超过阈值判定为 block', () => {
  const loop = scanLoops(toolCall('read_file', '{"path":"a.md"}', 8), { loopWarnAt: 4, loopBlockAt: 7 });
  assert.equal(loop.level, 'block');
  assert.equal(loop.count, 8);
});

test('scanLoops 参数不同不算打转', () => {
  const messages = [];
  for (let i = 0; i < 10; i += 1) {
    messages.push({ role: 'assistant', content: null, tool_calls: [{ function: { name: 'search_web', arguments: `{"q":"第 ${i} 个问题"}` } }] });
    messages.push({ role: 'tool', content: 'ok' });
  }
  assert.equal(scanLoops(messages, { loopBlockAt: 7 }).level, 'ok');
});

test('extractUsage 能从流式尾部找到 usage', () => {
  const text = 'data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":120,"completion_tokens":8}}\n\ndata: [DONE]\n\n';
  assert.deepEqual(extractUsage(text), { prompt_tokens: 120, completion_tokens: 8 });
});

test('joinUpstream 不会拼出 /v1/v1', () => {
  assert.equal(joinUpstream('https://api.openai.com/v1', '/v1/chat/completions').toString(), 'https://api.openai.com/v1/chat/completions');
  assert.equal(joinUpstream('https://x.com/api/v3', '/v1/chat/completions').toString(), 'https://x.com/api/v3/v1/chat/completions');
});

test('价格表：精确匹配优于前缀匹配', () => {
  assert.equal(resolvePrice('gpt-4o-mini').matched, 'gpt-4o-mini');
  assert.equal(resolvePrice('gpt-4o-2024-08-06').matched, 'gpt-4o');
  assert.equal(resolvePrice('some-unknown-model').known, undefined);
  assert.equal(resolvePrice('some-unknown-model').matched, null);
});

test('costOf 计算正确并换算人民币', () => {
  const cost = costOf('gpt-4o-mini', { input: 1_000_000, output: 1_000_000 }, { fx: 7 });
  assert.equal(cost.usd, 0.75); // 0.15 + 0.6
  assert.equal(cost.cny, 5.25);
  assert.equal(cost.known, true);
});

test('estimateTokens 对中文不至于低估', () => {
  assert.ok(estimateTokens('这是一段中文文本') >= 8);
  assert.ok(estimateTokens('hello world') >= 2);
});

test('代理：正常请求落账并计算费用', async () => {
  const upstream = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString());
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          model: body.model,
          choices: [{ message: { role: 'assistant', content: 'hi' } }],
          usage: { prompt_tokens: 1000, completion_tokens: 500 },
        }),
      );
    });
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  const upstreamPort = upstream.address().port;

  const sentinel = createSentinel({ port: 0, upstream: `http://127.0.0.1:${upstreamPort}/v1`, quiet: true, budgetCny: 100 });
  const address = await sentinel.listen(0, '127.0.0.1');

  const res = await fetch(`http://127.0.0.1:${address.port}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: 'hi' }] }),
  });
  const data = await res.json();
  await new Promise((r) => setTimeout(r, 50));

  assert.equal(res.status, 200);
  assert.equal(data.choices[0].message.content, 'hi');

  const rows = readAll().filter((r) => !r.blocked);
  assert.ok(rows.length >= 1);
  const last = rows[rows.length - 1];
  assert.equal(last.input, 1000);
  assert.equal(last.output, 500);
  assert.ok(last.costUsd > 0);

  await sentinel.close();
  await new Promise((r) => upstream.close(r));
});

test('代理：打转的请求被 429 拦下且不落到上游', async () => {
  let upstreamHits = 0;
  const upstream = http.createServer((req, res) => {
    upstreamHits += 1;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }));
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));

  const sentinel = createSentinel({
    port: 0,
    upstream: `http://127.0.0.1:${upstream.address().port}/v1`,
    quiet: true,
    loopWarnAt: 3,
    loopBlockAt: 4,
    budgetCny: 100,
  });
  const address = await sentinel.listen(0, '127.0.0.1');

  const res = await fetch(`http://127.0.0.1:${address.port}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'gpt-4o-mini', messages: toolCall('search_web', '{"q":"x"}', 5) }),
  });
  const data = await res.json();
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(res.status, 429);
  assert.equal(data.error.code, 'tool_loop');
  assert.equal(upstreamHits, 0, '被拦截的请求不应该打到上游');
  assert.ok(readAll().some((r) => r.blocked && r.reason === 'tool_loop'));

  await sentinel.close();
  await new Promise((r) => upstream.close(r));
});

test('代理：超出预算后拦截', async () => {
  const upstream = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 1_000_000, completion_tokens: 0 } }));
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));

  const sentinel = createSentinel({ port: 0, upstream: `http://127.0.0.1:${upstream.address().port}/v1`, quiet: true, budgetCny: 0.001 });
  const address = await sentinel.listen(0, '127.0.0.1');
  const url = `http://127.0.0.1:${address.port}/v1/chat/completions`;
  const payload = JSON.stringify({ model: 'gpt-4o', messages: [{ role: 'user', content: 'hi' }] });

  const first = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload });
  await new Promise((r) => setTimeout(r, 50));
  const second = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload });
  const data = await second.json();

  assert.equal(first.status, 200);
  assert.equal(second.status, 429);
  assert.equal(data.error.code, 'budget');

  await sentinel.close();
  await new Promise((r) => upstream.close(r));
});

test('账本聚合：拦截不计费用，省下金额由均价推算', () => {
  const summary = aggregate([
    { day: '2026-12-01', model: 'gpt-4o-mini', input: 1000, output: 100, costUsd: 0.001 },
    { day: '2026-12-01', model: 'gpt-4o-mini', input: 1000, output: 100, costUsd: 0.003 },
    { day: '2026-12-01', model: 'gpt-4o', blocked: true, reason: 'tool_loop' },
  ]);
  assert.equal(summary.calls, 2);
  assert.equal(summary.blocked, 1);
  assert.equal(Number(summary.usd.toFixed(4)), 0.004);
  assert.ok(Math.abs(summary.savedUsd - 0.002) < 1e-9);
});
