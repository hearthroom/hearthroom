# 对话历史

读取对话的全部消息，包括不在页面上的，并得知每一次改变。

页面只画出看得到的部分附近的消息。卡片需要依照整个故事计算时，例如日记或分数，用 `sdk.history` 读取消息。

## 读取全部 {#read-all}

```js
async function readAll() {
  for (;;) {
    try {
      const messages = []
      let page = await sdk.history.list({ content: true })
      messages.push(...page.items)
      while (!page.complete) {
        page = await sdk.history.list({ content: true, cursor: page.cursor, revision: page.revision })
        messages.push(...page.items)
      }
      return messages
    } catch (error) {
      if (error.code !== 'HISTORY_STALE') throw error
    }
  }
}

if (sdk.history.capabilities().available) {
  readAll()
    .then((messages) => sdk.debug.log(messages.length, '条消息'))
    .catch((error) => sdk.debug.log('被拒绝：', error.code))
}
```

最后一页的 `complete` 是 `true` 之后，才能使用结果。读取途中对话改变时，下一页会以 `HISTORY_STALE` 拒绝，这时要从头读取。

## 让结果保持最新 {#follow}

改变可能来自这个页面，也可能来自另一台设备。`onChange` 通知时，把结果标记为过期，再读取一次。同一时间只读取一次；读取途中又有改变时从头读取，最多三次：

```js
let old = true
let reading = false
const total = document.createElement('p')
sdk.stage.el().append(total)
sdk.stage.open('content')

async function count() {
  if (reading || !sdk.history.capabilities().available) return
  reading = true
  try {
    for (let tries = 0; old && tries < 3; tries += 1) {
      old = false
      try {
        let page = await sdk.history.list()
        let n = page.items.length
        while (!page.complete) {
          page = await sdk.history.list({ cursor: page.cursor, revision: page.revision })
          n += page.items.length
        }
        total.textContent = `到目前为止有 ${n} 条消息`
      } catch (error) {
        old = true
        if (error.code !== 'HISTORY_STALE') throw error
      }
    }
  } finally {
    reading = false
  }
}

const stop = sdk.history.onChange(({ final }) => {
  old = true
  if (final) count().catch((error) => sdk.debug.log('被拒绝：', error.code))
})
sdk.on('dispose', stop)
```

## 哪一条回复属于哪一条消息 {#reply-to}

AI 消息的 `replyTo`，是引出这条回复的玩家消息的 `id`。平台无法判断时是 `null`，例如较早的对话。这时不得改用它的前一条消息。

重新生成回复时，两条消息都会得到新的 `id`。玩家编辑回复时，`id` 不变。

## 常见错误 {#mistakes}

- **把错误当成没有消息。** 发生错误时，什么都无法确定。要保留上一次的结果，或不显示。
- **把 `id` 和消息事件的 `serverId` 比较。** 两者是不同的标识符，不能混用。
- **每收到一段文字就读取全部。** 还在书写的文字不在历史里。要等 `onChange`。

## 参考 {#reference}

### `sdk.history.capabilities` {#sdk.history.capabilities}

#### 名称

`sdk.history.capabilities` — 查询能不能读取历史

#### 语法

```ts
sdk.history.capabilities(): HistoryCapabilities
```

#### 说明

这是同步调用。页面打开期间，数值可能改变。

#### 返回值

对象。

- `version`：`1`。
- `available`：现在可以使用 `sdk.history.list` 时是 `true`。
- `reason`：不能使用的原因，只供调试。它的值未保证。

#### 错误

没有。

#### 版本

- 2026-10-25 起提供。

能运行卡片脚本的页面都有。

#### 示例

```js
sdk.debug.log(sdk.history.capabilities().available)
```

#### 另见

[`sdk.history.list`](#sdk.history.list)

### `sdk.history.list` {#sdk.history.list}

#### 名称

`sdk.history.list` — 读取一页消息

#### 语法

```ts
sdk.history.list(options?: HistoryOptions): Promise<HistoryPage>
```

#### 说明

从最早的消息开始，依照顺序返回。

#### 参数

- `options` (`HistoryOptions`, 可省略)：读取什么。
  - `cursor`：前一页的 `cursor`。省略时从第一页开始。
  - `revision`：第一页的 `revision`。之后的每一页都必须带上，让全部的页属于同一个状态。
  - `limit`：一页有几条消息，1 到 200。
  - `content`：`true` 会附上文字。省略时没有 `content`、`toolCall`、`reason` 和 `reasonCode`。

#### 返回值

Promise，完成时得到一页。

- `conversationKey`：对话的标识符。它不是 `sdk.archive` 的 `id`。
- `revision`：对话的状态，是由数字组成的文字。
- `items`：消息。
- `items.id`：消息在历史里的标识符。
- `items.order`：在对话里的位置，是文字。
- `items.role`：`user` 或 `ai`。
- `items.kind`：开场白是 `opening`，其他是 `message`。
- `items.state`：`complete`、`partial`（中途停止的回复）、`failed` 或 `streaming`。
- `items.complete`：文字完整时是 `true`。
- `items.contentVersion`：文字改变时会改变。
- `items.replyTo`：参见[哪一条回复属于哪一条消息](#reply-to)。
- `items.content`：原本的文字，还没有套用显示规则。
- `items.toolCall`：[卡片工具](tools.md)的结果。
- `items.reason`：工具没有结果的原因。
- `items.reasonCode`：回复到达长度上限而停止时是 `output_limit`。
- `complete`：最后一页是 `true`。
- `cursor`：下一页使用的值，最后一页是 `null`。

#### 错误

- `HISTORY_CURSOR_INVALID`：选项的格式不对，或 cursor 不符合。
- `HISTORY_LIMIT`：`limit` 超出范围，或同时读取太多次。
- `HISTORY_STALE`：第一页之后对话改变了。不带 `cursor` 和 `revision` 重新开始。
- `HISTORY_UNAVAILABLE`：不能读取历史，或调用途中换到另一段对话。
- `HOST_DENIED`：这个页面不提供历史。
- `NETWORK`：请求失败。

#### 限制

- 一页最多 200 条消息。使用 `content: true` 时，文字最多 512 KiB，所以一页可能少于 `limit`。
- 同时最多读取 2 次。

#### 版本

- 2026-10-25 起提供。

`sdk.history.capabilities().available` 是 `true`。

#### 示例

```js
if (sdk.history.capabilities().available) {
  sdk.history.list({ limit: 20, content: true })
    .then(({ items }) => { if (items[0]) sdk.debug.log(items[0].content) })
    .catch((error) => sdk.debug.log('被拒绝：', error.code))
}
```

#### 另见

[读取全部](#read-all)、[`sdk.history.onChange`](#sdk.history.onChange)

### `sdk.history.onChange` {#sdk.history.onChange}

#### 名称

`sdk.history.onChange` — 得知对话的改变

#### 语法

```ts
sdk.history.onChange(callback: (event: HistoryChange) => void): () => void
```

#### 说明

每次保存改变之后调用函数，包括不在页面上的消息。页面看得到时，另一台设备的改变会在 15 秒内得知；玩家回到页面时也会检查。

#### 参数

- `callback` (`(event: HistoryChange) => void`)：函数，得到一个事件。

#### 返回值

函数。调用它之后不再通知。

#### 错误

- `HISTORY_CURSOR_INVALID`：`callback` 不是函数。
- `HISTORY_LIMIT`：注册的函数超过 64 个。

#### 限制

- 同时最多 64 个函数。

#### 版本

- 2026-10-25 起提供。

`sdk.history.capabilities().available` 是 `true`。不能使用时，函数会以 `kind: 'unavailable'` 调用一次。

#### 注意

- `kind` 是 `append`、`update`、`remove`、`truncate`、`replace`、`reset` 或 `unavailable`。`reset` 表示必须重新读取全部，开始时也会有一次。
- 一次改变可能分成几个部分，最后一个的 `final` 是 `true`。
- `changes` 最多 200 项，每项有 `op`（`add`、`update`、`remove`）、`id` 和 `replyTo`。

#### 示例

```js
const stop = sdk.history.onChange(({ kind, changes }) => sdk.debug.log(kind, changes.length))
sdk.on('dispose', stop)
```

#### 另见

[让结果保持最新](#follow)、[`sdk.history.list`](#sdk.history.list)

## 类型 {#types}

```ts
type CardToolCall = {
  name: string
  args: Record<string, unknown>
  valid: true
} | {
  name: string
  args: string
  valid: false
  error?: string
}
```

```ts
interface CardToolOutput {
  toolCall?: CardToolCall | null
  reason?: string
}
```

```ts
interface HistoryCapabilities {
  version: 1
  available: boolean
  reason: string
}
```

```ts
interface HistoryChange {
  conversationKey: string | null
  previousRevision: string | null
  revision: string | null
  kind: 'append' | 'update' | 'remove' | 'truncate' | 'replace' | 'reset' | 'unavailable'
  changes: HistoryChangeItem[]
  part: number
  final: boolean
}
```

```ts
interface HistoryChangeItem {
  op: 'add' | 'update' | 'remove'
  id: string
  replyTo: string | null
  replacementId?: string
}
```

```ts
interface HistoryItem extends CardToolOutput {
  id: string
  order: string
  role: 'user' | 'ai'
  kind: 'opening' | 'message'
  state: 'streaming' | 'complete' | 'partial' | 'failed'
  complete: boolean
  contentVersion: string
  replyTo: string | null
  content?: string
  reasonCode?: 'output_limit'
}
```

```ts
interface HistoryOptions {
  cursor?: string
  revision?: string
  limit?: number
  content?: boolean
}
```

```ts
interface HistoryPage {
  conversationKey: string
  revision: string
  items: HistoryItem[]
  complete: boolean
  cursor: string | null
}
```
