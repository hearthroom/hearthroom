# 模型与回复状态

显示由哪个模型回答、AI 正在做什么，以及回复为什么失败。

一次回复可能需要几秒到几分钟。隐藏消息的卡片可以用这些功能告诉玩家事情正在进行。

## 显示 AI 正在做什么 {#progress}

```js
const words = { idle: '可以输入', preparing: '发送中', summarizing: '整理剧情', thinking: '思考中', writing: '书写中' }
const line = document.createElement('p')
sdk.stage.el().append(line)
sdk.stage.open('content')
const show = ({ phase }) => { line.textContent = words[phase] }
show(sdk.generation.get())
sdk.on('generation:phase', show)
```

| `phase` | 说明 |
|---|---|
| `idle` | 没有正在进行的回复。 |
| `preparing` | 消息已经发送，还没有收到任何内容。 |
| `summarizing` | 平台在回复开始之前整理到目前为止的剧情，可能需要几十秒。 |
| `thinking` | 模型正在思考，正文还没有开始。 |
| `writing` | 正在收到正文。 |

一次回复可能略过其中几个阶段。这些阶段只说明聊天里的回复，不包括 [`sdk.context`](contexts.md) 的调用。

## 回复失败时 {#outcome}

页面会在消息下方显示附有按钮的通知。`outcome` 有同样的文字和按钮，所以使用自己画面的卡片可以显示在画面里：

```js
const box = document.createElement('div')
sdk.stage.el().append(box)
sdk.stage.open('content')
const show = (outcome) => {
  box.replaceChildren()
  if (!outcome) return
  box.append(outcome.label, document.createElement('br'), outcome.sub)
  for (const { action, label } of outcome.actions) {
    const button = document.createElement('button')
    button.textContent = label
    button.onclick = () => sdk.generation.act(action).catch((error) => sdk.debug.log('被拒绝：', error.code))
    box.append(button)
  }
}
show(sdk.generation.get().outcome)
sdk.on('generation:outcome', show)
```

| `kind` | 说明 |
|---|---|
| `model-error` | 模型发生错误。 |
| `network-error` | 连接失败。 |
| `server-error` | 平台发生错误。 |
| `rate-limit` | 请求太频繁。 |
| `quota` | 积分不足。 |
| `filtered` | 模型拒绝了内容。 |
| `length-cap` | 回复到达长度上限。 |
| `stopped` | 玩家停止了回复。 |
| `compact-retryable` | 整理剧情失败。 |
| `outcome-unconfirmed` | 还不知道结果，稍后会自动出现。没有按钮。 |
| `interrupted` | 准备过程中断，可以从那里继续。 |

`switch-model`、`switch-lane`、`model-settings`、`capacity` 和 `edit-message` 会打开页面的窗口，显示在卡片的画面上方。其他动作会直接开始。

以后可能增加新的种类。遇到卡片不认得的种类时，要显示 `label` 和 `sub`。

## 常见错误 {#mistakes}

- **用计时器按通知的按钮。** `sdk.generation.act` 只在玩家点击时有效。
- **把 `cost` 和数字比较。** 它是文字，也可能是范围，例如 `127–251`。
- **依照模型的名称判断。** 名称会改变。要读取 `capabilities`。

## 参考 {#reference}

### `sdk.model.get` {#sdk.model.get}

#### 名称

`sdk.model.get` — 读取玩家选择的模型

#### 语法

```ts
sdk.model.get(): { name: string; cost: string; capabilities: ModelCapabilities }
```

#### 说明

这是同步调用。

#### 返回值

对象。

- `name`：页面显示的模型名称。页面还不知道时是空的。
- `cost`：下一次回复预估使用的积分，是文字，可能是范围。页面还不知道时是空的。
- `capabilities`：模型的能力，每一项是 `supported`、`unsupported` 或 `unknown`。
- `capabilities.tools`：模型可以使用[卡片工具](tools.md)。
- `capabilities.forcedTools`：可以要求模型一定要使用某个工具。带有 `tool` 的消息需要这一项和 `tools`。
- `capabilities.jsonSchema`：模型可以依照指定的 JSON 格式回答。
- `capabilities.imageInput`：模型可以读取图片。

#### 错误

没有。

#### 版本

- 2026-10-08 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 卡片不能更换聊天使用的模型。玩家用输入区的模型按钮选择。

#### 示例

```js
const { name, cost, capabilities } = sdk.model.get()
sdk.debug.log(name, cost, capabilities.forcedTools)
```

#### 另见

[`model:change`](#model:change)、[要求作答](tools.md#ask)、[context 的模型与费用](context-models.md)

### `model:change` {#model:change}

#### 名称

`model:change` — 模型、费用或能力改变了

#### 语法

```ts
sdk.on('model:change', (data: { name: string; cost: string; capabilities: ModelCapabilities }) => void)
```

#### 说明

玩家选择另一个模型时，以及下一次回复的预估积分改变时发出。

#### 参数

- `data`：新的内容，和 `sdk.model.get()` 返回的相同。
  - `name`：模型的名称。
  - `cost`：下一次回复预估使用的积分，是文字。
  - `capabilities`：模型的能力。

#### 版本

- 2026-10-08 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 预估积分会随对话增加，所以每次回复之后都可能发出这个事件。

#### 示例

```js
sdk.on('model:change', ({ name, cost }) => sdk.debug.log(name, cost))
```

#### 另见

[`sdk.model.get`](#sdk.model.get)

### `sdk.generation.get` {#sdk.generation.get}

#### 名称

`sdk.generation.get` — 读取 AI 正在做什么

#### 语法

```ts
sdk.generation.get(): { phase: 'idle' | 'preparing' | 'summarizing' | 'thinking' | 'writing'; since: number; outcome: TurnOutcome | null }
```

#### 说明

这是同步调用。

#### 返回值

对象。

- `phase`：`idle`、`preparing`、`summarizing`、`thinking` 或 `writing`。参见[表格](#progress)。
- `since`：这个阶段开始的时间，毫秒，和 `Date.now()` 的计时方式相同。
- `outcome`：上一次回复怎么失败的。正常结束或正在回复时是 `null`。
- `outcome.kind`：失败的种类。参见[表格](#outcome)。
- `outcome.label`：通知的标题，使用玩家的语言。
- `outcome.sub`：通知的内容。
- `outcome.actions`：通知的按钮。每个有 `sdk.generation.act` 使用的 `action`，以及 `label`。

#### 错误

没有。

#### 版本

- 2026-10-08 起提供。

能运行卡片脚本的页面都有。

#### 示例

```js
const { phase, since } = sdk.generation.get()
sdk.debug.log(phase, Math.round((Date.now() - since) / 1000), '秒')
```

#### 另见

[`generation:phase`](#generation:phase)、[`generation:outcome`](#generation:outcome)、[`sdk.generation.act`](#sdk.generation.act)

### `sdk.generation.act` {#sdk.generation.act}

#### 名称

`sdk.generation.act` — 按下失败通知的按钮

#### 语法

```ts
sdk.generation.act(action: string): Promise<void>
```

#### 说明

效果和玩家按下页面上的按钮相同。重试时不会再发送一次消息。

#### 参数

- `action` (`string`)：`outcome.actions[].action` 的其中一个。全部的名称：`retry`, `continue`, `switch-model`, `model-settings`, `capacity`, `refresh`, `retry-stream-off`, `edit-message`, `switch-lane`, `resend-traditional`。

#### 返回值

Promise，在页面接受这个动作时完成，不会等到回复写完。

#### 错误

- `BUSY`：正在回复。
- `HOST_DENIED`：这个页面没有回复的按钮。
- `INVALID_ARGS`：`action` 不是字符串，或现在的通知没有这个按钮。
- `NOT_SUPPORTED`：这个页面不能发送消息。
- `RATE_LIMITED`：60 秒内调用超过 3 次。
- `UNAUTHORIZED`：不是在玩家点击时调用。

#### 限制

- 60 秒内最多 3 次。

#### 版本

- 2026-10-09 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 新的回复会扣积分，和页面上的按钮相同。

#### 示例

```js
const again = document.createElement('button')
again.textContent = '再试一次'
again.onclick = () => {
  const can = sdk.generation.get().outcome?.actions.some(({ action }) => action === 'retry')
  if (can) sdk.generation.act('retry').catch((error) => sdk.debug.log('被拒绝：', error.code))
}
sdk.stage.el().append(again)
sdk.stage.open('content')
```

#### 另见

[`sdk.generation.get`](#sdk.generation.get)、[`generation:outcome`](#generation:outcome)

### `generation:phase` {#generation:phase}

#### 名称

`generation:phase` — AI 进入另一个阶段

#### 语法

```ts
sdk.on('generation:phase', (data: { phase: 'idle' | 'preparing' | 'summarizing' | 'thinking' | 'writing'; since: number }) => void)
```

#### 说明

每次改变时发出一次。

#### 参数

- `data`：新的阶段。
  - `phase`：阶段的名称。参见[表格](#progress)。
  - `since`：开始的时间，毫秒。

#### 版本

- 2026-10-08 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 之后才加上的处理函数，不会得到现在的阶段。要先读取 `sdk.generation.get()`。

#### 示例

```js
sdk.on('generation:phase', ({ phase }) => sdk.debug.log(phase))
```

#### 另见

[`sdk.generation.get`](#sdk.generation.get)、[`message:stream`](messages.md#message:stream)

### `generation:outcome` {#generation:outcome}

#### 名称

`generation:outcome` — 失败通知出现、改变或消失

#### 语法

```ts
sdk.on('generation:outcome', (data: TurnOutcome | null) => void)
```

#### 说明

失败之后开始新的回复时，以 `null` 发出。

#### 参数

- `data` (`TurnOutcome | null`)：通知的内容。没有通知时是 `null`。
  - `kind`：失败的种类。参见[表格](#outcome)。
  - `label`：通知的标题。
  - `sub`：通知的内容。
  - `actions`：通知的按钮。

#### 版本

- 2026-10-09 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 之后才加上的处理函数，不会得到现在的通知。要先读取 `sdk.generation.get().outcome`。

#### 示例

```js
sdk.on('generation:outcome', (outcome) => sdk.debug.log(outcome ? outcome.kind : '没有失败'))
```

#### 另见

[`sdk.generation.get`](#sdk.generation.get)、[`sdk.generation.act`](#sdk.generation.act)

## 类型 {#types}

```ts
type CapabilityState = 'supported' | 'unsupported' | 'unknown'
```

```ts
interface ModelCapabilities {
  tools: CapabilityState
  forcedTools: CapabilityState
  jsonSchema: CapabilityState
  imageInput: CapabilityState
}
```

```ts
interface TurnOutcome {
  kind: string
  label: string
  sub: string
  actions: Array<{
    action: string
    label: string
  }>
}
```
