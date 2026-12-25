# 卡片数值

用 `sdk.state` 读取剧情需要记准的数值，例如金钱或好感度，显示出来，并从脚本改变。

卡片数值是卡片声明、由聊天里的 AI 持续更新的数据：金钱、好感度、物品、目前的地点。AI 每一轮都会读到目前的数值，并记下剧情造成的改变。每次改变都属于某一条消息，所以在聊天里回到先前的消息，数值也会跟着回去。

剧情必须知道的内容用卡片数值；跨对话属于玩家的内容用[存档](saves.md)。

## 声明数值 {#declare}

在卡片文件夹放 `variables.json`：

```json
{
  "convention": "plain",
  "data": { "money": 120, "place": "港口", "lina": { "affection": 50 } }
}
```

`data` 是对话开始时的数值：写成 JSON 最多 16 KiB、8 层、400 个 key，单一文字最多 2 KiB。可以另外附上 `variables.md`，告诉 AI 每个数值的意思，以及什么会改变它。

## 显示数值 {#show}

```js
const money = document.createElement('p')
sdk.stage.el().append(money)
sdk.stage.open('content')

function show(now) {
  money.textContent = now ? `金钱：${now.data.money}` : ''
}

show(sdk.state.get())
sdk.on('state:change', show)
```

要先用 `sdk.state.get()` 画一次。对话只有开始时的数值时，页面打开不会发出事件。

## 从脚本改变数值 {#change}

```js
let values = { money: 0 }
const read = () => { values = sdk.state.get()?.data ?? { money: 0 } }
read()
sdk.on('state:change', (state) => { values = state.data })
sdk.on('conversation:switch', read)

let last = Promise.resolve()
function spend(cost) {
  const job = last.then(async () => {
    if (values.money < cost) return false
    const result = await sdk.state.set({ money: values.money - cost })
    values = result.data
    return true
  })
  last = job.then(() => {}, () => {})
  return job
}

Promise.all([spend(20), spend(5)])
  .then(() => sdk.debug.log('剩下的钱：', values.money))
  .catch((error) => sdk.debug.log('被拒绝：', error.code))
```

`spend` 会等前一笔完成，所以连点两下时两笔都会扣款。玩家付不起时返回 `false`。

聊天的 AI 在下一轮会读到新的数值，页面则不会：`sdk.state.get()` 会保持旧的数值，直到之后的回复改变了某个数值，或页面重新加载这段对话；`state:change` 也不会发出。所以示例留下 `set` 返回的 `data`，下一笔从它开始算。如果改用 `sdk.state.get()`，第二笔会盖掉第一笔。AI 回复后由 `state:change` 带来新的数值，换到另一段对话时由 `conversation:switch` 重新读取。

## 常见错误 {#mistakes}

- **`set` 之后读取 `sdk.state.get()`。** 返回的仍是旧的数值。要使用 `set` 返回的 `data`。
- **在回复途中改变数值。** AI 这时也在改变数值，所以 `set` 会得到 `BUSY`。请玩家等回复结束后再试，或等 `generation:phase` 变成 `idle`。
- **同时开始两笔改变。** 两笔都从相同的数值算起，后一笔会盖掉前一笔。发出一笔，等它完成，再算下一笔。
- **加入没有声明的 key。** 结构由 `variables.json` 固定。会增加项目的内容，例如物品，要声明成空对象 `{}`。
- **没有检查就读取 `data`。** 没有数值的卡片，`sdk.state.get()` 是 `null`。

## 参考 {#reference}

### `sdk.state.get` {#sdk.state.get}

#### 名称

`sdk.state.get` — 读取目前的卡片数值

#### 语法

```ts
sdk.state.get(): CardStatePayload | null
```

#### 说明

返回目前生效的数值：最近一条记下数值的消息的那一份，或对话开始时的数值。这是同步调用，不会发送请求。每次调用都返回新的副本。

#### 返回值

目前的数值；卡片没有数值时是 `null`。

- `messageId`：记下这份数值的消息。对话开始时的数值是 `null`。
- `data`：数值，结构和 `variables.json` 的 `data` 相同。
- `changes`：这条消息改变了什么。每一项有 `op` 与 `path`，已知时还有 `key`、`old`、`new` 与 `reason`。

#### 错误

没有。

#### 版本

- 2026-11-09 起提供。

能运行卡片脚本的页面都有。

#### 注意

- `sdk.state.set` 写入的数值，要等之后的回复改变了数值，或页面重新加载这段对话，才会出现在这里。

#### 示例

```js
const now = sdk.state.get()
sdk.debug.log(now ? now.data : '这张卡没有数值')
```

#### 另见

[`sdk.state.of`](#sdk.state.of)、[`sdk.state.set`](#sdk.state.set)、[`state:change`](#state:change)

### `sdk.state.of` {#sdk.state.of}

#### 名称

`sdk.state.of` — 读取某条消息当时的数值

#### 语法

```ts
sdk.state.of(messageId: string): CardStatePayload | null
```

#### 说明

返回某条消息当时生效的数值：它自己记下的那一份，或在它之前最近的一份。这是同步调用，不会发送请求。

#### 参数

- `messageId` (`string`)：页面上某条消息的 `id` 或 `serverId`。

#### 返回值

数值，形式和 `sdk.state.get` 相同；页面没有这条消息，或卡片没有数值时是 `null`。

- 字段和 `sdk.state.get` 相同。

#### 错误

没有。

#### 版本

- 2026-11-09 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 页面还没加载的消息会得到 `null`。较旧的消息在玩家往上滚动时加载。

#### 示例

```js
sdk.on('message:done', ({ id }) => {
  const then = sdk.state.of(id)
  if (then) sdk.debug.log(then.changes)
})
```

#### 另见

[`sdk.state.get`](#sdk.state.get)、[`state:change`](#state:change)

### `sdk.state.set` {#sdk.state.set}

#### 名称

`sdk.state.set` — 改变卡片数值

#### 语法

```ts
sdk.state.set(patch: Record<string, unknown>): Promise<{ data: unknown; changes: unknown[]; seq: number }>
```

#### 说明

在玩家最近一条消息的位置，替换指定路径的数值。这是异步调用，不使用 AI，也不扣积分。所有路径会一起改变，或全部不变。

#### 参数

- `patch` (`Record<string, unknown>`)：普通对象，从路径对应到新的数值。路径是 key，或用 `.` 连起来的几个 key，列表里的位置写成 `[0]`：`money`、`lina.affection`、`quests[0]`。

#### 返回值

Promise。平台保存数值之后完成。

- `data`：改变之后的全部数值。
- `changes`：这一轮改变了什么，包括同一轮较早的改变。
- `seq`：这份数值在聊天里属于哪个位置。

#### 错误

- `BUSY`：聊天里的 AI 正在回复。
- `CONTEXT_UNAVAILABLE`：页面还没有对话。
- `INVALID_ARGS`：`patch` 是空的、不是普通对象，或写成 JSON 超过 16 KiB。
- `INVALID_ARGS`：路径不存在、数值的类型和原本不同，或结构固定的对象会多出或少掉 key。
- `INVALID_ARGS`：数值会超过 `variables.json` 的限制。
- `INVALID_ARGS`：卡片没有数值。
- `NETWORK`：请求失败，或没有收到响应。可以用同样的数值再设置一次。
- `NOT_SUPPORTED`：页面没有 context，或平台已经把它关闭。
- `RATE_LIMITED`：短时间内调用太多次。这次调用没有做任何事。有 `error.data.retryAfter` 时，等那么多秒再试。

#### 限制

- `patch`：写成 JSON 最多 16 KiB。

#### 版本

- 2026-11-17 起提供。

检查 `sdk.capabilities().contexts`。是 `false` 时，这个方法会以 `NOT_SUPPORTED` 拒绝。

#### 注意

- 页面不会收到这次改变：不会发出 `state:change`；在之后的回复改变了数值，或页面重新加载这段对话之前，`sdk.state.get()` 返回的仍是旧的数值。卡片必须用返回的 `data` 计算下一次改变。
- `set` 是写入数值，不是加上数值。卡片必须等一次调用完成，再计算下一次。
- 命令行工具的预览在 `sdk.state.set` 之后会发出 `state:change`，聊天页不会。

#### 示例

```js
async function buyTwice() {
  const now = sdk.state.get()
  if (!now) return
  const first = await sdk.state.set({ place: '市场', money: now.data.money - 20 })
  const second = await sdk.state.set({ money: first.data.money - 5 })
  sdk.debug.log(second.data.money)
}

buyTwice().catch((error) => sdk.debug.log('被拒绝：', error.code))
```

#### 另见

[`sdk.state.get`](#sdk.state.get)、[从脚本改变数值](#change)

### `state:change` {#state:change}

#### 名称

`state:change` — 卡片数值改变了

#### 语法

```ts
sdk.on('state:change', (data: CardStatePayload) => void)
```

#### 说明

页面收到某条消息记下的数值时发出，每一条这样的消息一次，依照顺序。在那之后才注册的处理函数，会立刻收到最后一次的事件。

先前的消息被改写或移除时，会为每一条仍有数值的消息重新发出一次，目前的数值在最后。玩家换到另一段对话时，如果卡片有数值，会以对话开始时的数值发出一次。

#### 参数

- `data` (`CardStatePayload`)：这份数值。
  - `messageId`：记下数值的消息。对话开始时的数值是 `null`。
  - `data`：数值，结构和 `variables.json` 的 `data` 相同。
  - `changes`：这条消息改变了什么，和 `sdk.state.get` 相同。对话开始时的数值是空数组。

#### 版本

- 2026-11-09 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 页面打开时，如果还没有任何消息记下数值，不会发出事件。卡片必须用 `sdk.state.get()` 读一次。
- 加载较旧的消息不会发出这个事件。
- `sdk.state.set` 不会发出这个事件。

#### 示例

```js
sdk.on('state:change', ({ data, changes }) => {
  for (const change of changes) sdk.debug.log(change.path, change.old, change.new)
  sdk.debug.log(data)
})
```

#### 另见

[`sdk.state.get`](#sdk.state.get)、[`sdk.state.set`](#sdk.state.set)

## 类型 {#types}

```ts
interface CardStateChange {
  op: string
  path: string
  key?: string
  old?: unknown
  new?: unknown
  reason?: string
}
```

```ts
interface CardStatePayload {
  messageId: string | null
  data: unknown
  changes: CardStateChange[]
}
```
