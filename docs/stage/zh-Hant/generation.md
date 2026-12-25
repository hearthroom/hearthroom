# 模型與回覆狀態

顯示由哪個模型回答、AI 正在做什麼，以及回覆為什麼失敗。

一次回覆可能需要幾秒到幾分鐘。隱藏訊息的卡片可以用這些功能告訴玩家事情正在進行。

## 顯示 AI 正在做什麼 {#progress}

```js
const words = { idle: '可以輸入', preparing: '送出中', summarizing: '整理劇情', thinking: '思考中', writing: '書寫中' }
const line = document.createElement('p')
sdk.stage.el().append(line)
sdk.stage.open('content')
const show = ({ phase }) => { line.textContent = words[phase] }
show(sdk.generation.get())
sdk.on('generation:phase', show)
```

| `phase` | 說明 |
|---|---|
| `idle` | 沒有正在進行的回覆。 |
| `preparing` | 訊息已經送出，還沒有收到任何內容。 |
| `summarizing` | 平台在回覆開始之前整理到目前為止的劇情，可能需要幾十秒。 |
| `thinking` | 模型正在思考，正文還沒有開始。 |
| `writing` | 正在收到正文。 |

一次回覆可能略過其中幾個階段。這些階段只說明聊天裡的回覆，不包括 [`sdk.context`](contexts.md) 的呼叫。

## 回覆失敗時 {#outcome}

頁面會在訊息下方顯示附有按鈕的通知。`outcome` 有同樣的文字和按鈕，所以使用自己畫面的卡片可以顯示在畫面裡：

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
    button.onclick = () => sdk.generation.act(action).catch((error) => sdk.debug.log('被拒絕：', error.code))
    box.append(button)
  }
}
show(sdk.generation.get().outcome)
sdk.on('generation:outcome', show)
```

| `kind` | 說明 |
|---|---|
| `model-error` | 模型發生錯誤。 |
| `network-error` | 連線失敗。 |
| `server-error` | 平台發生錯誤。 |
| `rate-limit` | 請求太頻繁。 |
| `quota` | 積分不足。 |
| `filtered` | 模型拒絕了內容。 |
| `length-cap` | 回覆到達長度上限。 |
| `stopped` | 玩家停止了回覆。 |
| `compact-retryable` | 整理劇情失敗。 |
| `outcome-unconfirmed` | 還不知道結果，稍後會自動出現。沒有按鈕。 |
| `interrupted` | 準備過程中斷，可以從那裡繼續。 |

`switch-model`、`switch-lane`、`model-settings`、`capacity` 和 `edit-message` 會打開頁面的視窗，顯示在卡片的畫面上方。其他動作會直接開始。

以後可能增加新的種類。遇到卡片不認得的種類時，要顯示 `label` 和 `sub`。

## 常見錯誤 {#mistakes}

- **用計時器按通知的按鈕。** `sdk.generation.act` 只在玩家點擊時有效。
- **把 `cost` 和數字比較。** 它是文字，也可能是範圍，例如 `127–251`。
- **依照模型的名稱判斷。** 名稱會改變。要讀取 `capabilities`。

## 參考 {#reference}

### `sdk.model.get` {#sdk.model.get}

#### 名稱

`sdk.model.get` — 讀取玩家選擇的模型

#### 語法

```ts
sdk.model.get(): { name: string; cost: string; capabilities: ModelCapabilities }
```

#### 說明

這是同步呼叫。

#### 回傳值

物件。

- `name`：頁面顯示的模型名稱。頁面還不知道時是空的。
- `cost`：下一次回覆預估使用的積分，是文字，可能是範圍。頁面還不知道時是空的。
- `capabilities`：模型的能力，每一項是 `supported`、`unsupported` 或 `unknown`。
- `capabilities.tools`：模型可以使用[卡片工具](tools.md)。
- `capabilities.forcedTools`：可以要求模型一定要使用某個工具。帶有 `tool` 的訊息需要這一項和 `tools`。
- `capabilities.jsonSchema`：模型可以依照指定的 JSON 格式回答。
- `capabilities.imageInput`：模型可以讀取圖片。

#### 錯誤

沒有。

#### 版本

- 2026-10-08 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 卡片不能更換聊天使用的模型。玩家用輸入區的模型按鈕選擇。

#### 範例

```js
const { name, cost, capabilities } = sdk.model.get()
sdk.debug.log(name, cost, capabilities.forcedTools)
```

#### 另見

[`model:change`](#model:change)、[要求作答](tools.md#ask)、[context 的模型與費用](context-models.md)

### `model:change` {#model:change}

#### 名稱

`model:change` — 模型、費用或能力改變了

#### 語法

```ts
sdk.on('model:change', (data: { name: string; cost: string; capabilities: ModelCapabilities }) => void)
```

#### 說明

玩家選擇另一個模型時，以及下一次回覆的預估積分改變時發出。

#### 參數

- `data`：新的內容，和 `sdk.model.get()` 傳回的相同。
  - `name`：模型的名稱。
  - `cost`：下一次回覆預估使用的積分，是文字。
  - `capabilities`：模型的能力。

#### 版本

- 2026-10-08 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 預估積分會隨對話增加，所以每次回覆之後都可能發出這個事件。

#### 範例

```js
sdk.on('model:change', ({ name, cost }) => sdk.debug.log(name, cost))
```

#### 另見

[`sdk.model.get`](#sdk.model.get)

### `sdk.generation.get` {#sdk.generation.get}

#### 名稱

`sdk.generation.get` — 讀取 AI 正在做什麼

#### 語法

```ts
sdk.generation.get(): { phase: 'idle' | 'preparing' | 'summarizing' | 'thinking' | 'writing'; since: number; outcome: TurnOutcome | null }
```

#### 說明

這是同步呼叫。

#### 回傳值

物件。

- `phase`：`idle`、`preparing`、`summarizing`、`thinking` 或 `writing`。參見[表格](#progress)。
- `since`：這個階段開始的時間，毫秒，和 `Date.now()` 的計時方式相同。
- `outcome`：上一次回覆怎麼失敗的。正常結束或正在回覆時是 `null`。
- `outcome.kind`：失敗的種類。參見[表格](#outcome)。
- `outcome.label`：通知的標題，使用玩家的語言。
- `outcome.sub`：通知的內容。
- `outcome.actions`：通知的按鈕。每個有 `sdk.generation.act` 使用的 `action`，以及 `label`。

#### 錯誤

沒有。

#### 版本

- 2026-10-08 起提供。

能執行卡片腳本的頁面都有。

#### 範例

```js
const { phase, since } = sdk.generation.get()
sdk.debug.log(phase, Math.round((Date.now() - since) / 1000), '秒')
```

#### 另見

[`generation:phase`](#generation:phase)、[`generation:outcome`](#generation:outcome)、[`sdk.generation.act`](#sdk.generation.act)

### `sdk.generation.act` {#sdk.generation.act}

#### 名稱

`sdk.generation.act` — 按下失敗通知的按鈕

#### 語法

```ts
sdk.generation.act(action: string): Promise<void>
```

#### 說明

效果和玩家按下頁面上的按鈕相同。重試時不會再送出一次訊息。

#### 參數

- `action` (`string`)：`outcome.actions[].action` 的其中一個。全部的名稱：`retry`, `continue`, `switch-model`, `model-settings`, `capacity`, `refresh`, `retry-stream-off`, `edit-message`, `switch-lane`, `resend-traditional`。

#### 回傳值

Promise，在頁面接受這個動作時完成，不會等到回覆寫完。

#### 錯誤

- `BUSY`：正在回覆。
- `HOST_DENIED`：這個頁面沒有回覆的按鈕。
- `INVALID_ARGS`：`action` 不是字串，或現在的通知沒有這個按鈕。
- `NOT_SUPPORTED`：這個頁面不能送出訊息。
- `RATE_LIMITED`：60 秒內呼叫超過 3 次。
- `UNAUTHORIZED`：不是在玩家點擊時呼叫。

#### 限制

- 60 秒內最多 3 次。

#### 版本

- 2026-10-09 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 新的回覆會扣積分，和頁面上的按鈕相同。

#### 範例

```js
const again = document.createElement('button')
again.textContent = '再試一次'
again.onclick = () => {
  const can = sdk.generation.get().outcome?.actions.some(({ action }) => action === 'retry')
  if (can) sdk.generation.act('retry').catch((error) => sdk.debug.log('被拒絕：', error.code))
}
sdk.stage.el().append(again)
sdk.stage.open('content')
```

#### 另見

[`sdk.generation.get`](#sdk.generation.get)、[`generation:outcome`](#generation:outcome)

### `generation:phase` {#generation:phase}

#### 名稱

`generation:phase` — AI 進入另一個階段

#### 語法

```ts
sdk.on('generation:phase', (data: { phase: 'idle' | 'preparing' | 'summarizing' | 'thinking' | 'writing'; since: number }) => void)
```

#### 說明

每次改變時發出一次。

#### 參數

- `data`：新的階段。
  - `phase`：階段的名稱。參見[表格](#progress)。
  - `since`：開始的時間，毫秒。

#### 版本

- 2026-10-08 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 之後才加上的處理函式，不會得到現在的階段。要先讀取 `sdk.generation.get()`。

#### 範例

```js
sdk.on('generation:phase', ({ phase }) => sdk.debug.log(phase))
```

#### 另見

[`sdk.generation.get`](#sdk.generation.get)、[`message:stream`](messages.md#message:stream)

### `generation:outcome` {#generation:outcome}

#### 名稱

`generation:outcome` — 失敗通知出現、改變或消失

#### 語法

```ts
sdk.on('generation:outcome', (data: TurnOutcome | null) => void)
```

#### 說明

失敗之後開始新的回覆時，以 `null` 發出。

#### 參數

- `data` (`TurnOutcome | null`)：通知的內容。沒有通知時是 `null`。
  - `kind`：失敗的種類。參見[表格](#outcome)。
  - `label`：通知的標題。
  - `sub`：通知的內容。
  - `actions`：通知的按鈕。

#### 版本

- 2026-10-09 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 之後才加上的處理函式，不會得到現在的通知。要先讀取 `sdk.generation.get().outcome`。

#### 範例

```js
sdk.on('generation:outcome', (outcome) => sdk.debug.log(outcome ? outcome.kind : '沒有失敗'))
```

#### 另見

[`sdk.generation.get`](#sdk.generation.get)、[`sdk.generation.act`](#sdk.generation.act)

## 型別 {#types}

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
