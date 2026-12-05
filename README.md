# dsh-plugin-local-console

**A read-only DSH console plugin for a local service: bounded snapshot tool, same-origin panel route, SSE stream, audit log, and an optional research-discipline skill.**

一个给「本机常驻服务」用的 DSH 插件骨架：把本地服务的 HTTP 快照适配成**有界、可审计**的智能体工具与面板数据。
只读、不代管服务、不写业务数据。

---

## 它解决的问题

本机跑着一个长期运行的服务（队列、抓取器、监控、本地模型…），你想让智能体看得见它、又不敢给它写权限时，会遇到三件事：

| 问题 | 这里怎么做 |
|---|---|
| 智能体要读状态，但接口返回体可能很大 | 统一**按字节截断**，超限返回 `truncated` + 预览，绝不把 20MB 塞进上下文 |
| 面板要数据，直连服务会被 CORS / PNA / 三方 Cookie 拦掉 | Host 侧做**同源代理**，页面只跟 Host 说话 |
| 服务没起来时，插件一读就抛异常 | 离线是**一种返回值**（`ok:false` + 错误码 + hint），不是崩溃；插件永不自动启动服务 |

## 它是什么 / 不是什么

**是**：一个可复用的适配层模板。一个 L1 只读工具、一个面板数据路由、一条 SSE 流、一份审计日志、一个技能文件的注册骨架。

**不是**：不含任何业务逻辑、不含 UI、不含写操作、不含 L2（需审批）工具。它不启动、不重启、不修改你被观测的服务。

> 安全姿态：上游地址默认**只允许 loopback**；`pluginDataDir` 必须留在插件包内；
> 代理只放行前缀内的站点路径，拒绝 `..`、`\`、`//`、NUL；GET/POST 之外一律 405；
> 请求体 2MB、响应体 16MB 上限；转发只带 `accept` / `content-type`，**不转发任何 Cookie 或凭据**。

---

## 30 秒跑起来（无需真实服务）

```bash
# 终端 1：起一个假上游，返回 examples/mock/snapshot.json
node examples/mock/server.mjs
# -> mock upstream on http://127.0.0.1:8765/api/snapshot

# 终端 2：验证只读链路
node scripts/verify-offline.mjs
```

输出示例：

```
ok   snapshot read succeeds
ok   mock payload is the one we served
ok   panel payload online
ok   offline is reported as a value — upstream_offline
offline verification passed
```

单元测试与快速自检：

```bash
node --test          # 25 个用例：配置校验、截断、路径穿越、缓存、插件契约
node scripts/verify-fast.mjs --headless
```

## 装进 DSH

把包放进你的插件目录后，由 bundle patch 插入一行 Host 插件（见 `cordis.patch.yml`）：

```yaml
- insert:
    - id: local-console
      name: dsh-plugin-local-console
      config:
        upstreamUrl: 'http://127.0.0.1:8765'
        snapshotPath: '/api/snapshot'
```

也可以只设环境变量再留空配置：`LOCAL_CONSOLE_BASE_URL=http://127.0.0.1:8765`。

## 目录

```
src/
  index.js           插件入口：注册工具 / 技能 / 三条 Host 路由，统一 teardown
  lib/config.js      配置校验（Standard Schema），默认只允许 loopback
  lib/upstream.js    单飞 + TTL 缓存的快照读取，错误分类
  lib/panel.js       面板 payload 构建 + 按字节截断
  lib/audit.js       工具与写请求的追加式审计日志
  lib/http.js        固定路径 GET JSON
  lib/at.js          安全取嵌套字段（缺失返回 undefined，不抛）
  lib/errors.js      结构化错误词表
  lib/paths.js       文件名/路径白名单
  lib/tool-support.js 工具注册包装（JSON Schema + 审计）
  panel/route.js     /local-console/api/summary  同源数据路由（GET only）
  panel/proxy.js     /local-console/upstream/*   同源代理（前缀受限）
  panel/events.js    /local-console/api/events   SSE，变化才推
  tools/snapshot.js  local_console_snapshot      唯一的 L1 工具（模板）
skills/
  research-discipline/  实证研究纪律（预注册 / 样本内外 / 成本 / 随机基线）
examples/mock/          假上游 + 虚构快照
scripts/                verify-fast / verify-offline
```

## 配置

| 键 | 默认 | 说明 |
|---|---|---|
| `upstreamUrl` | `http://127.0.0.1:8765` | 上游地址；非 loopback 需显式 `allowRemoteUpstream` |
| `snapshotPath` | `/api/snapshot` | 读取的快照路径，必须站点绝对 |
| `requestTimeoutMs` | 5000 | 单次读取超时 |
| `panelRefreshMs` | 5000 | 面板建议刷新间隔 |
| `eventsIntervalMs` | 2000 | SSE 轮询间隔 |
| `eventsMaxBytes` | 64 KB | SSE 单帧上限 |
| `payloadMaxBytes` | 256 KB | 工具/面板单次返回上限 |
| `auditEnabled` | true | 是否写审计日志 |
| `allowRemoteUpstream` | false | 放开后可用远程上游（默认关） |
| `pluginDataDir` | 包内 `plugin_data/` | 审计与临时产物，必须留在包内 |

## 加一个自己的工具

```js
// src/tools/my-tool.js
import { registerTool, RESULT_SCHEMA } from '../lib/tool-support.js'

export const MY_TOOL = 'local_console_my_probe'

export function registerMyTool(ctx, config) {
  return registerTool(ctx, config, {
    name: MY_TOOL,
    description: 'read something specific, bounded',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    outputSchema: RESULT_SCHEMA,
    async run() {
      // 只读、失败返回 { ok:false, error }，不要 throw
      return { ok: true, fetched_at: new Date().toISOString() }
    },
  })
}
```

在 `src/index.js` 的 `apply` 里加一行 `registerMyTool(ctx, cfg)`，并把名字加进 `L1_TOOL_NAMES`。

## 三个设计取舍

1. **离线是一种返回值，不是异常。** 工具体永远 catch 掉预期失败，返回带错误码和 hint 的 JSON。智能体能读懂「服务没开」，而不会因为一次异常中断整轮对话。
2. **截断优于透传。** 任何返回体都按字节上限裁剪，超限时给出 `keys` + 预览。上下文很贵，一次 20MB 的透传比一句 `truncated` 有害得多。
3. **代理只走前缀内的站点路径。** 不做「传入任意 URL 的转发器」——那等于给插件开了一个 SSRF 后门。上游是**配置项**，不是**参数**。

## 已知限制

- 单进程内存缓存与审计（多 worker 部署时各自独立计数，精确限流/共享缓存需外部存储）；
- SSE 用轮询上游实现，服务端若支持长连接可替换为直连流；
- 不带 UI：面板视图请在你自己的包里实现（路由与数据契约已备好）；
- 不处理鉴权：默认假设上游只监听本机回环。

## License

MIT
