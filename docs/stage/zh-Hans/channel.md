# 让多个 AI 共享一条事件流

用 `sdk.channel` 把游戏里发生的事写一次，让每个座位的 AI 只读到它可以知道的部分。

一场有几个座位的游戏里，每个 AI 跟着同一串事件，但不是每件事都能让所有 AI 知道。事件流是这段对话里一份有顺序的列表。脚本把每个事件写一次，并标明谁看得到；读取事件流的 context 会拿到属于它的部分作为历史，卡片不必替每个座位重复一遍。

## 声明谁看得到什么 {#declare}

声明的 `history` 写成 `"from": "channel"`，这个 context 就会读取事件流。其他字段和[普通的 context](contexts.md#declare) 相同。

```json
{
  "id": "seat",
  "name": "座位",
  "preset": "contexts/seat.preset.json",
  "history": {
    "from": "channel",
    "select": { "audience": ["all", "wolves"], "kinds": ["speech", "vote", "dawn"] },
    "render": "{{speaker}}: {{text}}",
    "fold": { "marker": "dawn" }
  }
}
```

| 字段 | 说明 |
|---|---|
| `select.audience` | 1 到 16 个标签。其中任何一个也在事件的 `audience` 里，这个 context 就看得到那个事件。 |
| `select.kinds` | 最多 32 种事件。省略时是全部。 |
| `render` | 一个事件怎么写给 AI 看，最多 512 字节。必须包含 `{{text}}`，也可以用 `{{speaker}}` 和 `{{kind}}`。 |
| `fold.marker` | 一种事件。写入这种事件后，会替换先前的事件，范围是 `audience` 被它涵盖的那些，例如用天亮时的摘要替换整晚的经过。 |

`all`、`wolves` 这些标签由你自己命名。一份声明只有一个 `select`，所以有两个阵营的游戏需要两份声明。

## 写入事件，让座位回答 {#write}

```js
async function wolvesTalk() {
  await sdk.channel.append([
    { kind: 'speech', audience: ['all'], speaker: '主持人', text: '天黑了。' },
    { kind: 'speech', audience: ['wolves'], speaker: '莉娜', text: '别选西奥。' },
  ])
  return sdk.context.run('seat', {}, { instance: 'theo', label: '西奥' })
}

if (sdk.capabilities().channels) {
  wolvesTalk()
    .then((result) => sdk.debug.log(result.text))
    .catch((error) => sdk.debug.log('被拒绝：', error.code))
}
```

每次 `run` 会加上这个实例上一次调用之后写入的事件，再加上 `vars`；空的 `vars` 不会加入。回答会进入这个实例的历史，但不会进入事件流：要让其他座位听到，脚本必须把它写成事件。

## 存档与读档 {#save-points}

`checkpoint` 记下事件流目前的位置，返回一个令牌。把令牌和游戏的其他内容一起存档。

```js
async function saveGame(state) {
  const { token } = await sdk.channel.checkpoint()
  await sdk.save.set('game', { state, token })
}

async function loadGame() {
  const game = sdk.save.get('game')
  if (!game) return null
  try {
    await sdk.channel.restore(game.token)
  } catch (error) {
    if (error.code !== 'CONTEXT_UNAVAILABLE') throw error
    await sdk.channel.restore(null)
  }
  return game.state
}

if (sdk.capabilities().channels) {
  saveGame({ day: 1 })
    .then(loadGame)
    .then((state) => sdk.debug.log(state))
    .catch((error) => sdk.debug.log('被拒绝：', error.code))
}
```

存档属于卡片，令牌属于一段对话。玩家在另一段对话读档时，`restore` 会得到 `CONTEXT_UNAVAILABLE`；示例这时改用空的事件流，配上存档里的游戏状态继续。

## 事件保留多久 {#lifetime}

目前的位置或任何一个存档点还到得了的事件会保留，其余的会删除。

玩家在聊天里改写或回到先前的消息时，那条消息之后写入的事件会移除。聊天里的 AI 正在回复时写入的事件，属于那一轮。复制出来的对话从空的事件流开始。

## 常见错误 {#mistakes}

- **用错标签写入秘密。** 谁看得到在写入时就固定了，`append` 之前要先检查。
- **以为座位之间听得到彼此。** 脚本把回答写成事件之后，其他座位才看得到。
- **以为玩家看不到事件流。** 事件是脚本在玩家的浏览器里写入的，开发者工具看得到。

## 参考 {#reference}

### `sdk.channel.append` {#sdk.channel.append}

#### 名称

`sdk.channel.append` — 把事件写入事件流

#### 语法

```ts
sdk.channel.append(events: ChannelEvent | ChannelEvent[], options?: { source?: string }): Promise<{ seq: number }>
```

#### 说明

把一个事件，或依照顺序把几个事件，加到事件流的最后。这是异步调用，不使用 AI，也不扣积分。同一次调用的事件会全部写入，或全部不写入。

context 从下一次 `run` 开始看得到这些事件，运行中的调用看不到。

#### 参数

- `events` (`ChannelEvent | ChannelEvent[]`)：一个事件，或 1 到 64 个事件的数组。
  - `kind`：事件的种类：1 到 48 个英文字母、数字、`_` 或 `-`。
  - `audience`：谁看得到：1 到 16 个标签，每个是 1 到 64 个英文字母、数字、`_` 或 `-`。
  - `speaker`：说话的人，最多 64 个字。可以省略。
  - `text`：AI 读到的文字，最多 2,048 字节。
  - `meta`：给脚本用的普通对象，写成 JSON 最多 512 字节。AI 不会读到。可以省略。
- `options` (可省略)：哪一条事件流。
  - `source`：DLC 的 `workshopId`，代表那个 DLC 的事件流。省略时是卡片的事件流。

#### 返回值

Promise。事件写入之后完成。

- `seq`：最后写入的事件的编号。编号只会变大。

#### 错误

- `CONTEXT_UNAVAILABLE`：页面还没有对话，或 `source` 的 DLC 没有激活。
- `INVALID_ARGS`：事件不符合上面的规则，或 `options` 有不存在的名称。
- `INVALID_ARGS`：没有任何事件，或超过 64 个。
- `LIMIT_REACHED`：事件流会超过 20,000 个事件。
- `NETWORK`：请求失败，或没有收到响应。这时无法得知事件有没有写入，再发送一次可能会写入两次。
- `NOT_SUPPORTED`：`sdk.capabilities().channels` 是 `false`。
- `RATE_LIMITED`：短时间内调用太多次。这次调用没有做任何事。有 `error.data.retryAfter` 时，等那么多秒再试。

#### 限制

- 每次调用 64 个事件。
- 一条事件流 20,000 个事件。

#### 版本

- 2026-12-19 起提供。

检查 `sdk.capabilities().channels`。是 `false` 时，这个方法会以 `NOT_SUPPORTED` 拒绝。

#### 注意

- 写入的事件不能修改。要更正，就再写一个事件。
- 顺序重要时，卡片必须等一次 `append` 完成，再调用下一次。

#### 示例

```js
if (sdk.capabilities().channels) {
  sdk.channel.append({ kind: 'vote', audience: ['all'], speaker: '西奥', text: '我投莉娜。', meta: { target: 'lina' } })
    .then(({ seq }) => sdk.debug.log(seq))
    .catch((error) => sdk.debug.log('被拒绝：', error.code))
}
```

#### 另见

[`sdk.context.run`](contexts.md#sdk.context.run)、[`sdk.channel.checkpoint`](#sdk.channel.checkpoint)、[声明谁看得到什么](#declare)

### `sdk.channel.checkpoint` {#sdk.channel.checkpoint}

#### 名称

`sdk.channel.checkpoint` — 记下事件流目前的位置

#### 语法

```ts
sdk.channel.checkpoint(options?: { source?: string }): Promise<{ token: string }>
```

#### 说明

记下事件流现在的位置，返回它的令牌。事件流本身不变。这是异步调用，不使用 AI，也不扣积分。

一条事件流保留最新的 16 个存档点。再多一个就会删除最旧的，连同只有它到得了的事件。

#### 参数

- `options` (可省略)：哪一条事件流。
  - `source`：DLC 的 `workshopId`，代表那个 DLC 的事件流。省略时是卡片的事件流。

#### 返回值

Promise，值是令牌。

- `token`：传给 `sdk.channel.restore` 的值，只在这段对话有效。

#### 错误

- `CONTEXT_UNAVAILABLE`：页面还没有对话，或 `source` 的 DLC 没有激活。
- `INVALID_ARGS`：`options` 有不存在的名称，或 `source` 不合规则。
- `NETWORK`：请求失败，或没有收到响应。
- `NOT_SUPPORTED`：`sdk.capabilities().channels` 是 `false`。
- `RATE_LIMITED`：短时间内调用太多次。这次调用没有做任何事。有 `error.data.retryAfter` 时，等那么多秒再试。

#### 限制

- 每条事件流 16 个存档点。

#### 版本

- 2026-12-19 起提供。

检查 `sdk.capabilities().channels`。是 `false` 时，这个方法会以 `NOT_SUPPORTED` 拒绝。

#### 注意

- 存档点只包含事件，以及读取这条事件流的 context 的回答。卡片必须自己保存游戏状态。

#### 示例

```js
if (sdk.capabilities().channels) {
  sdk.channel.checkpoint()
    .then(({ token }) => sdk.save.set('checkpoint', token))
    .catch((error) => sdk.debug.log('被拒绝：', error.code))
}
```

#### 另见

[`sdk.channel.restore`](#sdk.channel.restore)、[`sdk.channel.unpin`](#sdk.channel.unpin)、[`sdk.save.set`](saves.md#sdk.save.set)、[存档与读档](#save-points)

### `sdk.channel.restore` {#sdk.channel.restore}

#### 名称

`sdk.channel.restore` — 回到存档点，或从空的事件流开始

#### 语法

```ts
sdk.channel.restore(token: string | null, options?: { source?: string }): Promise<void>
```

#### 说明

把事件流移到一个存档点。之后的事件不再看得到，新的事件接在存档点后面。传入 `null` 时，事件流从空的开始。

这是异步调用。令牌存在时，平台会先停止这个来源所有 context 运行中的调用，等积分结算。

#### 参数

- `token` (`string | null`)：`sdk.channel.checkpoint` 的令牌；`null` 代表空的事件流。
- `options` (可省略)：哪一条事件流。
  - `source`：DLC 的 `workshopId`，代表那个 DLC 的事件流。省略时是卡片的事件流。

#### 返回值

Promise。事件流移动之后完成，不带值。

#### 错误

- `BUSY`：运行中的调用没有及时结束。事件流没有移动，可以再试一次。
- `CONTEXT_UNAVAILABLE`：页面还没有对话，或 `source` 的 DLC 没有激活。
- `CONTEXT_UNAVAILABLE`：这段对话没有这个令牌、它已经删除，或因为超过 16 个而被移除。没有停止任何调用。
- `INVALID_ARGS`：`token` 不是字符串，也不是 `null`；或 `options` 有不存在的名称。
- `NETWORK`：请求失败，或没有收到响应。
- `NOT_SUPPORTED`：`sdk.capabilities().channels` 是 `false`。
- `RATE_LIMITED`：短时间内调用太多次。这次调用没有做任何事。有 `error.data.retryAfter` 时，等那么多秒再试。

#### 版本

- 2026-12-19 起提供。

检查 `sdk.capabilities().channels`。是 `false` 时，这个方法会以 `NOT_SUPPORTED` 拒绝。

#### 注意

- 其他存档点仍然有效，包括在这一个之后创建的。
- 被停止的调用，已经写出的部分会扣积分。

#### 示例

```js
if (sdk.capabilities().channels) {
  sdk.channel.restore(null)
    .then(() => sdk.debug.log('新的一局'))
    .catch((error) => sdk.debug.log('被拒绝：', error.code))
}
```

#### 另见

[`sdk.channel.checkpoint`](#sdk.channel.checkpoint)、[`sdk.context.drop`](contexts.md#sdk.context.drop)、[存档与读档](#save-points)

### `sdk.channel.unpin` {#sdk.channel.unpin}

#### 名称

`sdk.channel.unpin` — 删除一个存档点

#### 语法

```ts
sdk.channel.unpin(token: string, options?: { source?: string }): Promise<void>
```

#### 说明

删除一个存档点，连同只有它到得了的事件。目前的位置不变。这是异步调用。

#### 参数

- `token` (`string`)：`sdk.channel.checkpoint` 的令牌。
- `options` (可省略)：哪一条事件流。
  - `source`：DLC 的 `workshopId`，代表那个 DLC 的事件流。省略时是卡片的事件流。

#### 返回值

Promise。存档点删除之后完成，不带值。

#### 错误

- `CONTEXT_UNAVAILABLE`：页面还没有对话，或 `source` 的 DLC 没有激活。
- `CONTEXT_UNAVAILABLE`：这段对话没有这个令牌，或它已经删除。
- `INVALID_ARGS`：`token` 是空的或不是字符串，或 `options` 有不存在的名称。
- `NETWORK`：请求失败，或没有收到响应。
- `NOT_SUPPORTED`：`sdk.capabilities().channels` 是 `false`。
- `RATE_LIMITED`：短时间内调用太多次。这次调用没有做任何事。有 `error.data.retryAfter` 时，等那么多秒再试。

#### 版本

- 2026-12-19 起提供。

检查 `sdk.capabilities().channels`。是 `false` 时，这个方法会以 `NOT_SUPPORTED` 拒绝。

#### 示例

```js
async function forget() {
  const { token } = await sdk.channel.checkpoint()
  await sdk.channel.unpin(token)
}

if (sdk.capabilities().channels) forget().catch((error) => sdk.debug.log('被拒绝：', error.code))
```

#### 另见

[`sdk.channel.checkpoint`](#sdk.channel.checkpoint)、[事件保留多久](#lifetime)

## 类型 {#types}

```ts
interface ChannelEvent {
  kind: string
  audience: string[]
  speaker?: string
  text: string
  meta?: Record<string, unknown>
}
```
