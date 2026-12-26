# 启动、事件与功能检查

页面启动的顺序、脚本怎么接收事件，以及怎么知道页面提供哪些功能。

脚本在页面打开时运行一次。之后发生的每一件事，都由事件告诉脚本。

## 页面打开时的顺序 {#order}

1. 运行卡片的脚本。
2. 页面上的每一条消息：`message:new`、`message:mount`、`message:done`。
3. `ready`。

页面只加载最新的 30 条消息。玩家向上滚动时才会加载较早的消息，并发出同样的事件。需要整个故事的卡片，要读取[对话历史](history.md)。从消息推算状态的卡片，必须[保存结果](saves.md)，因为下次进场时会从不同的消息开始。

玩家换到另一段对话时，页面不会重新加载，脚本也不会再运行：

1. `stage:close`，作者舞台原本打开时才有。
2. `conversation:switch`。
3. 新对话的每一条消息：`message:new`、`message:mount`、`message:done`。

`ready` 只发出一次。脚本里的变量保留原本的值，所以卡片必须自己换掉属于旧对话的内容：

```js
let clues = []
const begin = () => {
  clues = []
  sdk.stage.el().textContent = '还没有线索。'
}
sdk.on('conversation:switch', begin)
sdk.on('message:done', ({ role, content }) => {
  if (role === 'ai' && content.includes('[线索]')) clues.push(content)
  sdk.stage.el().textContent = `${clues.length} 条线索`
})
begin()
sdk.stage.open('content')
```

## 事件 {#events}

| 名称 | 说明 |
|---|---|
| [`back`](layout.md#back) | 玩家按了页面的返回键 |
| [`conversation:switch`](#conversation:switch) | 玩家换到另一段对话 |
| [`dispose`](#dispose) | 页面正在关闭 |
| [`generation:outcome`](generation.md#generation:outcome) | 失败通知出现、改变或消失 |
| [`generation:phase`](generation.md#generation:phase) | AI 进入另一个阶段 |
| [`input:change`](input.md#input:change) | 输入框的文字改变了 |
| [`message:done`](messages.md#message:done) | 一条消息完成了 |
| [`message:mount`](messages.md#message:mount) | 消息的气泡画好了 |
| [`message:new`](messages.md#message:new) | 列表加入了一条消息 |
| [`message:stream`](messages.md#message:stream) | AI 又写了一些内容 |
| [`message:unmount`](messages.md#message:unmount) | 消息的气泡被拿掉了 |
| [`model:change`](generation.md#model:change) | 模型、费用或能力改变了 |
| [`ready`](#ready) | 页面上的消息已经画好 |
| [`share:change`](share.md#share:change) | sdk.share 的内容改变了 |
| [`stage:close`](layout.md#stage:close) | 平台关闭了作者舞台 |
| [`state:change`](state.md#state:change) | 卡片数值改变了 |
| [`theme:change`](styles.md#theme:change) | 页面在深色与浅色之间切换了 |

- 处理函数得到一个参数 `data`，或没有参数。
- 一个处理函数发生错误时，其他的照常运行。
- 处理函数不能移除，到页面关闭为止都有效。没有 `sdk.off` 和 `sdk.once`。
- 使用表格里没有的名称不会出错，但它的处理函数永远不会运行。
- 平台显示在消息之间的通知不会发出事件。

事件发生之后仍然可以加上处理函数。这时，页面上的每一条消息会再以 `message:mount` 和 `message:done` 调用它，`state:change` 则以现在的数值调用一次。其他事件不会重复。

## 使用之前先检查 {#detect}

不是每个页面都提供全部的功能。编辑器的预览比真正的对话少，打开很久的页面也可能没有较新的功能。检查方法有以下几种：

| 功能 | 检查方法 |
|---|---|
| 多个 AI、事件流、模型菜单 | [`sdk.capabilities()`](#sdk.capabilities) |
| 卡片工具 | `sdk.message.capabilities().tools` |
| 对话历史 | `sdk.history.capabilities().available` |
| 其他 | 直接调用，并处理错误 `HOST_DENIED` 和 `NOT_SUPPORTED` |

```js
const can = sdk.capabilities?.() ?? {}
sdk.stage.el().textContent = can.contexts ? '每位客人各自思考。' : '由一位旁白替所有人说话。'
sdk.stage.open('content')
```

## 常见错误 {#mistakes}

- **换对话之后等 `ready`。** 它不会再发出。要使用 `conversation:switch`。
- **在处理函数里再加上处理函数。** 每次调用都会多一个，而且全部都会运行。要在开始时加上一次。
- **在 `dispose` 里存档。** 页面已经在关闭，请求可能送不出去。要在数值改变时存档。

## 参考 {#reference}

### `sdk.on` {#sdk.on}

#### 名称

`sdk.on` — 接收事件

#### 语法

```ts
sdk.on(event: string, handler: (payload?: unknown) => void): void
```

#### 说明

每次发出这个事件时，调用处理函数。同一个事件有几个处理函数时，依照加上的顺序运行。

#### 参数

- `event` (`string`)：事件的名称。参见[表格](#events)。
- `handler` (`(payload?: unknown) => void`)：处理函数。它得到事件的 `data`，或没有参数。

#### 错误

没有。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 对于 `message:mount`、`message:done` 和 `state:change`，已经发生过的部分可能会在 `sdk.on` 返回之前就调用处理函数。

#### 示例

```js
sdk.on('message:done', ({ role, content }) => {
  if (role === 'ai') sdk.debug.log('回复的长度：', content.length)
})
```

#### 另见

[`ready`](#ready)、[`message:done`](messages.md#message:done)、[事件](#events)

### `ready` {#ready}

#### 名称

`ready` — 页面上的消息已经画好

#### 语法

```ts
sdk.on('ready', () => void)
```

#### 说明

打开页面时已有的消息，全部的事件都发出之后，发出一次。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 之后才加上的处理函数不会运行。显示规则里的脚本一定在这个事件之前运行。

#### 示例

```js
sdk.on('ready', () => {
  sdk.stage.el().textContent = '欢迎。'
  sdk.stage.open('content')
})
```

#### 另见

[`sdk.on`](#sdk.on)、[`conversation:switch`](#conversation:switch)、[页面打开时的顺序](#order)

### `conversation:switch` {#conversation:switch}

#### 名称

`conversation:switch` — 玩家换到另一段对话

#### 语法

```ts
sdk.on('conversation:switch', (data: { conversationId: string } | undefined) => void)
```

#### 说明

打开、复制或开始一段对话之后，新对话的消息画出来之前发出。这时作者舞台已经关闭。

#### 参数

- `data`：新的对话。新对话还没有 `id` 时没有这个参数。
  - `conversationId`：对话的 `id`，和 `sdk.archive.list()` 返回的相同。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 注意

- `sdk.save` 的数值属于玩家和这张卡，不属于某一段对话，这时不会改变。

#### 示例

```js
sdk.on('conversation:switch', (data) => {
  sdk.debug.log(data ? '现在是 ' + data.conversationId : '一段新的对话')
})
```

#### 另见

[`sdk.archive.open`](archives.md#sdk.archive.open)、[`sdk.archive.start`](archives.md#sdk.archive.start)、[每段对话各有自己的进度](saves.md#per-conversation)

### `dispose` {#dispose}

#### 名称

`dispose` — 页面正在关闭

#### 语法

```ts
sdk.on('dispose', () => void)
```

#### 说明

页面关闭或卡片重新加载时发出。还没有结束的请求会放弃。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 浏览器或手机自行结束页面时，未保证会发出。

#### 示例

```js
const clock = setInterval(() => {}, 1000)
sdk.on('dispose', () => clearInterval(clock))
```

#### 另见

[经常存档又不超过次数上限](saves.md#save-often)

### `sdk.capabilities` {#sdk.capabilities}

#### 名称

`sdk.capabilities` — 查询这个页面提供哪些功能

#### 语法

```ts
sdk.capabilities(): { contexts: boolean; channels: boolean; modelPicker: boolean; runningBubble: boolean; rooms: boolean; roomAi: boolean; roomAsk: boolean }
```

#### 说明

这是同步调用。页面打开期间，数值可能改变，要在需要时读取。

多人卡还要分别检查 `rooms`、`roomAi` 和 `roomAsk`。参见[多人房间](rooms.md)。

#### 返回值

对象，每项功能是 `true` 或 `false`。

- `contexts`：卡片可以自己调用 AI：[`sdk.context`](contexts.md)、`sdk.batch`、`sdk.main` 和 `sdk.state.set`。
- `channels`：[事件流](channel.md) `sdk.channel`，以及 `sdk.context.drop`。
- `modelPicker`：`sdk.context.pickModel`。
- `runningBubble`：`sdk.context.showRunning`。

#### 错误

没有。

#### 版本

- 2026-11-17 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 不在这里的功能，有[其他的检查方法](#detect)。

#### 示例

```js
const { contexts, modelPicker } = sdk.capabilities()
sdk.debug.log('多个 AI：', contexts, '模型菜单：', modelPicker)
```

#### 另见

[使用之前先检查](#detect)、[`sdk.message.capabilities`](tools.md#sdk.message.capabilities)、[`sdk.history.capabilities`](history.md#sdk.history.capabilities)

### `sdk.version` {#sdk.version}

#### 名称

`sdk.version` — sdk 的版本

#### 语法

```ts
sdk.version: string
```

#### 说明

字符串，值是 `1`。增加新功能时这个值不会改变，所以不能用它判断页面提供什么。

#### 错误

没有。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 示例

```js
sdk.debug.log(sdk.version)
```

#### 另见

[`sdk.capabilities`](#sdk.capabilities)、[使用之前先检查](#detect)

### `sdk.debug.log` {#sdk.debug.log}

#### 名称

`sdk.debug.log` — 写到调试面板

#### 语法

```ts
sdk.debug.log(...args: unknown[]): void
```

#### 说明

在[调试面板](scripts.md#debug)加上一行。没有打开面板的页面不会有任何反应，所以发布的卡片可以保留这些调用。

#### 参数

- `args` (`unknown[]`)：任意个数的值。对象会写成 JSON。

#### 错误

没有。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 示例

```js
sdk.debug.log('金币：', { gold: 3, silver: 12 })
```

#### 另见

[找出错误](scripts.md#debug)
