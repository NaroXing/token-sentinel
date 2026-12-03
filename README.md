<div align="center">
  <img src="assets/logo.svg" width="72" alt="token-sentinel">
  <h1>token-sentinel</h1>
  <p>本地代理，夹在 Agent 和模型 API 之间：逐笔记账、识别工具调用打转、超预算直接拦下请求。</p>
  <p><code>Node >= 18</code> · 零依赖 · 数据只留在本机</p>
</div>

---

Agent 卡在重复调用上时不会报错，只会一直发请求。这个进程跑在 `127.0.0.1:8787`，改一行 `base_url` 就能接入。请求照常转发，响应原样回传；它只在旁边记账，并在必要时拒绝请求。

## 它做什么

- **逐笔记账**：每次调用写一条 JSONL——模型、输入/输出 token、金额、耗时、工具名。不记 prompt 和回复正文。
- **打转检测**：扫最近 24 条消息里的 `tool_calls`，以「工具名 + 参数哈希」为指纹。同一指纹 4 次告警，7 次返回 429。
- **预算拦截**：本次进程累计花费达到阈值（默认 ¥10）后，请求不再发往上游，也不会产生费用。
- **状态接口**：`GET /__sentinel/stats` 看实时累计，`POST /__sentinel/reset` 清零。

被拦截的请求返回标准 OpenAI 错误格式，Agent 可以正常处理，不会崩在半路：

```json
{
  "error": {
    "message": "token-sentinel 已拦截本次请求，未发往上游，未产生费用。...",
    "type": "sentinel_blocked",
    "code": "tool_loop"
  }
}
```

## 跑起来

零依赖，不用 `npm install`：

```bash
git clone https://github.com/NaroXing/token-sentinel.git
cd token-sentinel
node bin/token-sentinel.js start --upstream https://api.openai.com/v1 --budget 5
```

另开一个终端，把 Agent 的请求出口指过来：

```bash
export OPENAI_BASE_URL=http://127.0.0.1:8787/v1
```

Windows PowerShell：

```powershell
$env:OPENAI_BASE_URL="http://127.0.0.1:8787/v1"
```

国内模型直接换上游：

```bash
node bin/token-sentinel.js start --upstream https://api.deepseek.com/v1 --budget 5
node bin/token-sentinel.js start --upstream https://ark.cn-beijing.volces.com/api/v3 --budget 5
node bin/token-sentinel.js start --upstream https://dashscope.aliyuncs.com/compatible-mode/v1 --budget 5
```

没准备 API Key 也能先看行为：

```bash
node bin/token-sentinel.js demo
```

`demo` 用本地假上游模拟一个 Agent 反复调 `search_web` 的场景，第 4 轮告警、第 8 轮被拦，全程不产生真实费用。

## 命令

```bash
token-sentinel start [--port 8787] [--upstream URL] [--budget 10]   # 启动代理
token-sentinel report [--days 7] [--md 账单.md] [--json]             # 看账
token-sentinel stats                                                 # 查看运行中实例
token-sentinel demo                                                  # 本地演示
token-sentinel init [--force]                                        # 生成配置模板
```

未全局安装时用 `node bin/token-sentinel.js <命令>` 代替。

## 看账

```bash
node bin/token-sentinel.js report --days 1
```

输出按模型、按天、按工具分组，列出调用数、token 数、金额和拦截原因。`--md 文件.md` 写出 Markdown，`--json` 输出结构化数据。

账本文件在 `~/.token-sentinel/ledger.jsonl`。一条记录长这样：

```json
{"model":"gpt-4o-mini","input":4100,"output":118,"costUsd":0.0013,"latencyMs":820,"status":200,"tool":"search_web"}
```

上游没返回 `usage` 时会按字符估算，并写入 `"estimated": true`，不把估算值伪装成精确值。价格表没覆盖的模型会标记 `"priceKnown": false`，金额记为 0。

## 配置

`token-sentinel init` 生成 `~/.token-sentinel/config.json`：

```json
{
  "port": 8787,
  "host": "127.0.0.1",
  "upstream": "https://api.openai.com/v1",
  "budgetCny": 10,
  "fx": 7.2,
  "loopWarnAt": 4,
  "loopBlockAt": 7,
  "loopScanMessages": 24,
  "pricing": {}
}
```

`pricing` 可以覆盖或补充模型单价。设置 `TS_HOME` 能换掉整个数据目录，测试和演示就用这个隔离真实账本。

## 接入范围

| 客户端 | 做法 |
| --- | --- |
| OpenAI 兼容 SDK | `base_url` 指向 `http://127.0.0.1:8787/v1`，`api_key` 保持原值 |
| Claude Code 等 | 改对应的 `BASE_URL` 环境变量，上游填兼容网关 |
| 自建 Agent | 改模型请求出口地址，业务代码不动 |
| curl / 脚本 | 直接 POST 本地端口 |

`/chat/completions`、`/responses`、`/messages` 路径会被解析和记账，其他路径纯透传。SSE 流式和非流式都支持。

## 和 Langfuse / Helicone 的关系

那些是完整的可观测平台：看板、trace、评测，需要接 SDK 或跑服务。这里只解决一件事——本地、立刻、拦住卡死的 Agent。两者不冲突，可以同时用。

## 边界

- 打转检测只看结构（工具名 + 参数哈希），不做语义判断。参数变了计数就清零。
- 预算是进程级的，重启归零。按项目分账还没做。
- 上游价格表覆盖有限，未覆盖的模型金额记 0，不会瞎猜。
- 代理自己出错时请求原样透传，不会吞掉调用。

## 项目结构

```text
bin/token-sentinel.js   入口
src/proxy.js            HTTP 转发、打转检测、拦截
src/pricing.js          价格表与成本计算
src/report.js           报表
src/config.js           默认配置与读取
src/cli.js              命令与 demo
test/                   测试
```

## 开发

```bash
npm test
```

## License

MIT
