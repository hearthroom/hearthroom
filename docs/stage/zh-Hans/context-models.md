# context 的模型与费用

让玩家为 context 选择模型、显示一次调用的费用，并替几次调用设一个预算。

玩家没有另外选择时，context 使用玩家的聊天模型。模型决定价格，这一页说明这两件事；context 本身见[一张卡里有多个 AI](contexts.md)。

## 让玩家选择模型 {#model}

```js
const button = document.createElement('button')
button.textContent = '莉娜的模型'
button.hidden = !sdk.capabilities().modelPicker
button.onclick = async () => {
  try {
    const choice = await sdk.context.pickModel('npc')
    if (choice) button.textContent = choice.model ? choice.name : '和聊天相同'
  } catch (error) {
    sdk.debug.log('被拒绝：', error.code)
  }
}
sdk.stage.el().append(button)
sdk.stage.open('content')
```

菜单由平台绘制，会检查哪些模型能运行这个 context，并为这位玩家、这张卡、这个 context 记住选择，所有实例与对话都适用。要自己画列表，用 [`models`](#sdk.context.models) 和 [`setModel`](#sdk.context.setModel)。

## 显示费用，或替几次调用设一个预算 {#cost}

`quote` 只估价、不运行。`batch.open` 预留一笔预算，由几次调用共享。

```js
async function council(turn) {
  const calls = ['lina', 'theo'].map((who) => ({ id: 'npc', instance: who, vars: { who, line: `第 ${turn} 回合` } }))
  const quotes = await sdk.context.quoteMany(calls)
  if (quotes.some((q) => !q.ok)) return
  const maxCharge = quotes.reduce((sum, q) => sum + q.quote.maxCharge, 0)
  const { batchId } = await sdk.batch.open({ maxCharge })
  try {
    return await Promise.allSettled(calls.map((c) => sdk.context.run(c.id, c.vars, { instance: c.instance, batch: batchId })))
  } finally {
    await sdk.batch.close(batchId)
  }
}

council(1).catch((error) => sdk.debug.log('被拒绝：', error.code))
```

所有金额都是整数积分。需要估价时，在打开输入、换模型或发送时各查一次，玩家打字时不查询。

默认不显示预估积分；要提供时放在设置里，默认关闭，开启后用 `expectedCharge` 显示，并用 `maxCharge` 设置预算批次。最后扣的积分依照实际用量。不要每一回合都要玩家确认：直接调用 `run`，遇到 `INSUFFICIENT` 再处理。

还没出现任何思考或文字就停止，以及还没写出文字就用完空间的回答，不扣积分。指定工具的调用以 `reasonCode: 'forced_tool_missing'` 结束时，写出了文字、叫错工具或调用多次，都按实际用量扣积分；完全没写任何内容，则共用玩家每天的免费空白次数（见 `blankReply`）；其他情况以 `charged` 为准。模型结束却什么都没写时，`blankReply` 会说明这次有没有扣积分，以及玩家今天还剩几次不扣积分。

## 参考 {#reference}

### `sdk.context.quote` {#sdk.context.quote}

#### 名称

`sdk.context.quote` — 估算一次调用的积分

#### 语法

```ts
sdk.context.quote(id: string, vars: Record<string, unknown>, options?: { instance?: string; source?: string; worldbooks?: string[]; messages?: ClientMessage[] }): Promise<ContextQuote>
```

#### 说明

以玩家目前的模型，计算用同样的参数调用 `sdk.context.run` 需要多少积分。这是异步调用，不使用 AI、不扣积分，也不会创建实例。

#### 参数

- `id` (`string`)：声明里的 `id`。
- `vars` (`Record<string, unknown>`)：要传给 `run` 的值。
- `options` (可省略)：调用会使用的内容。
  - `instance`：实例的 key：1 到 64 个英文字母、数字、`_` 或 `-`。省略时使用这个 context 的默认实例。
  - `source`：声明这个 context 的 DLC 的 `workshopId`。省略时是卡片本身。
  - `worldbooks`：和 `run` 相同。
  - `messages`：和 `run` 相同。声明了 `"assembly": "client"` 的 context 省略时，以用满 `contextBudget` 估算。

#### 返回值

Promise，值是估价。

- `model`：会作答的模型的 `id` 与 `name`。
- `expectedCharge`：预估积分，单位是积分；默认不显示给玩家，仅在设置中开启估价选项或玩家主动查看费用时显示。
- `maxCharge`：这次调用最多使用的积分。用它设置[预算批次](#sdk.batch.open)。
- `requestMaxCharge`：`maxCharge` 里属于作答本身的部分。
- `compactionMaxCharge`：`maxCharge` 里属于先整理长历史的部分。
- `generatedAt`：估价的时间。
- `expiresAt`：估价失效的时间。
- `effective`：模型实际会使用的 `thinking` 与 `maxOutputTokens`，已知时才有。
- `warnings`：模型不会照做的声明设置，和 `run` 相同。

#### 错误

- `CHARGE_LIMIT`：估价高于声明里的 `maxChargePerCall`。
- `CONTEXT_UNAVAILABLE`：卡片没有声明这个 context，或 `source` 的 DLC 没有激活。
- `CONTEXT_UNAVAILABLE`：页面还没有对话。
- `INVALID_ARGS`：`id`、`instance` 或 `source` 不合规则，或 `options` 有不存在的名称，例如 `instnace`。
- `INVALID_ARGS`：`vars` 不符合 `input.schema`。
- `LIMIT_REACHED`：指示与这次的内容放不进 `contextBudget`。
- `MODEL_UNSUPPORTED`：玩家的模型不能使用这个 context 需要的工具。
- `NETWORK`：请求失败，或没有收到响应。
- `NOT_SUPPORTED`：页面没有 context，或平台已经把它关闭。
- `RATE_LIMITED`：一分钟内的估价与新批次超过 60 次。过 `error.data.retryAfter` 秒再试。

#### 限制

- 每位玩家一分钟内的估价与新批次合计 60 次。

#### 版本

- 2026-11-17 起提供。

检查 `sdk.capabilities().contexts`。是 `false` 时，这个页面没有 context，方法会以 `NOT_SUPPORTED` 拒绝。

#### 注意

- 最后扣的积分依照实际用量，可能低于或高于 `expectedCharge`。

#### 示例

```js
sdk.context.quote('npc', { who: '莉娜', line: '早安。' })
  .then((quote) => sdk.debug.log(`${quote.model.name} 约 ${quote.expectedCharge} 点`))
  .catch((error) => sdk.debug.log('被拒绝：', error.code))
```

#### 另见

[`sdk.context.quoteMany`](#sdk.context.quoteMany)、[`sdk.batch.open`](#sdk.batch.open)、[显示费用，或替几次调用设一个预算](#cost)

### `sdk.context.quoteMany` {#sdk.context.quoteMany}

#### 名称

`sdk.context.quoteMany` — 一次估算几次调用

#### 语法

```ts
sdk.context.quoteMany(items: Array<{ id: string; vars: Record<string, unknown>; instance?: string; source?: string; worldbooks?: string[]; messages?: ClientMessage[] }>): Promise<Array<{ ok: true; quote: ContextQuote } | { ok: false; code: string }>>
```

#### 说明

在一个请求里估算最多 16 次调用，每一项的算法和 `sdk.context.quote` 相同。某一项无法估算时，不影响其他项。

#### 参数

- `items`：要估算的调用。
  - `id`：声明里的 `id`。
  - `vars`：要传给 `run` 的值。
  - `instance`：和 `run` 相同。
  - `source`：和 `run` 相同。
  - `worldbooks`：和 `run` 相同。
  - `messages`：和 `run` 相同。

#### 返回值

Promise。每一项一个结果，顺序相同。

- `ok`：这一项能不能估算。
- `quote`：`ok` 是 `true` 时的估价，字段和 `sdk.context.quote` 相同。
- `code`：`ok` 是 `false` 时的错误代码，意思和 `sdk.context.quote` 相同。

#### 错误

- `CONTEXT_UNAVAILABLE`：页面还没有对话。
- `INVALID_ARGS`：没有任何项目、超过 16 项，或合计超过 2 MiB。
- `INVALID_ARGS`：某一项的参数不合规则。不会估算任何一项。
- `NETWORK`：请求失败，或没有收到响应。
- `NOT_SUPPORTED`：页面没有 context，或平台已经把它关闭。
- `RATE_LIMITED`：这一分钟剩下的估价次数不够。不会估算任何一项。

#### 限制

- 每次最多 16 项、2 MiB。每一项都计入一分钟 60 次。

#### 版本

- 2026-11-17 起提供。

检查 `sdk.capabilities().contexts`。是 `false` 时，这个页面没有 context，方法会以 `NOT_SUPPORTED` 拒绝。

#### 示例

```js
sdk.context.quoteMany([
  { id: 'npc', instance: 'lina', vars: { who: '莉娜', line: '你好。' } },
  { id: 'npc', instance: 'theo', vars: { who: '西奥', line: '你好。' } },
])
  .then((list) => sdk.debug.log(list.filter((item) => item.ok).map((item) => item.quote.expectedCharge)))
  .catch((error) => sdk.debug.log('被拒绝：', error.code))
```

#### 另见

[`sdk.context.quote`](#sdk.context.quote)、[`sdk.batch.open`](#sdk.batch.open)、[显示费用，或替几次调用设一个预算](#cost)

### `sdk.context.models` {#sdk.context.models}

#### 名称

`sdk.context.models` — 列出 context 可以使用的模型

#### 语法

```ts
sdk.context.models(id: string, options?: { source?: string }): Promise<{ models: ContextModelInfo[]; selected: string | null; selectedThinkingDepth: string; selectedThinkingDepthLabel: string; selectedContextTier: number; contextTokens: number }>
```

#### 说明

返回可以运行这个 context 的模型，以及玩家的选择。不能使用 context 所需工具的模型不会列出。这是异步调用，不使用 AI，也不扣积分。

页面还没有对话时，最多等 10 秒。

#### 参数

- `id` (`string`)：声明里的 `id`。
- `options` (可省略)：哪一份声明。
  - `source`：声明这个 context 的 DLC 的 `workshopId`。省略时是卡片本身。

#### 返回值

Promise，值是列表与选择。

- `models`：模型列表。每个模型有给 `setModel` 用的 `id`，玩家在模型菜单看到的 `name` 与 `lane`，已知时还有 `family`、`series` 与 `vendor`。`contextOptions` 是可以选的上下文容量：`value`、`tokens` 与 `label`。
- `selected`：选择的模型的 `id`；跟随聊天时是 `null`。
- `selectedThinkingDepth`：选择的思考深度。空字符串代表照声明。
- `selectedThinkingDepthLabel`：思考深度在玩家语言里的名称。
- `selectedContextTier`：选择的上下文容量。0 代表默认。
- `contextTokens`：选择的模型的上下文容量，单位是 tokens；跟随聊天时是 0。

#### 错误

- `CONTEXT_UNAVAILABLE`：卡片没有声明这个 context，或 `source` 的 DLC 没有激活。
- `CONTEXT_UNAVAILABLE`：等了 10 秒仍没有对话。
- `INVALID_ARGS`：`id` 或 `source` 不合规则，或 `options` 有不存在的名称，例如 `souce`。
- `NETWORK`：请求失败，或没有收到响应。
- `NOT_SUPPORTED`：页面没有 context，或平台已经把它关闭。
- `RATE_LIMITED`：短时间内调用太多次。这次调用没有做任何事。有 `error.data.retryAfter` 时，等那么多秒再试。

#### 版本

- 2026-11-17 起提供。

检查 `sdk.capabilities().contexts`。是 `false` 时，这个页面没有 context，方法会以 `NOT_SUPPORTED` 拒绝。

#### 注意

- 平台增减模型时，列表会改变。卡片不得保存列表，也不得把模型 id 硬编码在程序里。

#### 示例

```js
sdk.context.models('npc')
  .then(({ models, selected }) => sdk.debug.log(models.map((model) => (model.id === selected ? '* ' : '') + model.name)))
  .catch((error) => sdk.debug.log('被拒绝：', error.code))
```

#### 另见

[`sdk.context.setModel`](#sdk.context.setModel)、[`sdk.context.pickModel`](#sdk.context.pickModel)

### `sdk.context.setModel` {#sdk.context.setModel}

#### 名称

`sdk.context.setModel` — 保存 context 使用的模型

#### 语法

```ts
sdk.context.setModel(id: string, modelId: string, options?: { source?: string; thinkingDepth?: string; contextTier?: number }): Promise<{ selected: string | null; thinkingDepth: string; thinkingDepthLabel: string; contextTier: number; contextTokens: number }>
```

#### 说明

保存这位玩家在这张卡、这个 context 使用的模型。所有实例和对话都适用，从下一次 `run` 开始生效；运行中的调用不变。

这是异步调用。页面还没有对话时，最多等 10 秒。

#### 参数

- `id` (`string`)：声明里的 `id`。
- `modelId` (`string`)：`sdk.context.models` 里的 `id`；`''` 代表重新跟随聊天。
- `options` (可省略)：模型的设置。
  - `source`：声明这个 context 的 DLC 的 `workshopId`。省略时是卡片本身。
  - `thinkingDepth`：这个模型提供的思考深度。省略时照声明。
  - `contextTier`：这个模型的 `contextOptions` 里的 `value`，或 100，代表卡片允许的最大容量。省略或 0 代表默认大小。

#### 返回值

Promise，值是保存的内容。

- `selected`：模型的 `id`；跟随聊天时是 `null`。
- `thinkingDepth`：保存的思考深度。空字符串代表照声明。
- `thinkingDepthLabel`：思考深度在玩家语言里的名称。
- `contextTier`：保存的上下文容量。0 代表默认。
- `contextTokens`：上下文容量，单位是 tokens；跟随聊天时是 0。

#### 错误

- `CHARGE_LIMIT`：用这个上下文容量时，一次调用的费用会高于 `maxChargePerCall`。
- `CONTEXT_UNAVAILABLE`：卡片没有声明这个 context，或 `source` 的 DLC 没有激活。
- `CONTEXT_UNAVAILABLE`：`modelId` 不在 `sdk.context.models` 的列表里。
- `CONTEXT_UNAVAILABLE`：等了 10 秒仍没有对话。
- `INVALID_ARGS`：`id` 或 `source` 不合规则，或 `options` 有不存在的名称，例如 `souce`。
- `INVALID_ARGS`：模型不提供这个思考深度或上下文容量，或只传了其中一个而没有模型。
- `MODEL_UNSUPPORTED`：这个模型或思考深度，不能搭配 context 需要的工具。
- `NETWORK`：请求失败，或没有收到响应。
- `NOT_SUPPORTED`：页面没有 context，或平台已经把它关闭。
- `RATE_LIMITED`：短时间内调用太多次。这次调用没有做任何事。有 `error.data.retryAfter` 时，等那么多秒再试。

#### 版本

- 2026-11-17 起提供。

检查 `sdk.capabilities().contexts`。是 `false` 时，这个页面没有 context，方法会以 `NOT_SUPPORTED` 拒绝。

#### 注意

- 每次调用都会替换整个选择。省略的思考深度或上下文容量会回到默认。
- 模型决定价格，卡片只有在玩家要求时才可以更换模型。

#### 示例

```js
const list = document.createElement('select')
list.onchange = () => sdk.context.setModel('npc', list.value).catch((error) => sdk.debug.log('被拒绝：', error.code))
sdk.stage.el().append(list)
sdk.stage.open('content')

sdk.context.models('npc').then(({ models, selected }) => {
  list.append(new Option('和聊天相同', ''))
  for (const model of models) list.append(new Option(model.name, model.id, false, model.id === selected))
}).catch((error) => sdk.debug.log('被拒绝：', error.code))
```

#### 另见

[`sdk.context.models`](#sdk.context.models)、[`sdk.context.pickModel`](#sdk.context.pickModel)、[让玩家选择模型](#model)

### `sdk.context.pickModel` {#sdk.context.pickModel}

#### 名称

`sdk.context.pickModel` — 为 context 打开玩家的模型菜单

#### 语法

```ts
sdk.context.pickModel(id: string, options?: { source?: string }): Promise<ContextModelPick | null>
```

#### 说明

为这个 context 打开页面的模型菜单。玩家确定之后，选择会像 `sdk.context.setModel` 一样保存。这是异步调用，会等到菜单关闭。

卡片必须在玩家点击时调用。

#### 参数

- `id` (`string`)：声明里的 `id`。
- `options` (可省略)：哪一份声明。
  - `source`：声明这个 context 的 DLC 的 `workshopId`。省略时是卡片本身。

#### 返回值

Promise。菜单关闭后完成：玩家取消时是 `null`，否则是他的选择。

- `model`：模型的 `id`；玩家选择和聊天相同的模型时是 `null`。
- `name`：模型的名称。
- `lane`：玩家在名称旁边看到的线路。
- `thinkingDepth`：选择的思考深度。空字符串代表照声明。
- `thinkingDepthLabel`：思考深度在玩家语言里的名称。
- `contextTier`：选择的上下文容量。0 代表默认。
- `contextTokens`：上下文容量，单位是 tokens。

#### 错误

- `BUSY`：菜单已经打开。
- `CONTEXT_UNAVAILABLE`：卡片没有声明这个 context，或 `source` 的 DLC 没有激活。
- `INVALID_ARGS`：`id` 或 `source` 不合规则，或 `options` 有不存在的名称，例如 `souce`。
- `NETWORK`：请求失败，或没有收到响应。
- `NOT_SUPPORTED`：`sdk.capabilities().modelPicker` 是 `false`。
- `UNAUTHORIZED`：不是在玩家点击时调用。

#### 版本

- 2026-12-20 起提供。

检查 `sdk.capabilities().modelPicker`。是 `false` 时，用 `sdk.context.models` 和 `sdk.context.setModel` 自己画列表。

#### 注意

- 点击只在很短的时间内有效。卡片必须在点击的处理函数里、任何 `await` 之前调用 `pickModel`。

#### 示例

```js
const pick = document.createElement('button')
pick.textContent = '选择模型'
pick.onclick = async () => {
  try {
    const choice = await sdk.context.pickModel('npc')
    if (choice) pick.textContent = choice.model ? choice.name : '和聊天相同'
  } catch (error) {
    sdk.debug.log('被拒绝：', error.code)
  }
}
sdk.stage.el().append(pick)
sdk.stage.open('content')
```

#### 另见

[`sdk.context.models`](#sdk.context.models)、[`sdk.context.setModel`](#sdk.context.setModel)、[让玩家选择模型](#model)

### `sdk.batch.open` {#sdk.batch.open}

#### 名称

`sdk.batch.open` — 为几次调用预留一笔预算

#### 语法

```ts
sdk.batch.open(options: { maxCharge: number; idempotencyKey?: string }): Promise<{ batchId: string; maxCharge: number; expiresAt: string }>
```

#### 说明

打开一个预算批次（以下称批次），从玩家的积分预留最多 `maxCharge` 积分。带着这个 `batchId` 的调用由这笔预算支付；剩下的不够时，调用会以 `INSUFFICIENT` 拒绝。批次属于打开它的那段对话。

这是异步调用。批次关闭或过期时，预留的积分会退回给玩家。几分钟内没有调用使用它，批次就会过期；每一次被接受的调用都会把时间往后延。

#### 参数

- `options`：预算。
  - `maxCharge`：所有调用合计最多使用的积分，从 1 开始的整数。
  - `idempotencyKey`：1 到 128 个英文字母、数字、`.`、`:`、`_` 或 `-`。用同一个 key 和同样的 `maxCharge` 再打开一次，会返回同一个批次。省略时使用新的 key。

#### 返回值

Promise，值是批次。

- `batchId`：传给 `sdk.context.run` 和 `sdk.message.send` 的 `batch`。
- `maxCharge`：预留的积分。
- `expiresAt`：没有调用使用时，批次过期的时间。长度未保证。

#### 错误

- `BATCH_CLOSED`：用这个 `idempotencyKey` 打开的批次已经关闭或过期。
- `CONFLICT`：`idempotencyKey` 之前用在不同的 `maxCharge`。
- `CONTEXT_UNAVAILABLE`：页面还没有对话。
- `INSUFFICIENT`：玩家的积分不到 `maxCharge`。
- `INVALID_ARGS`：`maxCharge` 不是从 1 开始的整数，或 `idempotencyKey` 不合规则。
- `NETWORK`：请求失败，或没有收到响应。要用同一个 `idempotencyKey` 再打开一次。
- `NOT_SUPPORTED`：页面没有 context，或平台已经把它关闭。
- `RATE_LIMITED`：一分钟内的估价与新批次超过 60 次。过 `error.data.retryAfter` 秒再试。

#### 限制

- 每位玩家一分钟内的估价与新批次合计 60 次。

#### 版本

- 2026-11-17 起提供。

检查 `sdk.capabilities().contexts`。是 `false` 时，这个页面没有 context，方法会以 `NOT_SUPPORTED` 拒绝。

#### 注意

- 卡片必须关闭自己打开的每一个批次，调用失败时也一样。关闭之前，积分会一直保留。

#### 示例

```js
async function round() {
  const { batchId } = await sdk.batch.open({ maxCharge: 50 })
  try {
    return await sdk.context.run('npc', { who: '莉娜', line: '轮到你了。' }, { instance: 'lina', batch: batchId })
  } finally {
    await sdk.batch.close(batchId)
  }
}

round().catch((error) => sdk.debug.log('被拒绝：', error.code))
```

#### 另见

[`sdk.batch.close`](#sdk.batch.close)、[`sdk.context.quoteMany`](#sdk.context.quoteMany)、[显示费用，或替几次调用设一个预算](#cost)

### `sdk.batch.close` {#sdk.batch.close}

#### 名称

`sdk.batch.close` — 关闭一笔预算

#### 语法

```ts
sdk.batch.close(batchId: string): Promise<{ batchId: string; status: 'closing' | 'closed'; charged: number; settled: boolean }>
```

#### 说明

关闭批次，把没有用到的积分退回给玩家。之后带着这个 `batchId` 的新调用会被拒绝。运行中的调用会继续完成，仍由批次支付；在那之前 `status` 是 `closing`。

这是异步调用。再次关闭已经关闭的批次也算成功，返回目前的数字。

#### 参数

- `batchId` (`string`)：`sdk.batch.open` 的 `batchId`。

#### 返回值

Promise，值是批次的数字。

- `batchId`：同一个 id。
- `status`：还有调用在运行或结算时是 `closing`，之后是 `closed`。
- `charged`：到目前为止使用的积分。
- `settled`：`charged` 是最后数字时为 `true`。

#### 错误

- `BATCH_CLOSED`：这段对话没有这个批次。
- `CONTEXT_UNAVAILABLE`：页面还没有对话。
- `INVALID_ARGS`：`batchId` 是空的，或不是字符串。
- `NETWORK`：请求失败，或没有收到响应。卡片可以再关闭一次。
- `NOT_SUPPORTED`：页面没有 context，或平台已经把它关闭。
- `RATE_LIMITED`：短时间内调用太多次。这次调用没有做任何事。有 `error.data.retryAfter` 时，等那么多秒再试。

#### 版本

- 2026-11-17 起提供。

检查 `sdk.capabilities().contexts`。是 `false` 时，这个页面没有 context，方法会以 `NOT_SUPPORTED` 拒绝。

#### 示例

```js
async function spent(batchId) {
  const { charged, settled } = await sdk.batch.close(batchId)
  return settled ? `${charged} 点` : `目前 ${charged} 点`
}

sdk.batch.open({ maxCharge: 50 })
  .then(({ batchId }) => spent(batchId))
  .then((text) => sdk.debug.log(text))
  .catch((error) => sdk.debug.log('被拒绝：', error.code))
```

#### 另见

[`sdk.batch.open`](#sdk.batch.open)

## 类型 {#types}

```ts
interface ClientMessage {
  role: 'user' | 'assistant'
  content: string
}
```

```ts
interface ContextEffectiveSettings {
  thinking: 'off' | 'on'
  maxOutputTokens: number
}
```

```ts
interface ContextModelInfo {
  id: string
  name: string
  lane?: string
  family?: string
  series?: string
  vendor?: string
  contextOptions?: ContextTierOption[]
  contextTokens?: number
}
```

```ts
interface ContextModelPick {
  model: string | null
  name: string
  lane: string
  thinkingDepth: string
  thinkingDepthLabel: string
  contextTier: number
  contextTokens: number
}
```

```ts
interface ContextQuote {
  model: {
    id: string
    name: string
  }
  expectedCharge: number
  maxCharge: number
  requestMaxCharge: number
  compactionMaxCharge: number
  generatedAt: string
  expiresAt: string
  effective?: ContextEffectiveSettings
  warnings?: ContextSettingWarning[]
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
interface ContextTierOption {
  value: number
  tokens: number
  label: string
}
```
