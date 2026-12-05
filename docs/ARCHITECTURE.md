# 架构说明

## 一句话

插件是**适配层**，不是业务层：它把「本机服务的 HTTP 快照」翻译成「智能体可调用的有界工具」与「面板可渲染的同源数据」，其余什么都不做。

```
            ┌──────────────────────── DSH Host ────────────────────────┐
  agent ───▶│  tools.register ──▶ tool-support ──▶ audit ──┐           │
            │                                              ▼           │
            │                                     lib/upstream.js      │──▶ HTTP ──▶ 本机服务
            │  panel ──▶ /api/summary ──▶ panel.js ───────┘  (单飞+TTL)  │      (只读)
            │  panel ──▶ /api/events  ──▶ events.js ───────┘              │
            │  page  ──▶ /upstream/* ──▶ proxy.js ────────┘                │
            └─────────────────────────────────────────────────────────────┘
```

## 三条对外路由

| 路径 | 方法 | 用途 | 缓存 |
|---|---|---|---|
| `/local-console/api/summary` | GET | 面板一次性数据（有界） | 走 `getSnapshot` |
| `/local-console/api/events` | GET | SSE，快照变化时推一帧 | 走 `getSnapshot` |
| `/local-console/upstream/*` | GET/POST | 给内嵌页面做同源代理 | 快照路径走缓存，其余直转 |

三条都先过 `rejectUnsafeRequest`：只接受 loopback Host、同源 Origin、非 cross-site。

## 为什么是「单飞 + TTL」

面板每 5 秒、SSE 每 2 秒、工具随时可能读同一条快照。若不合并，一次刷新会打出 3 次上游请求，而服务端渲染快照往往要 100ms 以上。

`lib/upstream.js` 用两个 Map 解决：`cache`（TTL 内直接返回）与 `inflight`（并发调用共享同一个 Promise）。实测在本地场景下把重复读降到 0，且**没有引入任何缓存库**。

## 为什么返回体必须截断

工具输出直接进入模型上下文，面板数据进入渲染。两者都不能接受无界输入：

- `boundPayload(data, maxBytes)`：序列化后按 UTF-8 字节判断，超限返回
  `{ truncated: true, reason, bytes, limit_bytes, keys, preview }`；
- 该函数被工具（`payloadMaxBytes`）、面板（`payloadMaxBytes`）、SSE（`eventsMaxBytes`）**共用**，
  保证三个出口对「多大算太大」永远一致。

## 错误处理约定

工具体**不抛异常**。预期失败一律转换成结构值：

```js
{ ok: false, fetched_at, error: 'upstream_offline', hint: '...', detail: '...' }
```

错误词表集中在 `lib/errors.js`，网络错误按 `code` 分类为 `upstream_offline` /
`upstream_timeout` / `upstream_unreachable`，其余交给包装层转成 `internal_error`。

这样做的原因很实际：一次网络抖动不应该让智能体整轮对话失败，它应该读到「对方没开」然后自己决定下一步。

## 生命周期

`apply(ctx, config)` 只做注册，所有注册都通过 `ctx.effect` 或返回 disposer：

```js
ctx.effect(() => () => { /* 逆序 dispose + disposeUpstream() */ })
```

插件卸载时缓存、连接池、定时器一并释放，不留悬挂 socket。

## 扩展点

| 想加什么 | 改哪里 |
|---|---|
| 一个新只读工具 | `src/tools/*.js` + `index.js` 的 `L1_TOOL_NAMES` |
| 需要审批的写操作 | 在 `apply` 里判断 `optionalService(ctx,'approval')` 后注册，并接 `tools/pre-execute` |
| 一个技能 | `skills/<name>/SKILL.md` + `registerDisciplineSkill` 同款注册 |
| 面板 UI | 你自己的包（本包只提供数据契约与代理） |
