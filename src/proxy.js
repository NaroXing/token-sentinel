import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';
import { costOf } from './pricing.js';
import { append } from './ledger.js';
import { DEFAULTS } from './config.js';
import { color, compactNumber, estimateTokens, money, sha1, stableStringify, timestamp } from './util.js';

const MAX_REQUEST_BYTES = 32 * 1024 * 1024;
const MAX_CAPTURE_BYTES = 8 * 1024 * 1024;

/**
 * 在最近 N 条消息里找"同一个工具 + 同一份参数"的重复次数。
 * 这是 Agent 打转最典型的特征：模型反复调同一个工具、传一模一样参数，
 * 于是每一轮都在烧 token 却推进不了任务。
 */
export function scanLoops(messages = [], config = DEFAULTS) {
  const warnAt = config.loopWarnAt ?? DEFAULTS.loopWarnAt;
  const blockAt = config.loopBlockAt ?? DEFAULTS.loopBlockAt;
  const scan = config.loopScanMessages ?? DEFAULTS.loopScanMessages;
  const tail = messages.slice(-Math.max(1, scan));

  const seen = new Map();
  let worst = null;

  for (const message of tail) {
    const calls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];
    for (const call of calls) {
      const name = call?.function?.name ?? call?.name ?? 'unknown';
      const args = call?.function?.arguments ?? call?.arguments ?? '';
      const signature = `${name}:${sha1(stableStringify(args))}`;
      const item = seen.get(signature) ?? { name, count: 0 };
      item.count += 1;
      seen.set(signature, item);
      if (!worst || item.count > worst.count) worst = { name: item.name, count: item.count };
    }
  }

  if (!worst) return { count: 0, name: null, level: 'ok' };
  const level = worst.count >= blockAt ? 'block' : worst.count >= warnAt ? 'warn' : 'ok';
  return { ...worst, level };
}

/** 从响应文本里捞最后一个 usage 对象（流式响应里 usage 在最后几个 chunk） */
export function extractUsage(text) {
  const idx = text.lastIndexOf('"usage"');
  if (idx < 0) return null;
  const start = text.indexOf('{', idx);
  if (start < 0) return null;
  let depth = 0;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function normalizeUsage(usage) {
  if (!usage) return null;
  const input = usage.prompt_tokens ?? usage.input_tokens ?? usage.promptTokens;
  const output = usage.completion_tokens ?? usage.output_tokens ?? usage.completionTokens;
  if (typeof input !== 'number' && typeof output !== 'number') return null;
  return { input: Number(input) || 0, output: Number(output) || 0 };
}

/** 把拼在 base_url 上的路径对齐：base 以 /v1 结尾时，去掉请求路径里重复的 /v1 */
export function joinUpstream(base, pathname) {
  const url = new URL(base);
  const basePath = url.pathname.replace(/\/+$/, '');
  let rest = pathname || '/';
  if (basePath.endsWith('/v1') && rest.startsWith('/v1')) rest = rest.slice(3);
  url.pathname = `${basePath}${rest}`.replace(/\/{2,}/g, '/');
  return url;
}

export function createSentinel(config = {}, { quiet = false, onEvent } = {}) {
  const cfg = { ...DEFAULTS, ...config };
  const fx = Number(cfg.fx) || 7.2;
  const state = { usd: 0, calls: 0, blocked: 0, startedAt: Date.now() };

  const emit = (payload) => {
    if (onEvent) onEvent(payload);
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');

    if (url.pathname === '/__sentinel/stats') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: true,
          calls: state.calls,
          blocked: state.blocked,
          spentUsd: Number(state.usd.toFixed(6)),
          spentCny: Number((state.usd * fx).toFixed(4)),
          budgetCny: cfg.budgetCny,
          upstream: cfg.upstream,
          uptimeSec: Math.round((Date.now() - state.startedAt) / 1000),
        }),
      );
      return;
    }

    if (url.pathname === '/__sentinel/reset' && req.method === 'POST') {
      state.usd = 0;
      state.calls = 0;
      state.blocked = 0;
      state.startedAt = Date.now();
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
      return;
    }

    const chunks = [];
    let size = 0;
    let overflow = false;

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_REQUEST_BYTES) {
        overflow = true;
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (overflow) {
        respondJson(res, 413, { error: { message: 'token-sentinel: 请求体超过 32MB，已拒绝', type: 'sentinel_too_large' } });
        return;
      }
      const body = Buffer.concat(chunks);
      handle(req, res, url, body).catch((err) => {
        if (!res.headersSent) {
          respondJson(res, 502, { error: { message: `token-sentinel: 转发失败 ${err.message}`, type: 'sentinel_upstream_error' } });
        }
      });
    });
  });

  function respondJson(res, status, payload) {
    const text = JSON.stringify(payload);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text) });
    res.end(text);
  }

  function block(res, { reason, model, tool, detail, message }) {
    state.blocked += 1;
    const entry = append({
      model,
      blocked: true,
      reason,
      tool: tool || null,
      input: 0,
      output: 0,
      costUsd: 0,
      detail,
    });
    emit({ type: 'blocked', entry, message });
    if (!quiet) {
      process.stdout.write(`${color.red('✋ 已拦截')} ${color.dim(timestamp())} ${color.dim(message)}\n`);
    }
    respondJson(res, 429, {
      error: {
        message: `token-sentinel 已拦截本次请求，未发往上游，未产生费用。${message}`,
        type: 'sentinel_blocked',
        code: reason,
      },
    });
  }

  async function handle(req, res, url, body) {
    const isChat = /\/chat\/completions$/.test(url.pathname) || /\/responses$/.test(url.pathname) || /\/messages$/.test(url.pathname);
    let payload = null;
    if (body.length && /json/.test(req.headers['content-type'] || '')) {
      try {
        payload = JSON.parse(body.toString('utf8'));
      } catch {
        payload = null;
      }
    }

    const model = payload?.model || 'unknown';
    const tool = lastToolName(payload?.messages) || lastToolName(payload?.input);

    if (isChat) {
      const loop = scanLoops(payload?.messages || [], cfg);
      if (loop.level === 'block') {
        block(res, {
          reason: 'tool_loop',
          model,
          tool: loop.name,
          detail: loop,
          message: `工具「${loop.name}」在最近 ${loop.count} 条消息里重复调用、参数完全一致，判定为打转。`,
        });
        return;
      }
      if (loop.level === 'warn') {
        if (!quiet) {
          process.stdout.write(
            `${color.yellow('⚠ 打转预警')} ${color.dim(timestamp())} 工具「${loop.name}」已重复 ${loop.count} 次（${cfg.loopBlockAt} 次即拦截）\n`,
          );
        }
        emit({ type: 'warning', loop });
      }

      if (state.usd * fx >= cfg.budgetCny) {
        block(res, {
          reason: 'budget',
          model,
          tool,
          detail: { spentCny: Number((state.usd * fx).toFixed(4)), budgetCny: cfg.budgetCny },
          message: `本次会话已花 ${money(state.usd, fx)}，触及预算上限 ${cfg.budgetCny} 元。`,
        });
        return;
      }
    }

    forward(req, res, url, body, { model, tool, isChat, payload });
  }

  function lastToolName(messages) {
    if (!Array.isArray(messages)) return null;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const calls = messages[i]?.tool_calls;
      if (Array.isArray(calls) && calls.length) {
        return calls[calls.length - 1]?.function?.name ?? calls[calls.length - 1]?.name ?? null;
      }
    }
    return null;
  }

  function forward(req, res, url, body, meta) {
    const target = joinUpstream(cfg.upstream, url.pathname);
    target.search = url.search;

    const headers = { ...req.headers };
    delete headers.host;
    delete headers['content-length'];
    delete headers.connection;
    headers['accept-encoding'] = 'identity';

    const lib = target.protocol === 'https:' ? https : http;
    const startedAt = Date.now();

    const upstreamReq = lib.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || (target.protocol === 'https:' ? 443 : 80),
        path: `${target.pathname}${target.search}`,
        method: req.method,
        headers,
      },
      (upstreamRes) => {
        const responseHeaders = { ...upstreamRes.headers };
        delete responseHeaders['content-encoding'];
        delete responseHeaders['content-length'];
        delete responseHeaders['transfer-encoding'];
        res.writeHead(upstreamRes.statusCode || 502, responseHeaders);

        const captured = [];
        let capturedSize = 0;

        upstreamRes.on('data', (chunk) => {
          res.write(chunk);
          if (capturedSize < MAX_CAPTURE_BYTES) {
            captured.push(chunk);
            capturedSize += chunk.length;
          }
        });

        upstreamRes.on('end', () => {
          res.end();
          if (!meta.isChat) return;

          const text = Buffer.concat(captured).toString('utf8');
          const usage = normalizeUsage(extractUsage(text)) ?? estimateFallback(meta.payload, text);
          const cost = costOf(meta.model, usage, { overrides: cfg.pricing, fx });
          const latencyMs = Date.now() - startedAt;

          state.calls += 1;
          state.usd += cost.usd;

          const entry = append({
            model: meta.model,
            provider: req.headers['x-sentinel-provider'] || null,
            tool: meta.tool,
            input: usage.input,
            output: usage.output,
            costUsd: Number(cost.usd.toFixed(8)),
            estimated: usage.estimated === true,
            priceKnown: cost.known,
            latencyMs,
            status: upstreamRes.statusCode,
          });

          emit({ type: 'call', entry, spentUsd: state.usd });
          if (!quiet) {
            const line = [
              color.dim(timestamp()),
              color.cyan(meta.model.slice(0, 22).padEnd(22)),
              `${compactNumber(usage.input)}→${compactNumber(usage.output)}`.padStart(14),
              money(cost.usd, fx).padStart(9),
              color.dim(`累计 ${money(state.usd, fx)} / 预算 ¥${cfg.budgetCny}`),
            ].join('  ');
            process.stdout.write(`${line}\n`);
          }
        });
      },
    );

    upstreamReq.on('error', (err) => {
      if (!res.headersSent) {
        respondJson(res, 502, { error: { message: `token-sentinel: 上游不可达 ${err.message}`, type: 'sentinel_upstream_error' } });
      } else {
        res.end();
      }
    });

    upstreamReq.setTimeout(Number(cfg.timeoutMs) || 300000, () => {
      upstreamReq.destroy(new Error('上游响应超时'));
    });

    if (body.length) upstreamReq.write(body);
    upstreamReq.end();
  }

  function estimateFallback(payload, responseText) {
    const promptText = JSON.stringify(payload?.messages ?? payload?.input ?? '');
    const completionText = responseText.replace(/^data:.*$/gm, '');
    return {
      input: estimateTokens(promptText),
      output: estimateTokens(completionText),
      estimated: true,
    };
  }

  return {
    server,
    state,
    listen(port = cfg.port, host = cfg.host) {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => resolve(server.address()));
      });
    },
    close() {
      return new Promise((resolve) => server.close(resolve));
    },
  };
}
