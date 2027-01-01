# 消息

替玩家发送消息、读取 AI 写的内容、在消息气泡里加东西，以及改写回复。

聊天是一份列表，依序放着玩家与 AI 的消息。卡片可以用玩家的名义发送消息、读取每一条出现的消息，并改写 AI 最新的回复。

## 发送消息 {#send}

```js
const look = document.createElement('button')
look.textContent = '环顾四周'
sdk.stage.el().append(look)
sdk.stage.open('content')

look.onclick = () => {
  sdk.message.send('我环顾房间四周。')
    .catch((error) => sdk.debug.log('被拒绝：', error.code))
}
```

点击时发送的消息不需要玩家确认。其他时候，页面会先询问玩家，因为每条消息都要扣积分。调用必须直接写在点击的处理函数里；放在 `await` 或计时器之后，就不再算是点击。

`send` 不会返回 AI 的回答。要从事件读取。

## 读取 AI 写的内容 {#read}

```js
let story = ''

sdk.on('message:stream', ({ role, content }) => {
  if (role === 'ai') sdk.debug.log('目前字数：', content.length)
})

sdk.on('message:done', ({ role, content }) => {
  if (role !== 'ai') return
  story = content
  sdk.debug.log('AI 写了：', story)
})
```

`content` 是 AI 写的原文，还没有套用显示规则。这些事件依照以下顺序发出：

| 发生的事 | 事件 |
|---|---|
| 页面打开，或玩家换到另一段对话 | 每一条加载的消息依序是 `message:new`、`message:mount`、`message:done`。离可见范围很远的消息，要等玩家滚动到那里才有 `message:mount`。 |
| 玩家发送消息 | `message:new`、`message:mount` |
| AI 回答 | `message:new`、`message:mount`、任意次数的 `message:stream`、`message:done`、`message:mount` |
| 加载较旧的消息 | `message:new`；AI 的回复还有 `message:done` |
| 已完成的消息被改写、继续或重新生成 | `message:unmount`，接着是一条新消息的事件，`id` 也是新的 |
| 消息被移除 | `message:unmount` |

所以旧消息也会有 `message:done`。会依照回复做事的卡片，例如发放奖励，必须确认自己正在等待回复：

```js
let waiting = false
const fight = document.createElement('button')
fight.textContent = '攻击'
sdk.stage.el().append(fight)
sdk.stage.open('content')

fight.onclick = () => {
  waiting = true
  sdk.message.send('我攻击那匹狼。').catch((error) => {
    waiting = false
    sdk.debug.log('被拒绝：', error.code)
  })
}

sdk.on('message:done', ({ role, content }) => {
  if (role !== 'ai' || !waiting) return
  waiting = false
  if (content.includes('胜利')) sdk.debug.log('发放奖励')
})
```

### 在自己的画面显示最新回复 {#latest}

```js
const isLast = (serverId) => {
  const replies = document.body.querySelectorAll('[data-chat="message"][data-from="ai"]')
  return replies[replies.length - 1]?.dataset.msgId === (serverId ?? undefined)
}
sdk.on('message:done', ({ role, content, serverId }) => {
  if (role === 'ai' && isLast(serverId)) sdk.stage.el().textContent = content
})
sdk.on('conversation:switch', () => { sdk.stage.el().textContent = '' })
sdk.stage.open('content')
```

较早的回复可能比新的回复晚到，所以脚本要向页面确认哪一条是最后一条。在消息事件里，`document.querySelectorAll` 找不到其他消息的气泡，因此这里使用 `document.body`。没有事件会告知消息已经全部加载。

`content` 是纯文字。`sdk` 没有对它套用显示规则或 Markdown 的功能。

### 一轮失败时 {#failed}

一轮失败时，玩家看到的提示不会有消息事件，由 `generation:outcome` 告知。

## 在消息气泡里加东西 {#bubble}

```js
sdk.on('message:mount', ({ role }) => {
  const body = document.querySelector('[data-chat="message-body"]')
  if (role !== 'ai' || !body || body.querySelector('.more')) return
  const more = document.createElement('button')
  more.className = 'more'
  more.textContent = '多说一点'
  more.onclick = () => {
    sdk.message.send('多说一点。').catch((error) => sdk.debug.log('被拒绝：', error.code))
  }
  body.append(more)
})
```

在消息事件里，`document.querySelector`、`document.querySelectorAll` 和 `document.getElementById` 会先找这条消息的气泡，再找页面上消息以外的部分，不会返回另一条消息的内容。气泡里元素的点击处理函数也是如此。

回复完成时，以及玩家滚动回来时，气泡会重新画一次。所以卡片必须在每一次 `message:mount` 重新加上自己的内容。

卡片的显示规则很多时，可能在 `message:mount` 和 `message:done` 之后才运行完。这时页面会换掉规则画出来的内容，而且不会再发出事件：

- 卡片加在 `message-body` 最后的元素会保留。
- 卡片对规则画出的元素所做的修改会消失，加在上面的处理函数也是。点击要在 `document` 上处理；其他修改要用 `MutationObserver` 监看 `message-body`，内容改变后再做一次。

### 避免重复加上同一个内容 {#once}

[属于消息的脚本](scripts.md#message-scripts)不保证只运行一次。玩家换到另一段对话，或滚动回到先前拿掉的消息时，同一个脚本会再运行，`window` 上“已经运行过”的标记可能已被清除，先前创建的 `MutationObserver` 则仍在工作。

所以加上内容之前，必须先看页面上是不是已经有了，不得只用变量记住。以下脚本给每个 `<div class="choices"></div>` 加上一行说明，重复运行也只有一行：

```html
<script>
(() => {
  const addHint = () => {
    for (const box of document.querySelectorAll('.choices')) {
      if (box.querySelector('.choices-hint')) continue
      const hint = document.createElement('p')
      hint.className = 'choices-hint'
      hint.textContent = '选一个开始'
      box.append(hint)
    }
  }
  addHint()
  if (document.body.dataset.choicesWatched) return
  document.body.dataset.choicesWatched = 'yes'
  new MutationObserver(addHint).observe(document.body, { childList: true, subtree: true })
})()
</script>
```

先停掉上一个 `MutationObserver` 不能代替这项检查：在传统页，它可能在脚本再次运行之前就已经加上一次。

## 改写最新的回复 {#edit}

```js
let reply = null
sdk.on('message:done', ({ role, serverId, content }) => {
  if (role === 'ai') reply = serverId ? { serverId, content } : null
})

const rename = document.createElement('button')
rename.textContent = '改叫她米雅'
sdk.stage.el().append(rename)
sdk.stage.open('content')

rename.onclick = () => {
  if (!reply) return
  sdk.message.edit(reply.serverId, reply.content.replaceAll('莉娜', '米雅'))
    .catch((error) => sdk.debug.log('被拒绝：', error.code))
}
```

只能改写最后一条消息，而且必须是 AI 写的。改写不使用 AI，也不扣积分。

## 常见错误 {#mistakes}

- **等 `send` 返回回答。** Promise 只表示消息已经收下。要使用 `message:done`。
- **在 `await` 之后才发送。** 页面每次都会询问玩家。先发送，其他事之后再做。
- **得到 `UNAUTHORIZED` 后再发送一次。** 玩家已经拒绝。等下一次点击。
- **依照旧回复做事。** 每次打开页面，每一条加载的消息都会再发出 `message:done`。
- **保存 `id`。** 页面重新加载后就不同。要保存 `serverId`。

## 参考 {#reference}

### `sdk.message.send` {#sdk.message.send}

#### 名称

`sdk.message.send` — 用玩家的名义发送消息

#### 语法

```ts
sdk.message.send(text?: string, options?: MessageSendOptions): Promise<void>
```

#### 说明

把 `text` 当成玩家的消息送进聊天。AI 会回答，费用由玩家支付。

这是异步调用。在点击、触摸或按下 Escape 以外的按键时调用，消息会直接发送。其他时候，页面会显示对话框并等待玩家决定。已登录的玩家可以在对话框选择这张卡不必再询问；之后连续 10 条都没有点击或触摸时，页面会再问一次。

Promise 在哪一步完成，取决于 `options`。使用下列任一选项时，Promise 会等平台接受或拒绝这条消息。没有使用时，页面收下消息就完成；之后的拒绝，例如积分不足，只会出现在聊天里和 `generation:outcome`。

#### 参数

- `text` (`string`, 可省略)：消息内容。省略时使用输入框里的文字。
- `options` (`MessageSendOptions`, 可省略)：发送的方式。对象里没有以下任何字段，或传入的不是对象时，会被忽略。
  - `tool`：AI 必须用来作答的[卡片工具](tools.md)名称。和 `tool` 一起传入其他不认得的字段时，会被拒绝。
  - `as`：`'card'` 会标明消息由卡片发送。AI 仍把它当成玩家的消息。
  - `from`：这是哪一个 context 的结果，会显示在消息上。必须同时使用 `as: 'card'`。`context` 是它的 `id`，`instance` 和 `source` 与 `sdk.context.run` 相同。
  - `batch`：`sdk.batch.open` 返回的 `batchId`。回答由那笔预算支付。
  - `messages`：AI 读到的内容，替换聊天历史，用于声明了 `"assembly": "client"` 的卡片。规则和 `sdk.context.run` 的 `messages` 相同。

#### 返回值

Promise，没有值。

#### 错误

- `BATCH_CLOSED`：批次已经关闭、过期或不存在。
- `BUSY`：聊天里的 AI 正在回复，或正在开关 DLC。
- `CONTEXT_UNAVAILABLE`：`from` 的 context 不存在、从来没有使用过，或不让玩家看到。
- `HOST_DENIED`：玩家没有登录。页面会请玩家登录，并保留文字。
- `HOST_DENIED`：这段对话目前不能收消息，或玩家没有接受更换模型。卡片无法分辨这种情形和没有登录。
- `INSUFFICIENT`：玩家或批次的积分不足。只在使用任一选项时出现。
- `INVALID_ARGS`：`text` 不是字符串，或消息是空的。
- `INVALID_ARGS`：选项不合规则、使用 `from` 而没有 `as: 'card'`，或 `options` 有 `tools` 或 `schema` 字段。
- `INVALID_ARGS`：卡片声明了 `"assembly": "client"` 却没有 `messages`，或其他卡片使用了 `messages`。
- `NETWORK`：平台拒绝了这条消息，而原因没有自己的代码。包括 `tool` 没有在卡片里声明，以及在 Agent 模式或多角色卡片使用 `tool`。
- `NOT_SUPPORTED`：页面不能发送消息，例如玩家正在阅读旧的对话。
- `NOT_SUPPORTED`：页面没有卡片工具；或没有 context，却使用了 `as`、`from`、`batch` 或 `messages`。
- `RATE_LIMITED`：60 秒内，点击发送的消息超过 3 条，或没有点击的超过 3 条。
- `UNAUTHORIZED`：玩家在对话框拒绝。

#### 限制

- 60 秒内，点击发送最多 3 条，其他时候最多 3 条。

#### 版本

- 2026-10-06 起提供。

`tool` 需要 `sdk.message.capabilities().tools`。`as`、`from`、`batch` 和 `messages` 需要 `sdk.capabilities().contexts`。方法本身在能运行卡片脚本的页面都有。

#### 注意

- 卡片的消息发送后，玩家已经打好但还没发送的文字会消失。
- 平台在 45 秒内没有响应时，Promise 会完成。

#### 示例

```js
const wait = document.createElement('button')
wait.textContent = '等一个小时'
sdk.stage.el().append(wait)
sdk.stage.open('content')

wait.onclick = () => {
  sdk.message.send('我等了一个小时。')
    .then(() => sdk.debug.log('已发送'))
    .catch((error) => sdk.debug.log('被拒绝：', error.code))
}
```

#### 另见

[`sdk.message.edit`](#sdk.message.edit)、[`message:done`](#message:done)、[发送消息](#send)

### `sdk.message.edit` {#sdk.message.edit}

#### 名称

`sdk.message.edit` — 改写 AI 最新的回复

#### 语法

```ts
sdk.message.edit(id: string, text: string): Promise<void>
```

#### 说明

替换对话最后一条消息的文字，那条消息必须是 AI 已完成的回复。AI 下一轮会读到新的文字。改写不使用 AI，也不扣积分。

这是异步调用。在点击或触摸里调用时会直接运行；其他时候，页面会先询问玩家，和 `sdk.message.send` 相同。页面收下这次改写时 Promise 就完成，这时平台还没有保存。保存之后，旧的气泡会移除，消息重新出现：`message:unmount`、`message:new`、`message:mount`、`message:done`，`id` 是新的。

#### 参数

- `id` (`string`)：消息的 `serverId`，来自消息事件。
- `text` (`string`)：新的文字。

#### 返回值

Promise，没有值。

#### 错误

- `HOST_DENIED`：页面不能改写消息，例如玩家正在阅读旧的对话。
- `INVALID_ARGS`：`id` 或 `text` 不是字符串，或是空的。
- `INVALID_ARGS`：对话已加载的部分没有这个 `id` 的消息。
- `RATE_LIMITED`：60 秒内调用超过 10 次。
- `UNAUTHORIZED`：玩家在对话框拒绝。

#### 限制

- 60 秒内最多 10 次。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 即使没有改写，Promise 也会完成：AI 正在回复，或 `id` 是较早的回复。这时玩家会看到简短的提示。
- 开场白和玩家的消息没有 `serverId`，不能改写。
- 消息改写后，[卡片工具](tools.md)的结果会从那条消息移除。

#### 示例

```js
let latest = null
sdk.on('message:done', ({ role, serverId }) => { if (role === 'ai') latest = serverId })

const quiet = document.createElement('button')
quiet.textContent = '略过这一幕'
sdk.stage.el().append(quiet)
sdk.stage.open('content')

quiet.onclick = () => {
  if (!latest) return
  sdk.message.edit(latest, '一夜无事。')
    .catch((error) => sdk.debug.log('被拒绝：', error.code))
}
```

#### 另见

[`sdk.message.send`](#sdk.message.send)、[`message:done`](#message:done)、[改写最新的回复](#edit)

### `message:new` {#message:new}

#### 名称

`message:new` — 列表加入了一条消息

#### 语法

```ts
sdk.on('message:new', (data: MessageEvent) => void)
```

#### 说明

每加入一条消息发出一次：页面打开或换对话时加载的每一条、之后加载的较旧消息，以及每一条新消息。这时气泡还没有画出来。AI 的回复开始时，`content` 是空的。

#### 参数

- `data` (`MessageEvent`)：这条消息。
  - `id`：消息在这个页面上的名称。页面重新加载后就不同。
  - `role`：玩家是 `user`，AI 是 `ai`。
  - `content`：目前的文字，还没有套用显示规则。
  - `serverId`：AI 已完成的回复在平台上的名称，页面重新加载后不变。玩家的消息、开场白和还没完成的回复是 `null`。
  - `toolCall`：卡片工具的结果，和 `message:done` 相同。只有要求过工具、而且已完成的回复才有。
  - `reason`：没有结果的原因，和 `message:done` 相同。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 较晚注册的处理函数不会收到先前的事件。
- 聊天里的提示，例如积分不足，不是消息，不会发出事件。

#### 示例

```js
sdk.on('message:new', ({ id, role }) => sdk.debug.log(role, id))
```

#### 另见

[`message:mount`](#message:mount)、[`message:done`](#message:done)、[读取 AI 写的内容](#read)

### `message:mount` {#message:mount}

#### 名称

`message:mount` — 消息的气泡画好了

#### 语法

```ts
sdk.on('message:mount', (data: MessageEvent) => void)
```

#### 说明

每次气泡进入页面并准备好时发出：第一次画出来时、AI 的回复完成时，以及玩家滚动回到先前拿掉的气泡时。较晚注册的处理函数，会收到目前在页面上的每一个气泡最后一次的事件。

#### 参数

- `data` (`MessageEvent`)：这条消息，字段和 `message:new` 相同。
  - 见 `message:new`。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 处理函数运行期间，`document.querySelector`、`document.querySelectorAll` 和 `document.getElementById` 会先找这个气泡，不会返回另一条消息的内容。在 `await` 之后或计时器里，会找整个页面。
- 卡片先前在这条消息的气泡里加的内容已经不在。
- 这些事件的顺序不是故事的顺序：玩家向上滚动时才会出现较早的消息。

#### 示例

```js
sdk.on('message:mount', ({ role }) => {
  const body = document.querySelector('[data-chat="message-body"]')
  if (body) body.classList.toggle('from-player', role === 'user')
})
```

#### 另见

[`message:unmount`](#message:unmount)、[`message:new`](#message:new)、[在消息气泡里加东西](#bubble)

### `message:stream` {#message:stream}

#### 名称

`message:stream` — AI 又写了一些内容

#### 语法

```ts
sdk.on('message:stream', (data: { id: string; role: 'user' | 'ai'; content: string }) => void)
```

#### 说明

AI 写作期间，页面每次收到新的文字时发出。发出几次、每次多少字，都未保证。

#### 参数

- `data`：目前的消息。
  - `id`：消息在这个页面上的名称，和 `message:new` 相同。
  - `role`：`ai`。
  - `content`：到目前为止的全部文字，不只是新的部分。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 玩家关闭串流，或回答一次到齐时，没有 `message:stream`，只有 `message:done`。
- 文字可能停在标签或 JSON 的中间。有结构的文字必须在 `message:done` 读取。

#### 示例

```js
sdk.on('message:stream', ({ content }) => sdk.debug.log(content.slice(-20)))
```

#### 另见

[`message:done`](#message:done)、[读取 AI 写的内容](#read)

### `message:done` {#message:done}

#### 名称

`message:done` — 一条消息完成了

#### 语法

```ts
sdk.on('message:done', (data: MessageDoneEvent) => void)
```

#### 说明

这个页面上每一条完成的消息发出一次。AI 的回复在文字写完、被玩家停止或中断时发出。玩家的消息只在随页面加载时发出，发送时没有。较晚注册的处理函数，会收到仍在列表里的每一条完成消息的事件。

#### 参数

- `data` (`MessageDoneEvent`)：这条消息，文字已经确定。
  - `id`：消息在这个页面上的名称，和 `message:new` 相同。
  - `role`：玩家是 `user`，AI 是 `ai`。
  - `content`：最后的文字，还没有套用显示规则，可能是空的。
  - `serverId`：消息在平台上的名称，和 `message:new` 相同。
  - `toolCall`：发送消息时指定的[卡片工具](tools.md#read)的结果。AI 没有给出结果时是 `null`。没有使用工具时没有这个字段。
  - `reason`：`toolCall` 是 `null` 的原因：`unsupported`、`missing`、`multiple_calls` 或 `interrupted`。
  - `reasonCode`：`reason` 的补充：连不上模型是 `service_unavailable`，回复超过长度是 `output_limit`。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 每次打开页面，旧消息也会发出这个事件。卡片不得只凭它计数或发放奖励。
- 离可见范围很远的消息，气泡不在页面上。卡片必须在 `message:mount` 改变气泡，而不是在这里。

#### 示例

```js
sdk.on('message:done', ({ role, content }) => {
  if (role === 'ai') sdk.debug.log(content)
})
```

#### 另见

[`message:stream`](#message:stream)、[`message:mount`](#message:mount)、[`sdk.message.send`](#sdk.message.send)、[读取 AI 写的内容](#read)

### `message:unmount` {#message:unmount}

#### 名称

`message:unmount` — 消息的气泡被拿掉了

#### 语法

```ts
sdk.on('message:unmount', (data: MessageEvent) => void)
```

#### 说明

气泡离开页面之前发出：消息被移除或替换、换到另一段对话，或玩家滚动到离它大约两个画面远的地方。因为滚动而拿掉的气泡，在玩家滚动回来时会重新画出来，并再发出 `message:mount`。最后两条消息和正在写的回复，不会因为滚动而拿掉。

#### 参数

- `data` (`MessageEvent`)：这条消息，字段和 `message:new` 相同。
  - 见 `message:new`。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 属于这个气泡的计时器和动画，卡片必须在这里停止。

#### 示例

```js
const timers = new Map()

sdk.on('message:mount', ({ id }) => {
  clearInterval(timers.get(id))
  timers.set(id, setInterval(() => {}, 1000))
})

sdk.on('message:unmount', ({ id }) => {
  clearInterval(timers.get(id))
  timers.delete(id)
})
```

#### 另见

[`message:mount`](#message:mount)、[在消息气泡里加东西](#bubble)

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
interface ClientMessage {
  role: 'user' | 'assistant'
  content: string
}
```

```ts
interface MessageDoneEvent extends MessageEvent {
  reasonCode?: 'service_unavailable' | 'output_limit'
}
```

```ts
interface MessageEvent extends CardToolOutput {
  id: string
  role: 'user' | 'ai'
  content: string
  serverId: string | null
}
```

```ts
interface MessageSendOptions {
  tool?: string
  as?: 'card'
  from?: {
    context: string
    instance?: string
    source?: string
  }
  batch?: string
  messages?: ClientMessage[]
}
```
