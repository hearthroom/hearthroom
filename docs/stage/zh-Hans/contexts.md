# 一张卡里有多个 AI

用 `sdk.context` 让角色、阵营或裁判各自拥有一段 AI 对话，同时运行，并决定哪些内容进入聊天。

context 是卡片在聊天之外另外声明的一段 AI 对话，有自己的指示、世界书和历史，由脚本决定何时运行、告诉它什么。适合两种情况：某个角色只能依照你给的内容思考，例如不能看到玩家手牌的对手；或需要固定格式的答案。

context 写的内容不会进入聊天，除非脚本自己放进去。

每个 context 也都会读到卡片的人设、对话示例和玩家的人设。声明了 `"playerPersona": "omit"` 时，不会读到玩家的人设。不能让某个 context 知道的秘密，不得写在卡片的人设里。要写在只有需要知道的 context 使用的[世界书](https://cli.hearthroom.club/guides/card-folder/)，或放进调用时传入的值。

要让玩家选择模型，或显示费用，见 [context 的模型与费用](context-models.md)。

## 声明一个 context {#declare}

context 放在卡片文件夹里，由[绮梦社命令行工具](https://cli.hearthroom.club)上传。每个 context 有一份声明和一份预设。下面是一个会记得对话内容的 NPC。

`contexts/npc.json`：

```json
{
  "id": "npc",
  "name": "NPC",
  "preset": "contexts/npc.preset.json",
  "history": "append",
  "input": {
    "schema": {
      "type": "object",
      "properties": {
        "who": { "type": "string" },
        "line": { "type": "string" }
      },
      "required": ["who", "line"],
      "additionalProperties": false
    }
  },
  "maxOutputTokens": 800
}
```

`contexts/npc.preset.json`：

```json
{
  "schemaVersion": "hearthroom.st-preset.v1",
  "st": {
    "prompts": [
      { "identifier": "main", "role": "system", "content": "你是消息里指名的村民。用一到两句口语回答。" },
      { "identifier": "chatHistory", "marker": true },
      { "identifier": "input", "role": "user", "content": "{{lastUserMessage}}" }
    ],
    "prompt_order": [
      {
        "character_id": 0,
        "order": [
          { "identifier": "main", "enabled": true },
          { "identifier": "chatHistory", "enabled": true },
          { "identifier": "input", "enabled": true }
        ]
      }
    ]
  },
  "selection": { "profileId": 0, "excludedEntryIds": [], "acceptedAdaptationIds": [], "excludedFields": [] }
}
```

传给 `sdk.context.run` 的值会以 JSON 放在 `{{lastUserMessage}}` 的位置，必须符合 `input.schema`。

| 字段 | 说明 |
|---|---|
| `id` | 1 到 64 个英文字母、数字、`_` 或 `-`，和文件名相同。`main` 保留给聊天本身。 |
| `name` | 显示给玩家看的对话名称，以 16 个字以内为宜。 |
| `preset` | 预设文件。复制上面那一份，再改 `main` 的文字。其中的 `{{user}}` 和 `{{char}}` 是玩家和角色的名称。 |
| `history` | `append` 全部保留，太长时会整理成摘要；`window` 只留最近几轮；`none` 每次都从头开始。第四种见[共享事件流](channel.md)。 |
| `worldbooks` | 这个 context 可以使用的世界书名称。 |
| `tools` | 可以用来作答的[卡片工具](tools.md)名称。 |
| `include` | 加入别处看得到的文字，例如 `{ "from": "main", "turns": 4 }` 是聊天的最近四轮。 |
| `input` | 传入值的 JSON Schema，以及 `maxBytes`（默认 16 KiB，最多 64 KiB）。 |
| `model` | `prefer` 推荐 1 到 5 个模型或系列；`family` 限定一个模型家族。都不写时使用玩家的聊天模型。 |
| `contextBudget`、`maxOutputTokens` | 整个请求的空间（默认 64,000 tokens）与回答的空间（默认 2,048）。 |
| `maxChargePerCall` | 估价超过这个积分就拒绝调用。 |
| `thinking` | `off` 会在允许的模型上略过思考，回答较快。 |
| `stream` | `true` 让脚本可以边写边显示。 |
| `voice` | `dialogue`（默认）用于台词，`narrative` 用于叙述，`none` 用于纯数据。 |
| `playerPersona` | `omit` 不提供玩家的人设，只保留名字。 |
| `playerLore` | `allow` 让 context 使用玩家自己的世界书。`deny`（默认）不使用。 |
| `assembly` | `platform`（默认）：平台用 `preset` 和历史组成对话。`client`：脚本每次调用都用 `messages` 传入整段对话。历史是 `channel` 时不能使用。 |
| `visible` | `false` 不让玩家看到内容；调用次数与积分仍会显示。 |

一张卡最多声明 32 个 context。命令行工具会自动找到 `contexts/` 里的文件，其他文件不需要列出它们。

## 运行并使用回答 {#run}

```js
async function talk(who, line) {
  if (!sdk.capabilities().contexts) return '莉娜点点头。'
  try {
    const result = await sdk.context.run('npc', { who, line }, { instance: 'lina', label: '莉娜' })
    if (result.text) return result.text
    sdk.debug.log('没有回复：', result.status)
  } catch (error) {
    sdk.debug.log('被拒绝：', error.code)
  }
  return '莉娜没有回答。'
}

talk('莉娜', '桥通了吗？').then((reply) => {
  sdk.stage.el().textContent = reply
  sdk.stage.open('content')
})
```

只有调用没有开始时，`run` 才会拒绝，这时不扣积分。开始之后一律会完成，由 `status` 说明结果：

| `status` | 发生了什么 |
|---|---|
| `complete` | 回答写完了。 |
| `interrupted` | 回答中断。`text` 是已经写出的部分；因为空间用完时，`reasonCode` 是 `output_limit`。 |
| `stopped` | 卡片或玩家停止了它。 |
| `failed` | 没有回答。模型没有使用必须使用的工具时，`reasonCode` 是 `forced_tool_missing`。 |
| `moderated` | 回答没有提供。 |
| `discarded` | 对话已经改变，这个回答不再属于它。 |

`charged` 是这次使用的积分。`settled` 是 `false` 时，数字还可能改变。

## 让每个角色有自己的记忆 {#instances}

一份声明可以供很多角色使用。每个角色传入不同的 `instance`，就会各自保留历史。

```js
const villagers = { lina: '莉娜', theo: '西奥' }

function ask(key, line) {
  return sdk.context.run('npc', { who: villagers[key], line }, { instance: key, label: villagers[key] })
}

async function askEveryone(line) {
  const results = await Promise.allSettled(Object.keys(villagers).map((key) => ask(key, line)))
  return results.map((r) => (r.status === 'fulfilled' ? r.value.text : ''))
}

askEveryone('谁敲了钟？').then((lines) => sdk.debug.log(lines))
```

同一个实例一次只运行一个调用；不同实例可以同时运行，一段对话最多 16 个。一段对话最多 256 个实例，每份声明 64 个。

`label` 和 `worldbooks` 在实例第一次使用时就固定，之后传入不同的值会以 `CONTEXT_UNAVAILABLE` 拒绝。

历史属于这段对话。玩家改写或回到先前的消息时，实例在那条消息之后记下的内容也会一并移除。复制出来的对话，会带着一份历史的副本开始。

## 边写边显示 {#stream}

在声明里写 `"stream": true`，`onDelta` 就会收到每一段新的文字，以及到目前为止的全文。

```js
const line = document.createElement('p')
const stop = document.createElement('button')
stop.textContent = '停止'
sdk.stage.el().append(line, stop)
sdk.stage.open('content')

const control = new AbortController()
stop.onclick = () => control.abort()

sdk.context.run('npc', { who: '莉娜', line: '说说那条河。' }, {
  instance: 'lina',
  signal: control.signal,
  onDelta: (piece, text) => { line.textContent = text },
}).then((result) => {
  line.textContent = result.text
  stop.remove()
}).catch((error) => {
  stop.remove()
  sdk.debug.log('被拒绝：', error.code)
})
```

停止之后，`run` 会以 `status: 'stopped'` 完成，已经写出的部分照常扣积分。

## 把结果放进聊天 {#into-chat}

平台不会替你复制任何内容到聊天。可以选一种做法：

- 当成消息发送：`sdk.message.send(text, { as: 'card', from: { context: 'npc', instance: 'lina' } })`。页面会标明是卡片发送的，聊天里的 AI 把它当成玩家消息来回复。
- 用 [`sdk.state.set`](state.md#sdk.state.set) 改变卡片的数值，不使用 AI，也不扣积分。
- 当成值传给另一个 context。

不能显示成聊天里 AI 的回复。

## 自己组出聊天的请求 {#main}

卡片也可以自己决定聊天里的 AI 读到什么。在 `card.json` 声明：

```json
{ "main": { "assembly": "client" } }
```

再用 [`sdk.main.onCompose`](#sdk.main.onCompose) 注册处理函数。平台仍会加上预设、世界书和工具，但不再加入聊天历史，也不会整理成摘要。这种卡片不能使用“继续回复”和 Agent 模式，重新生成会发送同样的消息。

## 重试而不重复扣积分 {#retry}

回答途中断开连接，页面会自己重新接上。调用被拒绝时，替每一步准备自己的 `idempotencyKey` 再发送一次：如果第一次其实已经开始，就会拿回那一次的回答，只扣一次。

```js
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function runOnce(key, id, vars, options) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await sdk.context.run(id, vars, { ...options, idempotencyKey: key })
    } catch (error) {
      if (attempt === 2 || !['NETWORK', 'RATE_LIMITED', 'PAUSED'].includes(error.code)) throw error
      await wait((error.data?.retryAfter ?? 2) * 1000)
    }
  }
}

runOnce('turn-12-lina', 'npc', { who: '莉娜', line: '轮到你了。' }, { instance: 'lina' })
  .catch((error) => sdk.debug.log('被拒绝：', error.code))
```

一个 key 只属于一组值。用在不同的值会得到 `BUSY`，所以新的一步要用新的 key。

## 不泄露秘密阶段 {#secret}

页面会用气泡显示目前有几个调用在进行。在身份隐藏的游戏里，它出现的时机可能泄露剧情。

```js
if (sdk.capabilities().runningBubble) {
  sdk.context.showRunning(false).catch((error) => sdk.debug.log('被拒绝：', error.code))
}
```

每次卡片开始时都要调用一次，而且整个阶段都要在画面上放自己的停止按钮。玩家仍可以从“更多”菜单的卡片操作记录停止全部调用。

隐藏不等于保护。脚本可以读到 context 写的内容，打开浏览器开发者工具的人也可以。

## 常见错误 {#mistakes}

- **没有先检查就调用。** `sdk.capabilities().contexts` 是 `false` 时，这里的每个调用都会得到 `NOT_SUPPORTED`。要准备一个不用 AI 的版本。
- **只处理 `complete`。** 中断的回答仍可能值得显示。先看 `text`；只有完整的回答或有效的工具调用，才用来改变游戏状态。
- **每一回合都查 `models`。** 查一次就好，把结果留着。
- **定时重读整段历史。** 保留上一次的 `nextAfterSeq`，在调用结束时只读之后的部分。
- **对话还不存在就调用。** 没有开场白的卡片，在玩家发送第一条消息之前没有对话，调用会以 `CONTEXT_UNAVAILABLE` 拒绝。
- **对同一个实例同时调用几次 `run`。** 第二次会得到 `BUSY`。等第一次结束，或改用另一个实例。

## 参考 {#reference}

### `sdk.context.run` {#sdk.context.run}

#### 名称

`sdk.context.run` — 运行一次 context，等待回答

#### 语法

```ts
sdk.context.run(id: string, vars: Record<string, unknown>, options?: ContextRunOptions): Promise<ContextRunResult>
```

#### 说明

把 `vars` 送给一个已声明 context 的一个实例，等到回答结束。第一次调用会创建这个实例。

这是异步调用，分成两个阶段：

1. 平台检查这次调用。拒绝时，Promise 会被拒绝，不会留下记录，也不扣积分。
2. AI 作答。从这里开始，Promise 一律会完成，由 `status` 说明调用如何结束。问题与回答会加进这个实例的历史。

一个实例一次只运行一个调用。不同实例的调用同时运行，结束的先后未保证。回答途中断开连接时，页面会重新接上同一个调用。页面关闭后，调用仍会继续并扣积分，回答可以用 `sdk.context.list` 读取。

#### 参数

- `id` (`string`)：声明里的 `id`。
- `vars` (`Record<string, unknown>`)：这次调用的值，必须是普通对象，并符合声明里的 `input.schema`。
- `options` (`ContextRunOptions`, 可省略)：如何运行这次调用。
  - `instance`：实例的 key：1 到 64 个英文字母、数字、`_` 或 `-`。省略时使用这个 context 的默认实例。
  - `source`：声明这个 context 的 DLC 的 `workshopId`。省略时是卡片本身。
  - `label`：实例在画面上的名称，最多 24 个字。第一次调用时固定。
  - `worldbooks`：世界书名称，从声明里的世界书挑选，最多 64 个。第一次调用时固定。省略时使用全部。
  - `batch`：`sdk.batch.open` 的 `batchId`。这次调用由那笔预算支付。
  - `messages`：整段对话，只用于声明了 `"assembly": "client"` 的 context：1 到 1000 条，合计最多 1 MiB，最后一条必须是有内容的 `user` 消息。
  - `tool`：用来作答的已声明工具。context 只声明一个工具时可以省略。
  - `idempotencyKey`：1 到 128 个英文字母、数字、`.`、`:`、`_` 或 `-`。用过的 key 会返回原本那次调用，不会再开始一次。省略时使用新的 key。
  - `resume`：随这次调用保存的纯 JSON 接续记录，直到卡片确认存档为止（尚未开放）。
  - `onDelta`：收到每一段新的文字，以及到目前为止的全文。只有声明里有 `"stream": true` 时才会被调用。
  - `signal`：`AbortSignal`。中止时停止这次调用，效果和 `sdk.context.stop` 相同。

#### 返回值

Promise。调用结束且积分结算后完成。

- `callId`：这次调用的 id。
- `status`：`complete`、`interrupted`、`stopped`、`failed`、`moderated` 或 `discarded`，见[运行并使用回答](#run)。
- `text`：回答，或已经写出的部分。没有时是空字符串。
- `charged`：这次使用的积分。
- `settled`：页面在积分结算前失去连接时是 `false`，这时 `charged` 还可能改变。
- `toolCall`：AI 作答用的工具：`name`、`args` 与 `valid`。必须使用工具却没有使用时是 `null`。
- `reason`：`toolCall` 是 `null` 的原因：`missing`、`multiple_calls`、`interrupted`、`unsupported` 或 `service_unavailable`。
- `reasonCode`：回答的空间用完时是 `output_limit`；AI 没有使用必须使用的工具时是 `forced_tool_missing`。
- `inputTokens`：AI 读取的 tokens 数，已知时才有。
- `cachedTokens`：其中从缓存读取的数量，已知时才有。
- `blankReply`：AI 结束却什么都没写时才有：`free` 是这次有没有免扣积分，`remaining` 是玩家今天还剩几次免扣积分，`resetsAt` 是次数重新计算的时间。
- `effective`：实际使用的 `thinking` 与 `maxOutputTokens`，已知时才有。
- `warnings`：模型没有照做的声明设置：`field`、`requested`、`applied` 与 `reason`。`reason` 只供调试，卡片不需要处理。
- `resumeStored`：平台是否已随这次调用保存 `options.resume`（尚未开放）。

#### 错误

- `BATCH_CLOSED`：批次已经关闭或过期。
- `BUSY`：这个实例还在作答或结算。
- `BUSY`：这段对话已经有 16 个调用在运行。
- `BUSY`：`idempotencyKey` 之前用在不同的值。
- `BUSY`：玩家正在切换 DLC。切换和重新加载都结束后才能调用。
- `CHARGE_LIMIT`：估价高于声明里的 `maxChargePerCall`。
- `CONTEXT_UNAVAILABLE`：卡片没有声明这个 context，或 `source` 的 DLC 没有激活。
- `CONTEXT_UNAVAILABLE`：`tool` 不在声明的工具里。
- `CONTEXT_UNAVAILABLE`：实例已经存在，而 `label` 或 `worldbooks` 不同。
- `CONTEXT_UNAVAILABLE`：页面还没有对话，或调用被接受之前玩家换到另一段对话。
- `INSUFFICIENT`：玩家的积分不到这次调用的估价，或批次剩下的积分不到这次的 `maxCharge`。没有使用批次时，几个调用里可能有一个被拒绝，其他的照常运行。
- `INVALID_ARGS`：参数不合规则、太大，或 `options` 有不存在的名称。
- `INVALID_ARGS`：`vars` 不符合 `input.schema`，或超过 `input.maxBytes`。
- `INVALID_ARGS`：需要 `messages` 的 context 没有附上，或不接受的 context 附了。
- `INVALID_ARGS`：`signal` 在调用之前已经中止。
- `LIMIT_REACHED`：这段对话已经有 256 个实例，或这份声明已经有 64 个。
- `LIMIT_REACHED`：指示与这次的内容放不进 `contextBudget`。
- `MODEL_UNSUPPORTED`：玩家的模型不能使用这个 context 需要的工具。
- `NETWORK`：试了三次仍连不上平台，或平台暂时无法接受调用。这时无法得知调用有没有开始，要用同一个 `idempotencyKey` 再发送一次。
- `NOT_SUPPORTED`：页面没有 context，或平台已经把它关闭。
- `PAUSED`：卡片长时间调用得太频繁。这段对话在 `error.data.retryAfter` 秒内不接受新的调用。
- `RATE_LIMITED`：短时间内开始太多调用。过 `error.data.retryAfter` 秒再试。

#### 限制

- `vars`：写成 JSON 最多 64 KiB，并受声明里的 `input.maxBytes` 限制，没有写时是 16 KiB。
- 一段对话最多同时运行 16 个调用，每个实例一个。
- 一段对话最多 256 个实例，每份声明 64 个。

#### 版本

- 2026-11-17 起提供。

检查 `sdk.capabilities().contexts`。是 `false` 时，这个页面没有 context，方法会以 `NOT_SUPPORTED` 拒绝。

#### 注意

- 回答不会加进聊天，见[把结果放进聊天](#into-chat)。
- 每一种 `status` 的 `charged` 都可能大于 0。停止或中断之前 AI 已经写出的部分会扣积分。
- 被拒绝的调用不扣积分；只有 `NETWORK` 时无法得知调用有没有开始。
- 声明里没有 `"stream": true` 时，`onDelta` 不会收到任何内容，文字随结果一起到。

#### 示例

```js
async function greet() {
  try {
    const result = await sdk.context.run('npc', { who: '莉娜', line: '早安。' }, { instance: 'lina', label: '莉娜' })
    sdk.debug.log(result.status, result.text, result.charged)
  } catch (error) {
    sdk.debug.log('被拒绝：', error.code)
  }
}

greet()
```

#### 另见

[`sdk.context.stop`](#sdk.context.stop)、[`sdk.context.list`](#sdk.context.list)、[`sdk.context.quote`](context-models.md#sdk.context.quote)、[`sdk.batch.open`](context-models.md#sdk.batch.open)、[运行并使用回答](#run)、[重试而不重复扣积分](#retry)

### `sdk.context.stop` {#sdk.context.stop}

#### 名称

`sdk.context.stop` — 停止运行中的调用

#### 语法

```ts
sdk.context.stop(callId: string): Promise<void>
```

#### 说明

要求平台停止一次调用。这是异步调用，不等回答结束就完成：那次调用的 `sdk.context.run` 随后以 `status: 'stopped'` 完成。回答先写完时，`status` 是 `complete`。

停止已经结束的调用也算成功，不会改变任何内容。

#### 参数

- `callId` (`string`)：`run` 结果里的 `callId`，或 `sdk.context.list` 条目里的 `callId`。

#### 返回值

Promise。平台接受要求之后完成，不带值。

#### 错误

- `CONTEXT_UNAVAILABLE`：这段对话没有这次调用。
- `INVALID_ARGS`：`callId` 不是字符串、是空的，或不是调用的 id。
- `NETWORK`：请求失败，或没有收到响应。卡片可以再要求一次。
- `NOT_SUPPORTED`：页面没有 context，或平台已经把它关闭。
- `RATE_LIMITED`：短时间内调用太多次。这次调用没有做任何事。有 `error.data.retryAfter` 时，等那么多秒再试。

#### 版本

- 2026-11-17 起提供。

检查 `sdk.capabilities().contexts`。是 `false` 时，这个页面没有 context，方法会以 `NOT_SUPPORTED` 拒绝。

#### 注意

- 停止之前写出的部分会扣积分。还没出现任何思考或文字就停止，不扣积分。
- `run` 在调用结束后才返回 `callId`。要停止这个页面自己开始的调用，卡片必须把 `signal` 传给 `run`。

#### 示例

```js
async function stopAll() {
  const { entries } = await sdk.context.list('npc', { instance: 'lina', limit: 100 })
  for (const entry of entries) if (entry.status === 'streaming') await sdk.context.stop(entry.callId)
}

stopAll().catch((error) => sdk.debug.log('被拒绝：', error.code))
```

#### 另见

[`sdk.context.run`](#sdk.context.run)、[边写边显示](#stream)

### `sdk.context.list` {#sdk.context.list}

#### 名称

`sdk.context.list` — 读取一个实例的历史

#### 语法

```ts
sdk.context.list(id: string, options?: { instance?: string; source?: string; afterSeq?: number; limit?: number }): Promise<{ entries: ContextEntry[]; nextAfterSeq: number }>
```

#### 说明

返回一个实例在这段对话里记下的条目，由旧到新。这是异步调用，不使用 AI，也不扣积分。声明了 `"visible": false` 的 context 也读得到。

#### 参数

- `id` (`string`)：声明里的 `id`。
- `options` (可省略)：要读哪些条目。
  - `instance`：实例的 key：1 到 64 个英文字母、数字、`_` 或 `-`。省略时使用这个 context 的默认实例。
  - `source`：声明这个 context 的 DLC 的 `workshopId`。省略时是卡片本身。
  - `afterSeq`：只读 `seq` 比它大的条目。省略时是 0，从头开始。
  - `limit`：1 到 100 条。省略时是 50。

#### 返回值

Promise，值是一页条目。

- `entries`：条目。`afterSeq` 之后没有记录时是空数组。
- `entries.seq`：条目在这个实例里的编号。只会变大，中间可能有缺号。
- `entries.role`：`user` 是告诉 context 的内容，`assistant` 是它的回答。
- `entries.content`：文字内容。
- `entries.vars`：那次调用的 `vars`。
- `entries.status`：运行中是 `streaming`。结束后代表调用如何结束，和 `run` 相同。
- `entries.callId`：那次调用的 id。
- `entries.anchorSeq`：写下这一条时，聊天进行到的位置。
- `entries.charged`：那次调用使用的积分。
- `entries.settled`：`charged` 还可能改变时是 `false`。
- `entries.toolCall`：AI 作答用的工具，和 `run` 相同，并附 `reason` 与 `reasonCode`。
- `nextAfterSeq`：读下一页时传给 `afterSeq` 的值。

#### 错误

- `CONTEXT_UNAVAILABLE`：卡片没有声明这个 context，或 `source` 的 DLC 没有激活。
- `CONTEXT_UNAVAILABLE`：页面还没有对话。
- `INVALID_ARGS`：`id`、`instance` 或 `source` 不合规则，或 `options` 有不存在的名称，例如 `instnace`。
- `INVALID_ARGS`：`afterSeq` 不是从 0 开始的整数，或 `limit` 超出范围。
- `NETWORK`：请求失败，或没有收到响应。
- `NOT_SUPPORTED`：页面没有 context，或平台已经把它关闭。
- `RATE_LIMITED`：短时间内调用太多次。这次调用没有做任何事。有 `error.data.retryAfter` 时，等那么多秒再试。

#### 版本

- 2026-11-17 起提供。

检查 `sdk.capabilities().contexts`。是 `false` 时，这个页面没有 context，方法会以 `NOT_SUPPORTED` 拒绝。

#### 注意

- 要持续读取一个实例，卡片必须保留 `nextAfterSeq`，在调用结束时再读，不得定时重读。

#### 示例

```js
let last = 0
async function readNew() {
  const { entries, nextAfterSeq } = await sdk.context.list('npc', { instance: 'lina', afterSeq: last })
  last = nextAfterSeq || last
  return entries.filter((entry) => entry.role === 'assistant').map((entry) => entry.content)
}

readNew()
  .then((lines) => sdk.debug.log(lines))
  .catch((error) => sdk.debug.log('被拒绝：', error.code))
```

#### 另见

[`sdk.context.instances`](#sdk.context.instances)、[`sdk.context.truncate`](#sdk.context.truncate)

### `sdk.context.instances` {#sdk.context.instances}

#### 名称

`sdk.context.instances` — 列出这段对话的实例

#### 语法

```ts
sdk.context.instances(): Promise<ContextInstanceSummary[]>
```

#### 说明

返回这段对话用过的每一个实例，包括卡片和它的 DLC 的。这是异步调用，不使用 AI，也不扣积分。声明了 `"visible": false` 的 context 不在列表里。

#### 返回值

Promise，值是数组；还没有运行过 context 时是空数组。顺序未保证。

- `context`：声明里的 `id`。
- `instance`：实例的 key。默认实例是空字符串。
- `source`：`card`，或 DLC 的 `workshopId`。
- `name`：声明里的 `name`。
- `label`：第一次调用时的 `label`，有的话才有。
- `active`：正在作答时是 `true`。
- `lastStatus`：上一次调用如何结束，和 `run` 相同。
- `callCount`：调用过几次。
- `charged`：这些调用使用的积分。

#### 错误

- `CONTEXT_UNAVAILABLE`：页面还没有对话。
- `NETWORK`：请求失败，或没有收到响应。
- `NOT_SUPPORTED`：页面没有 context，或平台已经把它关闭。
- `RATE_LIMITED`：短时间内调用太多次。这次调用没有做任何事。有 `error.data.retryAfter` 时，等那么多秒再试。

#### 版本

- 2026-11-17 起提供。

检查 `sdk.capabilities().contexts`。是 `false` 时，这个页面没有 context，方法会以 `NOT_SUPPORTED` 拒绝。

#### 示例

```js
sdk.context.instances()
  .then((list) => sdk.debug.log(list.map((item) => `${item.label || item.instance}：${item.charged}`)))
  .catch((error) => sdk.debug.log('被拒绝：', error.code))
```

#### 另见

[`sdk.context.list`](#sdk.context.list)、[`sdk.context.drop`](#sdk.context.drop)

### `sdk.context.truncate` {#sdk.context.truncate}

#### 名称

`sdk.context.truncate` — 移除历史的后段

#### 语法

```ts
sdk.context.truncate(id: string, afterSeq: number, options?: { instance?: string; source?: string }): Promise<{ keptSeq: number }>
```

#### 说明

保留一个实例到 `afterSeq` 为止的条目，移除之后的。下一次调用不再知道这些内容。聊天和其他实例不受影响。

这是异步调用。实例正在作答时，平台会先停止那次调用，等积分结算。

#### 参数

- `id` (`string`)：声明里的 `id`。
- `afterSeq` (`number`)：要保留的最后一条的 `seq`。`0` 会移除全部。
- `options` (可省略)：哪一个实例。
  - `instance`：实例的 key：1 到 64 个英文字母、数字、`_` 或 `-`。省略时使用这个 context 的默认实例。
  - `source`：声明这个 context 的 DLC 的 `workshopId`。省略时是卡片本身。

#### 返回值

Promise。条目移除之后完成。

- `keptSeq`：实际采用的 `afterSeq`。

#### 错误

- `BUSY`：运行中的调用没有及时结束。没有移除任何内容，可以再试一次。
- `CONTEXT_UNAVAILABLE`：卡片没有声明这个 context，或 `source` 的 DLC 没有激活。
- `CONTEXT_UNAVAILABLE`：这个实例从来没有使用过，或页面还没有对话。
- `INVALID_ARGS`：`id`、`instance` 或 `source` 不合规则，或 `options` 有不存在的名称，例如 `instnace`。
- `INVALID_ARGS`：`afterSeq` 不是从 0 开始的整数。
- `NETWORK`：请求失败，或没有收到响应。
- `NOT_SUPPORTED`：页面没有 context，或平台已经把它关闭。
- `RATE_LIMITED`：短时间内调用太多次。这次调用没有做任何事。有 `error.data.retryAfter` 时，等那么多秒再试。

#### 版本

- 2026-11-17 起提供。

检查 `sdk.capabilities().contexts`。是 `false` 时，这个页面没有 context，方法会以 `NOT_SUPPORTED` 拒绝。

#### 注意

- 移除的条目无法恢复，已扣的积分不会退回。
- 实例的 `label` 和 `worldbooks` 不变。要改变它们，用 `sdk.context.drop`。

#### 示例

```js
async function takeBack() {
  const { entries } = await sdk.context.list('npc', { instance: 'lina' })
  const question = entries.filter((entry) => entry.role === 'user').at(-1)
  if (question) await sdk.context.truncate('npc', question.seq - 1, { instance: 'lina' })
}

takeBack().catch((error) => sdk.debug.log('被拒绝：', error.code))
```

#### 另见

[`sdk.context.list`](#sdk.context.list)、[`sdk.context.drop`](#sdk.context.drop)

### `sdk.context.drop` {#sdk.context.drop}

#### 名称

`sdk.context.drop` — 删除一个实例

#### 语法

```ts
sdk.context.drop(id: string, options?: { instance?: string; source?: string }): Promise<void>
```

#### 说明

删除一个实例，连同它的历史、`label` 和 `worldbooks`。之后用同一个 key 调用 `run` 会创建新的实例。删除的实例不再计入实例数量。

这是异步调用。实例正在作答时，平台会先停止那次调用，等积分结算。

#### 参数

- `id` (`string`)：声明里的 `id`。
- `options` (可省略)：哪一个实例。
  - `instance`：实例的 key：1 到 64 个英文字母、数字、`_` 或 `-`。省略时使用这个 context 的默认实例。
  - `source`：声明这个 context 的 DLC 的 `workshopId`。省略时是卡片本身。

#### 返回值

Promise。实例删除之后完成，不带值。

#### 错误

- `BUSY`：运行中的调用没有及时结束，可以再试一次。
- `CONTEXT_UNAVAILABLE`：卡片没有声明这个 context，或 `source` 的 DLC 没有激活。
- `CONTEXT_UNAVAILABLE`：这个实例从来没有使用过，或页面还没有对话。
- `INVALID_ARGS`：`id`、`instance` 或 `source` 不合规则，或 `options` 有不存在的名称，例如 `instnace`。
- `NETWORK`：请求失败，或没有收到响应。
- `NOT_SUPPORTED`：`sdk.capabilities().channels` 是 `false`。
- `RATE_LIMITED`：短时间内调用太多次。这次调用没有做任何事。有 `error.data.retryAfter` 时，等那么多秒再试。

#### 版本

- 2026-12-19 起提供。

检查 `sdk.capabilities().channels`。是 `false` 时，用 `sdk.context.truncate` 传 `0` 可以清空历史，但实例还在。

#### 注意

- 删除的实例无法恢复，已扣的积分不会退回。

#### 示例

```js
if (sdk.capabilities().channels) {
  sdk.context.drop('npc', { instance: 'lina' }).catch((error) => sdk.debug.log('被拒绝：', error.code))
}
```

#### 另见

[`sdk.context.truncate`](#sdk.context.truncate)、[`sdk.context.instances`](#sdk.context.instances)

### `sdk.context.showRunning` {#sdk.context.showRunning}

#### 名称

`sdk.context.showRunning` — 显示或隐藏运行中的气泡

#### 语法

```ts
sdk.context.showRunning(visible: boolean): Promise<void>
```

#### 说明

页面用一个气泡告诉玩家目前有几个调用在运行，这个方法显示或隐藏它。调用本身不受影响。设置维持到页面刷新为止，之后气泡会再次显示。

#### 参数

- `visible` (`boolean`)：`false` 隐藏气泡，`true` 显示。

#### 返回值

Promise。页面改变之后完成，不带值。

#### 错误

- `INVALID_ARGS`：`visible` 不是 `true` 或 `false`。
- `NOT_SUPPORTED`：`sdk.capabilities().runningBubble` 是 `false`。

#### 版本

- 2026-12-24 起提供。

检查 `sdk.capabilities().runningBubble`。是 `false` 时，气泡一律显示。

#### 注意

- 卡片因为调用太频繁而被暂停（`PAUSED`）时，隐藏的气泡仍会出现。
- 隐藏气泡时，卡片必须显示自己的停止按钮。玩家也可以从“更多”菜单的卡片操作记录停止全部调用。

#### 示例

```js
if (sdk.capabilities().runningBubble) {
  sdk.context.showRunning(false).catch((error) => sdk.debug.log('被拒绝：', error.code))
}
```

#### 另见

[`sdk.context.stop`](#sdk.context.stop)、[不泄露秘密阶段](#secret)

### `sdk.main.onCompose` {#sdk.main.onCompose}

#### 名称

`sdk.main.onCompose` — 设置组出聊天请求的函数

#### 语法

```ts
sdk.main.onCompose(handler: ComposeHandler | null): void
```

#### 说明

为声明了 `"main": { "assembly": "client" }` 的卡片注册 `handler`。玩家每次从输入框发送消息时，页面会把文字交给 `handler`，再把它返回的消息送给聊天里的 AI。

注册是同步的。再次调用会替换原本的函数，`null` 会移除。页面最多等 `handler` 5 秒。函数抛出错误、超过时间，或返回的消息不合规则时，不会发送，也不扣积分；文字留在输入框，玩家会看到简短的提示。玩家在等待期间改了文字时，也不会发送。

#### 参数

- `handler` (`ComposeHandler | null`)：函数，收到文字，返回消息或消息的 Promise；或 `null`。消息的规则和 `sdk.context.run` 的 `messages` 相同：1 到 1000 条，合计最多 1 MiB，最后一条必须是有内容的 `user` 消息。

#### 错误

- `INVALID_ARGS`：`handler` 不是函数，也不是 `null`。
- `NOT_SUPPORTED`：页面没有 context，或平台已经把它关闭。

#### 版本

- 2026-11-17 起提供。

检查 `sdk.capabilities().contexts`。是 `false` 时，这个方法会抛出 `NOT_SUPPORTED`。

#### 注意

- 错误是直接抛出，不是被拒绝的 Promise。
- 没有声明 `"assembly": "client"` 的卡片不得注册函数，否则平台会拒绝玩家的消息。
- `sdk.message.send` 不会调用这个函数，要在那里传入 `messages`。

#### 示例

```js
const turns = []

function compose(text) {
  return [...turns.slice(-20), { role: 'user', content: text }]
}

try {
  sdk.main.onCompose(compose)
} catch (error) {
  sdk.debug.log('被拒绝：', error.code)
}
```

#### 另见

[`sdk.message.send`](messages.md#sdk.message.send)、[`sdk.context.run`](#sdk.context.run)、[自己组出聊天的请求](#main)

## 类型 {#types}

```ts
interface BlankReplyReport {
  free: boolean
  remaining: number
  resetsAt: string
}
```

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
type ComposeHandler = (text: string) => ClientMessage[] | Promise<ClientMessage[]>
```

```ts
interface ContextEffectiveSettings {
  thinking: 'off' | 'on'
  maxOutputTokens: number
}
```

```ts
interface ContextEntry extends ContextToolOutput {
  seq: number
  role: string
  content: string
  vars?: unknown
  status: string
  callId: string
  anchorSeq: number
  charged: number
  settled: boolean
}
```

```ts
interface ContextInstanceSummary extends ContextScope {
  name: string
  label?: string
  active: boolean
  lastStatus: string
  callCount: number
  charged: number
}
```

```ts
interface ContextRunOptions {
  instance?: string
  source?: string
  label?: string
  worldbooks?: string[]
  batch?: string
  messages?: ClientMessage[]
  tool?: string
  idempotencyKey?: string
  resume?: unknown
  onDelta?: (delta: string, text: string) => void
  signal?: AbortSignal
}
```

```ts
interface ContextRunResult extends ContextToolOutput {
  callId: string
  status: ContextStatus
  text: string
  charged: number
  settled: boolean
  inputTokens?: number
  cachedTokens?: number
  blankReply?: BlankReplyReport
  effective?: ContextEffectiveSettings
  warnings?: ContextSettingWarning[]
  resumeStored?: boolean
}
```

```ts
interface ContextScope {
  context: string
  instance: string
  source: string
}
```

```ts
interface ContextSettingWarning {
  code: ContextSettingWarningCode
  field: 'thinking' | 'maxOutputTokens'
  requested: string | number
  applied: string | number
  reason: ContextSettingWarningReason
}
```

```ts
type ContextSettingWarningCode = 'thinking_fallback' | 'max_output_tokens_adjusted'
```

```ts
type ContextSettingWarningReason = 'unprobed_off_tools' | 'off_tools_unsupported' | 'adaptive_model' | 'no_off_mode' | 'thinking_allowance' | 'model_ceiling'
```

```ts
type ContextStatus = "complete" | "interrupted" | "stopped" | "failed" | "moderated" | "discarded"
```

```ts
interface ContextToolOutput extends CardToolOutput {
  reasonCode?: 'output_limit' | 'forced_tool_missing'
}
```
