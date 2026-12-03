# Token 哨兵 · token-sentinel

> 给你的 AI Agent 装一个花钱哨兵：**实时记账、发现工具调用打转、超预算直接拦停**。
> 零依赖，改一行 `base_url` 就能接入，不侵入任何代码。

Agent 烧钱是静默发生的。它不会报错，只会在一个失败的搜索上循环 40 次，然后你在月底看到账单。
这个工具就夹在你的 Agent 和模型 API 之间，做三件很小但很救命的事：

1. **每一笔都记账** —— 哪个模型、多少 token、花了多少钱、延迟多少，逐条落本地 JSONL；
2. **发现打转** —— 同一个工具 + 同一份参数重复调用，第 4 次告警，第 7 次直接拦；
3. **守住预算** —— 本次会话花超阈值就 429，请求根本不发往上游，也不产生费用。

被拦下的请求会返回一个正常的 OpenAI 格式错误，Agent 能优雅收场，而不是崩在半路。

```
✋ 已拦截 2026-12-03 09:28:26 工具「search_web」在最近 7 条消息里重复调用、参数完全一致，判定为打转。
```

---

## 60 秒跑起来

```bash
# 1. 克隆并启动（零依赖，不需要 npm install）
git clone https://github.com/NaroXing/token-sentinel.git
cd token-sentinel && node bin/token-sentinel.js start --upstream https://api.openai.com/v1 --budget 5

# 2. 只改一行，指向本地
export OPENAI_BASE_URL=http://127.0.0.1:8787/v1
```

不想 clone，直接从 GitHub 跑（npm 包尚未发布，请用 `github:` 形式）：

```bash
npx github:NaroXing/token-sentinel start --upstream https://api.openai.com/v1 --budget 5
```

> 下文示例里的 `token-sentinel` 都指 `node bin/token-sentinel.js`（全局 `npm i -g .` 之后可以直接用这个命令名）。

Windows PowerShell：

```powershell
$env:OPENAI_BASE_URL="http://127.0.0.1:8787/v1"
```

国内模型一样能用，换上游就行：

```bash
token-sentinel start --upstream https://ark.cn-beijing.volces.com/api/v3 --budget 5   # 火山方舟 / 豆包
token-sentinel start --upstream https://api.deepseek.com/v1 --budget 5                # DeepSeek
token-sentinel start --upstream https://dashscope.aliyuncs.com/compatible-mode/v1     # 通义千问
```

不想配任何东西，先看一眼效果（全程本地模拟，不需要 API Key、不产生费用）：

```bash
node bin/token-sentinel.js demo
```

```
Token 哨兵 · 60 秒演示
场景：一个 Agent 卡在 search_web 上反复调用，参数一模一样。

第 1 轮   ✓ 放行  累计 ¥0.0049   工具 search_web 参数 {"q":"AI agent 教程"}
第 4 轮   ⚠ 打转预警（不拦，只提示）  累计 ¥0.0256
第 7 轮   ✓ 放行  累计 ¥0.0550
第 8 轮  ✋ 429 已拦截  本次请求未发往上游，未产生费用

  调用      7 次
  输入      47.6k tokens
  输出      826 tokens
  花费      ¥0.055  $0.0076
  拦截      1 次，按均价估算省下约 ¥0.008
```

---

## 第二天看账

```bash
token-sentinel report --days 1
```

```
Token 哨兵 · 近 1 天（2026-12-02 → 2026-12-03）

  调用      128 次
  输入      3.4M tokens
  输出      212.6k tokens
  花费      ¥12.86  $1.7861
  拦截      6 次，按均价估算省下约 ¥0.60

  按模型
  模型                      调用      输入      输出      花费
  gpt-4o                      18     612.0k     88.2k    ¥9.42
  gpt-4o-mini                110       2.8M    124.4k    ¥3.44

  按天
  2026-12-02    44   ¥4.21   ███████████
  2026-12-03    84   ¥8.65   ██████████████████████

  拦截原因
  工具调用打转    6 次
```

想要一份能贴进周报的：`token-sentinel report --days 7 --md 账单.md`。

---

## 它到底怎么判断"打转"

不猜语义，只看结构。倒着扫最近 24 条消息里的 `tool_calls`，把 `工具名 + 参数（稳定序列化后哈希）` 当指纹：

| 同一指纹出现次数 | 行为 |
| --- | --- |
| 1 – 3 | 正常放行 |
| 4 – 6 | 放行，但控制台告警 |
| ≥ 7 | 429 拦截，不请求上游 |

真实 Agent 卡死时长这样：搜索词没变、文件路径没变、SQL 没变，只是结果不满意，于是一遍遍重试。
参数一改（比如换了搜索词）计数就归零，所以正常的多轮工具调用不会被误伤。

阈值都能调：

```json
{
  "loopWarnAt": 4,
  "loopBlockAt": 7,
  "loopScanMessages": 24,
  "budgetCny": 10,
  "fx": 7.2
}
```

配置在 `~/.token-sentinel/config.json`，`token-sentinel init` 生成。

---

## 接入各种 Agent

| 客户端 | 怎么接 |
| --- | --- |
| 任何 OpenAI 兼容 SDK | `base_url` 改成 `http://127.0.0.1:8787/v1`，`api_key` 留原值 |
| Claude Code | `export ANTHROPIC_BASE_URL=http://127.0.0.1:8787` （上游指向你的 Anthropic 兼容网关） |
| 自建 Agent 框架 | 同上，只改出口地址，业务代码零改动 |
| 脚本 / curl | 直接 POST 到本地端口，行为与官方接口一致 |

流式（SSE）和非流式都支持：响应原样透传，只在旁边记一份账；上游没给 `usage` 时按字符估算，并在账本里标记 `estimated: true`，不会假装精确。

---

## 和 Helicone / Langfuse 有什么不一样

那些是可观测平台：把事件送到云端或自建服务，看板、追踪、评测一应俱全，代价是要接 SDK、要跑容器、要维护。

这一步只解决一个问题 —— **别让一个卡住的 Agent 在你睡觉时烧掉额度**。所以它是个本地小进程：零依赖、零上报、零配置，被拦下的请求连出网都不会。

想要长期的成本分析和评测，还是上 Langfuse；想要先止血，先放这个。两者不冲突，可以一起用。

---

## 设计上的几个取舍

- **零依赖**。只用 Node 内置的 `http`/`https`，`npm i` 一秒完成，也不会有供应链风险。
- **不存你的对话内容**。账本只记 token 数、模型、工具名、耗时和金额，不落 prompt / 回复正文。
- **不阻断式代理**。上游出错原样回传，代理自己出问题也不会吞掉你的请求。
- **拦截也记账**。被拦的那次单独一条 `blocked: true`，方便算"这个月靠它省了多少"。

---

## English

**token-sentinel** is a tiny, zero-dependency proxy that sits between your AI agent and any OpenAI-compatible API. It meters every call, detects agents stuck in tool-call loops (same tool + identical arguments), and hard-stops the request when a per-session budget is exceeded — nothing is sent upstream, nothing is billed.

```bash
git clone https://github.com/NaroXing/token-sentinel.git
cd token-sentinel
node bin/token-sentinel.js start --upstream https://api.openai.com/v1 --budget 5
export OPENAI_BASE_URL=http://127.0.0.1:8787/v1
node bin/token-sentinel.js report --days 7
```

Loop policy: 4 repeats → warn, 7 repeats → block with an OpenAI-shaped `429`. Both thresholds are configurable. Streaming and non-streaming are supported; if the upstream omits `usage`, tokens are estimated and flagged as such.

Run `node bin/token-sentinel.js demo` for a fully local simulation — no API key, no cost.

---

## Roadmap

- [ ] `--block-tool <name>` 禁用指定工具
- [ ] 按项目维度分账（`X-Sentinel-Project` 头）
- [ ] OTLP 导出，接 Langfuse / Grafana
- [ ] 成本异常告警（同一小时花费超均值 5 倍）

## License

MIT
