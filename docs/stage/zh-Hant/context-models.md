# context 的模型與費用

讓玩家為 context 選擇模型、顯示一次呼叫的費用，並替幾次呼叫設一個預算。

玩家沒有另外選擇時，context 使用玩家的聊天模型。模型決定價格，這一頁說明這兩件事；context 本身見[一張卡裡有多個 AI](contexts.md)。

## 讓玩家選擇模型 {#model}

```js
const button = document.createElement('button')
button.textContent = '莉娜的模型'
button.hidden = !sdk.capabilities().modelPicker
button.onclick = async () => {
  try {
    const choice = await sdk.context.pickModel('npc')
    if (choice) button.textContent = choice.model ? choice.name : '和聊天相同'
  } catch (error) {
    sdk.debug.log('被拒絕：', error.code)
  }
}
sdk.stage.el().append(button)
sdk.stage.open('content')
```

選單由平台繪製，會檢查哪些模型能執行這個 context，並為這位玩家、這張卡、這個 context 記住選擇，所有實例與對話都適用。要自己畫清單，用 [`models`](#sdk.context.models) 和 [`setModel`](#sdk.context.setModel)。

## 顯示費用，或替幾次呼叫設一個預算 {#cost}

`quote` 只估價、不執行。`batch.open` 預留一筆預算，由幾次呼叫共用。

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

council(1).catch((error) => sdk.debug.log('被拒絕：', error.code))
```

所有金額都是整數積分。需要估價時，在打開輸入、換模型或送出時各查一次，玩家打字時不查詢。

預設不顯示預估積分；要提供時放在設定裡，預設關閉，開啟後用 `expectedCharge` 顯示，並用 `maxCharge` 設定預算批次。最後扣的積分依照實際用量。不要每一回合都要玩家確認：直接呼叫 `run`，遇到 `INSUFFICIENT` 再處理。

還沒出現任何思考或文字就停止，以及還沒寫出文字就用完空間的回答，不扣積分。指定工具的呼叫以 `reasonCode: 'forced_tool_missing'` 結束時，寫出了文字、叫錯工具或呼叫多次，都按實際用量扣積分；完全沒寫任何內容，則共用玩家每天的免費空白次數（見 `blankReply`）；其他情況以 `charged` 為準。模型結束卻什麼都沒寫時，`blankReply` 會說明這次有沒有扣積分，以及玩家今天還剩幾次不扣積分。

## 參考 {#reference}

### `sdk.context.quote` {#sdk.context.quote}

#### 名稱

`sdk.context.quote` — 估算一次呼叫的積分

#### 語法

```ts
sdk.context.quote(id: string, vars: Record<string, unknown>, options?: { instance?: string; source?: string; worldbooks?: string[]; messages?: ClientMessage[] }): Promise<ContextQuote>
```

#### 說明

以玩家目前的模型，計算用同樣的參數呼叫 `sdk.context.run` 需要多少積分。這是非同步呼叫，不使用 AI、不扣積分，也不會建立實例。

#### 參數

- `id` (`string`)：宣告裡的 `id`。
- `vars` (`Record<string, unknown>`)：要傳給 `run` 的值。
- `options` (可省略)：呼叫會使用的內容。
  - `instance`：實例的 key：1 到 64 個英文字母、數字、`_` 或 `-`。省略時使用這個 context 的預設實例。
  - `source`：宣告這個 context 的 DLC 的 `workshopId`。省略時是卡片本身。
  - `worldbooks`：和 `run` 相同。
  - `messages`：和 `run` 相同。宣告了 `"assembly": "client"` 的 context 省略時，以用滿 `contextBudget` 估算。

#### 回傳值

Promise，值是估價。

- `model`：會作答的模型的 `id` 與 `name`。
- `expectedCharge`：預估積分，單位是積分；預設不顯示給玩家，僅在設定中開啟估價選項或玩家主動查看費用時顯示。
- `maxCharge`：這次呼叫最多使用的積分。用它設定[預算批次](#sdk.batch.open)。
- `requestMaxCharge`：`maxCharge` 裡屬於作答本身的部分。
- `compactionMaxCharge`：`maxCharge` 裡屬於先整理長歷史的部分。
- `generatedAt`：估價的時間。
- `expiresAt`：估價失效的時間。
- `effective`：模型實際會使用的 `thinking` 與 `maxOutputTokens`，已知時才有。
- `warnings`：模型不會照做的宣告設定，和 `run` 相同。

#### 錯誤

- `CHARGE_LIMIT`：估價高於宣告裡的 `maxChargePerCall`。
- `CONTEXT_UNAVAILABLE`：卡片沒有宣告這個 context，或 `source` 的 DLC 沒有啟用。
- `CONTEXT_UNAVAILABLE`：頁面還沒有對話。
- `INVALID_ARGS`：`id`、`instance` 或 `source` 不合規則，或 `options` 有不存在的名稱，例如 `instnace`。
- `INVALID_ARGS`：`vars` 不符合 `input.schema`。
- `LIMIT_REACHED`：指示與這次的內容放不進 `contextBudget`。
- `MODEL_UNSUPPORTED`：玩家的模型不能使用這個 context 需要的工具。
- `NETWORK`：請求失敗，或沒有收到回應。
- `NOT_SUPPORTED`：頁面沒有 context，或平台已經把它關閉。
- `RATE_LIMITED`：一分鐘內的估價與新批次超過 60 次。過 `error.data.retryAfter` 秒再試。

#### 限制

- 每位玩家一分鐘內的估價與新批次合計 60 次。

#### 版本

- 2026-11-17 起提供。

檢查 `sdk.capabilities().contexts`。是 `false` 時，這個頁面沒有 context，方法會以 `NOT_SUPPORTED` 拒絕。

#### 注意

- 最後扣的積分依照實際用量，可能低於或高於 `expectedCharge`。

#### 範例

```js
sdk.context.quote('npc', { who: '莉娜', line: '早安。' })
  .then((quote) => sdk.debug.log(`${quote.model.name} 約 ${quote.expectedCharge} 點`))
  .catch((error) => sdk.debug.log('被拒絕：', error.code))
```

#### 另見

[`sdk.context.quoteMany`](#sdk.context.quoteMany)、[`sdk.batch.open`](#sdk.batch.open)、[顯示費用，或替幾次呼叫設一個預算](#cost)

### `sdk.context.quoteMany` {#sdk.context.quoteMany}

#### 名稱

`sdk.context.quoteMany` — 一次估算幾次呼叫

#### 語法

```ts
sdk.context.quoteMany(items: Array<{ id: string; vars: Record<string, unknown>; instance?: string; source?: string; worldbooks?: string[]; messages?: ClientMessage[] }>): Promise<Array<{ ok: true; quote: ContextQuote } | { ok: false; code: string }>>
```

#### 說明

在一個請求裡估算最多 16 次呼叫，每一項的算法和 `sdk.context.quote` 相同。某一項無法估算時，不影響其他項。

#### 參數

- `items`：要估算的呼叫。
  - `id`：宣告裡的 `id`。
  - `vars`：要傳給 `run` 的值。
  - `instance`：和 `run` 相同。
  - `source`：和 `run` 相同。
  - `worldbooks`：和 `run` 相同。
  - `messages`：和 `run` 相同。

#### 回傳值

Promise。每一項一個結果，順序相同。

- `ok`：這一項能不能估算。
- `quote`：`ok` 是 `true` 時的估價，欄位和 `sdk.context.quote` 相同。
- `code`：`ok` 是 `false` 時的錯誤代碼，意思和 `sdk.context.quote` 相同。

#### 錯誤

- `CONTEXT_UNAVAILABLE`：頁面還沒有對話。
- `INVALID_ARGS`：沒有任何項目、超過 16 項，或合計超過 2 MiB。
- `INVALID_ARGS`：某一項的參數不合規則。不會估算任何一項。
- `NETWORK`：請求失敗，或沒有收到回應。
- `NOT_SUPPORTED`：頁面沒有 context，或平台已經把它關閉。
- `RATE_LIMITED`：這一分鐘剩下的估價次數不夠。不會估算任何一項。

#### 限制

- 每次最多 16 項、2 MiB。每一項都計入一分鐘 60 次。

#### 版本

- 2026-11-17 起提供。

檢查 `sdk.capabilities().contexts`。是 `false` 時，這個頁面沒有 context，方法會以 `NOT_SUPPORTED` 拒絕。

#### 範例

```js
sdk.context.quoteMany([
  { id: 'npc', instance: 'lina', vars: { who: '莉娜', line: '你好。' } },
  { id: 'npc', instance: 'theo', vars: { who: '西奧', line: '你好。' } },
])
  .then((list) => sdk.debug.log(list.filter((item) => item.ok).map((item) => item.quote.expectedCharge)))
  .catch((error) => sdk.debug.log('被拒絕：', error.code))
```

#### 另見

[`sdk.context.quote`](#sdk.context.quote)、[`sdk.batch.open`](#sdk.batch.open)、[顯示費用，或替幾次呼叫設一個預算](#cost)

### `sdk.context.models` {#sdk.context.models}

#### 名稱

`sdk.context.models` — 列出 context 可以使用的模型

#### 語法

```ts
sdk.context.models(id: string, options?: { source?: string }): Promise<{ models: ContextModelInfo[]; selected: string | null; selectedThinkingDepth: string; selectedThinkingDepthLabel: string; selectedContextTier: number; contextTokens: number }>
```

#### 說明

傳回可以執行這個 context 的模型，以及玩家的選擇。不能使用 context 所需工具的模型不會列出。這是非同步呼叫，不使用 AI，也不扣積分。

頁面還沒有對話時，最多等 10 秒。

#### 參數

- `id` (`string`)：宣告裡的 `id`。
- `options` (可省略)：哪一份宣告。
  - `source`：宣告這個 context 的 DLC 的 `workshopId`。省略時是卡片本身。

#### 回傳值

Promise，值是清單與選擇。

- `models`：模型清單。每個模型有給 `setModel` 用的 `id`，玩家在模型選單看到的 `name` 與 `lane`，已知時還有 `family`、`series` 與 `vendor`。`contextOptions` 是可以選的上下文容量：`value`、`tokens` 與 `label`。
- `selected`：選擇的模型的 `id`；跟隨聊天時是 `null`。
- `selectedThinkingDepth`：選擇的思考深度。空字串代表照宣告。
- `selectedThinkingDepthLabel`：思考深度在玩家語言裡的名稱。
- `selectedContextTier`：選擇的上下文容量。0 代表預設。
- `contextTokens`：選擇的模型的上下文容量，單位是 tokens；跟隨聊天時是 0。

#### 錯誤

- `CONTEXT_UNAVAILABLE`：卡片沒有宣告這個 context，或 `source` 的 DLC 沒有啟用。
- `CONTEXT_UNAVAILABLE`：等了 10 秒仍沒有對話。
- `INVALID_ARGS`：`id` 或 `source` 不合規則，或 `options` 有不存在的名稱，例如 `souce`。
- `NETWORK`：請求失敗，或沒有收到回應。
- `NOT_SUPPORTED`：頁面沒有 context，或平台已經把它關閉。
- `RATE_LIMITED`：短時間內呼叫太多次。這次呼叫沒有做任何事。有 `error.data.retryAfter` 時，等那麼多秒再試。

#### 版本

- 2026-11-17 起提供。

檢查 `sdk.capabilities().contexts`。是 `false` 時，這個頁面沒有 context，方法會以 `NOT_SUPPORTED` 拒絕。

#### 注意

- 平台增減模型時，清單會改變。卡片不得儲存清單，也不得把模型 id 寫死在程式裡。

#### 範例

```js
sdk.context.models('npc')
  .then(({ models, selected }) => sdk.debug.log(models.map((model) => (model.id === selected ? '* ' : '') + model.name)))
  .catch((error) => sdk.debug.log('被拒絕：', error.code))
```

#### 另見

[`sdk.context.setModel`](#sdk.context.setModel)、[`sdk.context.pickModel`](#sdk.context.pickModel)

### `sdk.context.setModel` {#sdk.context.setModel}

#### 名稱

`sdk.context.setModel` — 儲存 context 使用的模型

#### 語法

```ts
sdk.context.setModel(id: string, modelId: string, options?: { source?: string; thinkingDepth?: string; contextTier?: number }): Promise<{ selected: string | null; thinkingDepth: string; thinkingDepthLabel: string; contextTier: number; contextTokens: number }>
```

#### 說明

儲存這位玩家在這張卡、這個 context 使用的模型。所有實例和對話都適用，從下一次 `run` 開始生效；執行中的呼叫不變。

這是非同步呼叫。頁面還沒有對話時，最多等 10 秒。

#### 參數

- `id` (`string`)：宣告裡的 `id`。
- `modelId` (`string`)：`sdk.context.models` 裡的 `id`；`''` 代表重新跟隨聊天。
- `options` (可省略)：模型的設定。
  - `source`：宣告這個 context 的 DLC 的 `workshopId`。省略時是卡片本身。
  - `thinkingDepth`：這個模型提供的思考深度。省略時照宣告。
  - `contextTier`：這個模型的 `contextOptions` 裡的 `value`，或 100，代表卡片允許的最大容量。省略或 0 代表預設大小。

#### 回傳值

Promise，值是儲存的內容。

- `selected`：模型的 `id`；跟隨聊天時是 `null`。
- `thinkingDepth`：儲存的思考深度。空字串代表照宣告。
- `thinkingDepthLabel`：思考深度在玩家語言裡的名稱。
- `contextTier`：儲存的上下文容量。0 代表預設。
- `contextTokens`：上下文容量，單位是 tokens；跟隨聊天時是 0。

#### 錯誤

- `CHARGE_LIMIT`：用這個上下文容量時，一次呼叫的費用會高於 `maxChargePerCall`。
- `CONTEXT_UNAVAILABLE`：卡片沒有宣告這個 context，或 `source` 的 DLC 沒有啟用。
- `CONTEXT_UNAVAILABLE`：`modelId` 不在 `sdk.context.models` 的清單裡。
- `CONTEXT_UNAVAILABLE`：等了 10 秒仍沒有對話。
- `INVALID_ARGS`：`id` 或 `source` 不合規則，或 `options` 有不存在的名稱，例如 `souce`。
- `INVALID_ARGS`：模型不提供這個思考深度或上下文容量，或只傳了其中一個而沒有模型。
- `MODEL_UNSUPPORTED`：這個模型或思考深度，不能搭配 context 需要的工具。
- `NETWORK`：請求失敗，或沒有收到回應。
- `NOT_SUPPORTED`：頁面沒有 context，或平台已經把它關閉。
- `RATE_LIMITED`：短時間內呼叫太多次。這次呼叫沒有做任何事。有 `error.data.retryAfter` 時，等那麼多秒再試。

#### 版本

- 2026-11-17 起提供。

檢查 `sdk.capabilities().contexts`。是 `false` 時，這個頁面沒有 context，方法會以 `NOT_SUPPORTED` 拒絕。

#### 注意

- 每次呼叫都會取代整個選擇。省略的思考深度或上下文容量會回到預設。
- 模型決定價格，卡片只有在玩家要求時才可以更換模型。

#### 範例

```js
const list = document.createElement('select')
list.onchange = () => sdk.context.setModel('npc', list.value).catch((error) => sdk.debug.log('被拒絕：', error.code))
sdk.stage.el().append(list)
sdk.stage.open('content')

sdk.context.models('npc').then(({ models, selected }) => {
  list.append(new Option('和聊天相同', ''))
  for (const model of models) list.append(new Option(model.name, model.id, false, model.id === selected))
}).catch((error) => sdk.debug.log('被拒絕：', error.code))
```

#### 另見

[`sdk.context.models`](#sdk.context.models)、[`sdk.context.pickModel`](#sdk.context.pickModel)、[讓玩家選擇模型](#model)

### `sdk.context.pickModel` {#sdk.context.pickModel}

#### 名稱

`sdk.context.pickModel` — 為 context 打開玩家的模型選單

#### 語法

```ts
sdk.context.pickModel(id: string, options?: { source?: string }): Promise<ContextModelPick | null>
```

#### 說明

為這個 context 打開頁面的模型選單。玩家確定之後，選擇會像 `sdk.context.setModel` 一樣儲存。這是非同步呼叫，會等到選單關閉。

卡片必須在玩家點擊時呼叫。

#### 參數

- `id` (`string`)：宣告裡的 `id`。
- `options` (可省略)：哪一份宣告。
  - `source`：宣告這個 context 的 DLC 的 `workshopId`。省略時是卡片本身。

#### 回傳值

Promise。選單關閉後完成：玩家取消時是 `null`，否則是他的選擇。

- `model`：模型的 `id`；玩家選擇和聊天相同的模型時是 `null`。
- `name`：模型的名稱。
- `lane`：玩家在名稱旁邊看到的線路。
- `thinkingDepth`：選擇的思考深度。空字串代表照宣告。
- `thinkingDepthLabel`：思考深度在玩家語言裡的名稱。
- `contextTier`：選擇的上下文容量。0 代表預設。
- `contextTokens`：上下文容量，單位是 tokens。

#### 錯誤

- `BUSY`：選單已經打開。
- `CONTEXT_UNAVAILABLE`：卡片沒有宣告這個 context，或 `source` 的 DLC 沒有啟用。
- `INVALID_ARGS`：`id` 或 `source` 不合規則，或 `options` 有不存在的名稱，例如 `souce`。
- `NETWORK`：請求失敗，或沒有收到回應。
- `NOT_SUPPORTED`：`sdk.capabilities().modelPicker` 是 `false`。
- `UNAUTHORIZED`：不是在玩家點擊時呼叫。

#### 版本

- 2026-12-20 起提供。

檢查 `sdk.capabilities().modelPicker`。是 `false` 時，用 `sdk.context.models` 和 `sdk.context.setModel` 自己畫清單。

#### 注意

- 點擊只在很短的時間內有效。卡片必須在點擊的處理函式裡、任何 `await` 之前呼叫 `pickModel`。

#### 範例

```js
const pick = document.createElement('button')
pick.textContent = '選擇模型'
pick.onclick = async () => {
  try {
    const choice = await sdk.context.pickModel('npc')
    if (choice) pick.textContent = choice.model ? choice.name : '和聊天相同'
  } catch (error) {
    sdk.debug.log('被拒絕：', error.code)
  }
}
sdk.stage.el().append(pick)
sdk.stage.open('content')
```

#### 另見

[`sdk.context.models`](#sdk.context.models)、[`sdk.context.setModel`](#sdk.context.setModel)、[讓玩家選擇模型](#model)

### `sdk.batch.open` {#sdk.batch.open}

#### 名稱

`sdk.batch.open` — 為幾次呼叫預留一筆預算

#### 語法

```ts
sdk.batch.open(options: { maxCharge: number; idempotencyKey?: string }): Promise<{ batchId: string; maxCharge: number; expiresAt: string }>
```

#### 說明

打開一個預算批次（以下稱批次），從玩家的積分預留最多 `maxCharge` 積分。帶著這個 `batchId` 的呼叫由這筆預算支付；剩下的不夠時，呼叫會以 `INSUFFICIENT` 拒絕。批次屬於打開它的那段對話。

這是非同步呼叫。批次關閉或過期時，預留的積分會退回給玩家。幾分鐘內沒有呼叫使用它，批次就會過期；每一次被接受的呼叫都會把時間往後延。

#### 參數

- `options`：預算。
  - `maxCharge`：所有呼叫合計最多使用的積分，從 1 開始的整數。
  - `idempotencyKey`：1 到 128 個英文字母、數字、`.`、`:`、`_` 或 `-`。用同一個 key 和同樣的 `maxCharge` 再打開一次，會傳回同一個批次。省略時使用新的 key。

#### 回傳值

Promise，值是批次。

- `batchId`：傳給 `sdk.context.run` 和 `sdk.message.send` 的 `batch`。
- `maxCharge`：預留的積分。
- `expiresAt`：沒有呼叫使用時，批次過期的時間。長度未保證。

#### 錯誤

- `BATCH_CLOSED`：用這個 `idempotencyKey` 打開的批次已經關閉或過期。
- `CONFLICT`：`idempotencyKey` 之前用在不同的 `maxCharge`。
- `CONTEXT_UNAVAILABLE`：頁面還沒有對話。
- `INSUFFICIENT`：玩家的積分不到 `maxCharge`。
- `INVALID_ARGS`：`maxCharge` 不是從 1 開始的整數，或 `idempotencyKey` 不合規則。
- `NETWORK`：請求失敗，或沒有收到回應。要用同一個 `idempotencyKey` 再打開一次。
- `NOT_SUPPORTED`：頁面沒有 context，或平台已經把它關閉。
- `RATE_LIMITED`：一分鐘內的估價與新批次超過 60 次。過 `error.data.retryAfter` 秒再試。

#### 限制

- 每位玩家一分鐘內的估價與新批次合計 60 次。

#### 版本

- 2026-11-17 起提供。

檢查 `sdk.capabilities().contexts`。是 `false` 時，這個頁面沒有 context，方法會以 `NOT_SUPPORTED` 拒絕。

#### 注意

- 卡片必須關閉自己打開的每一個批次，呼叫失敗時也一樣。關閉之前，積分會一直保留。

#### 範例

```js
async function round() {
  const { batchId } = await sdk.batch.open({ maxCharge: 50 })
  try {
    return await sdk.context.run('npc', { who: '莉娜', line: '輪到你了。' }, { instance: 'lina', batch: batchId })
  } finally {
    await sdk.batch.close(batchId)
  }
}

round().catch((error) => sdk.debug.log('被拒絕：', error.code))
```

#### 另見

[`sdk.batch.close`](#sdk.batch.close)、[`sdk.context.quoteMany`](#sdk.context.quoteMany)、[顯示費用，或替幾次呼叫設一個預算](#cost)

### `sdk.batch.close` {#sdk.batch.close}

#### 名稱

`sdk.batch.close` — 關閉一筆預算

#### 語法

```ts
sdk.batch.close(batchId: string): Promise<{ batchId: string; status: 'closing' | 'closed'; charged: number; settled: boolean }>
```

#### 說明

關閉批次，把沒有用到的積分退回給玩家。之後帶著這個 `batchId` 的新呼叫會被拒絕。執行中的呼叫會繼續完成，仍由批次支付；在那之前 `status` 是 `closing`。

這是非同步呼叫。再次關閉已經關閉的批次也算成功，傳回目前的數字。

#### 參數

- `batchId` (`string`)：`sdk.batch.open` 的 `batchId`。

#### 回傳值

Promise，值是批次的數字。

- `batchId`：同一個 id。
- `status`：還有呼叫在執行或結算時是 `closing`，之後是 `closed`。
- `charged`：到目前為止使用的積分。
- `settled`：`charged` 是最後數字時為 `true`。

#### 錯誤

- `BATCH_CLOSED`：這段對話沒有這個批次。
- `CONTEXT_UNAVAILABLE`：頁面還沒有對話。
- `INVALID_ARGS`：`batchId` 是空的，或不是字串。
- `NETWORK`：請求失敗，或沒有收到回應。卡片可以再關閉一次。
- `NOT_SUPPORTED`：頁面沒有 context，或平台已經把它關閉。
- `RATE_LIMITED`：短時間內呼叫太多次。這次呼叫沒有做任何事。有 `error.data.retryAfter` 時，等那麼多秒再試。

#### 版本

- 2026-11-17 起提供。

檢查 `sdk.capabilities().contexts`。是 `false` 時，這個頁面沒有 context，方法會以 `NOT_SUPPORTED` 拒絕。

#### 範例

```js
async function spent(batchId) {
  const { charged, settled } = await sdk.batch.close(batchId)
  return settled ? `${charged} 點` : `目前 ${charged} 點`
}

sdk.batch.open({ maxCharge: 50 })
  .then(({ batchId }) => spent(batchId))
  .then((text) => sdk.debug.log(text))
  .catch((error) => sdk.debug.log('被拒絕：', error.code))
```

#### 另見

[`sdk.batch.open`](#sdk.batch.open)

## 型別 {#types}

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
