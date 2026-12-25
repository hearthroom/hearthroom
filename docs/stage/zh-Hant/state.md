# 卡片數值

用 `sdk.state` 讀取劇情需要記準的數值，例如金錢或好感度，顯示出來，並從腳本改變。

卡片數值是卡片宣告、由聊天裡的 AI 持續更新的資料：金錢、好感度、物品、目前的地點。AI 每一輪都會讀到目前的數值，並記下劇情造成的改變。每次改變都屬於某一則訊息，所以在聊天裡回到先前的訊息，數值也會跟著回去。

劇情必須知道的內容用卡片數值；跨對話屬於玩家的內容用[存檔](saves.md)。

## 宣告數值 {#declare}

在卡片資料夾放 `variables.json`：

```json
{
  "convention": "plain",
  "data": { "money": 120, "place": "港口", "lina": { "affection": 50 } }
}
```

`data` 是對話開始時的數值：寫成 JSON 最多 16 KiB、8 層、400 個 key，單一文字最多 2 KiB。可以另外附上 `variables.md`，告訴 AI 每個數值的意思，以及什麼會改變它。

## 顯示數值 {#show}

```js
const money = document.createElement('p')
sdk.stage.el().append(money)
sdk.stage.open('content')

function show(now) {
  money.textContent = now ? `金錢：${now.data.money}` : ''
}

show(sdk.state.get())
sdk.on('state:change', show)
```

要先用 `sdk.state.get()` 畫一次。對話只有開始時的數值時，頁面打開不會發出事件。

## 從腳本改變數值 {#change}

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
  .then(() => sdk.debug.log('剩下的錢：', values.money))
  .catch((error) => sdk.debug.log('被拒絕：', error.code))
```

`spend` 會等前一筆完成，所以連按兩下時兩筆都會扣款。玩家付不起時傳回 `false`。

聊天的 AI 在下一輪會讀到新的數值，頁面則不會：`sdk.state.get()` 會維持舊的數值，直到之後的回覆改變了某個數值，或頁面重新載入這段對話；`state:change` 也不會送出。所以範例留下 `set` 傳回的 `data`，下一筆從它開始算。如果改用 `sdk.state.get()`，第二筆會蓋掉第一筆。AI 回覆後由 `state:change` 帶來新的數值，換到另一段對話時由 `conversation:switch` 重新讀取。

## 常見錯誤 {#mistakes}

- **`set` 之後讀取 `sdk.state.get()`。** 傳回的仍是舊的數值。要使用 `set` 傳回的 `data`。
- **在回覆途中改變數值。** AI 這時也在改變數值，所以 `set` 會得到 `BUSY`。請玩家等回覆結束後再試，或等 `generation:phase` 變成 `idle`。
- **同時開始兩筆改變。** 兩筆都從相同的數值算起，後一筆會蓋掉前一筆。送出一筆，等它完成，再算下一筆。
- **加入沒有宣告的 key。** 結構由 `variables.json` 固定。會增加項目的內容，例如物品，要宣告成空物件 `{}`。
- **沒有檢查就讀取 `data`。** 沒有數值的卡片，`sdk.state.get()` 是 `null`。

## 參考 {#reference}

### `sdk.state.get` {#sdk.state.get}

#### 名稱

`sdk.state.get` — 讀取目前的卡片數值

#### 語法

```ts
sdk.state.get(): CardStatePayload | null
```

#### 說明

傳回目前生效的數值：最近一則記下數值的訊息的那一份，或對話開始時的數值。這是同步呼叫，不會送出請求。每次呼叫都傳回新的複本。

#### 回傳值

目前的數值；卡片沒有數值時是 `null`。

- `messageId`：記下這份數值的訊息。對話開始時的數值是 `null`。
- `data`：數值，結構和 `variables.json` 的 `data` 相同。
- `changes`：這則訊息改變了什麼。每一項有 `op` 與 `path`，已知時還有 `key`、`old`、`new` 與 `reason`。

#### 錯誤

沒有。

#### 版本

- 2026-11-09 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- `sdk.state.set` 寫入的數值，要等之後的回覆改變了數值，或頁面重新載入這段對話，才會出現在這裡。

#### 範例

```js
const now = sdk.state.get()
sdk.debug.log(now ? now.data : '這張卡沒有數值')
```

#### 另見

[`sdk.state.of`](#sdk.state.of)、[`sdk.state.set`](#sdk.state.set)、[`state:change`](#state:change)

### `sdk.state.of` {#sdk.state.of}

#### 名稱

`sdk.state.of` — 讀取某則訊息當時的數值

#### 語法

```ts
sdk.state.of(messageId: string): CardStatePayload | null
```

#### 說明

傳回某則訊息當時生效的數值：它自己記下的那一份，或在它之前最近的一份。這是同步呼叫，不會送出請求。

#### 參數

- `messageId` (`string`)：頁面上某則訊息的 `id` 或 `serverId`。

#### 回傳值

數值，形式和 `sdk.state.get` 相同；頁面沒有這則訊息，或卡片沒有數值時是 `null`。

- 欄位和 `sdk.state.get` 相同。

#### 錯誤

沒有。

#### 版本

- 2026-11-09 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 頁面還沒載入的訊息會得到 `null`。較舊的訊息在玩家往上捲動時載入。

#### 範例

```js
sdk.on('message:done', ({ id }) => {
  const then = sdk.state.of(id)
  if (then) sdk.debug.log(then.changes)
})
```

#### 另見

[`sdk.state.get`](#sdk.state.get)、[`state:change`](#state:change)

### `sdk.state.set` {#sdk.state.set}

#### 名稱

`sdk.state.set` — 改變卡片數值

#### 語法

```ts
sdk.state.set(patch: Record<string, unknown>): Promise<{ data: unknown; changes: unknown[]; seq: number }>
```

#### 說明

在玩家最近一則訊息的位置，替換指定路徑的數值。這是非同步呼叫，不使用 AI，也不扣積分。所有路徑會一起改變，或全部不變。

#### 參數

- `patch` (`Record<string, unknown>`)：一般物件，從路徑對應到新的數值。路徑是 key，或用 `.` 連起來的幾個 key，清單裡的位置寫成 `[0]`：`money`、`lina.affection`、`quests[0]`。

#### 回傳值

Promise。平台儲存數值之後完成。

- `data`：改變之後的全部數值。
- `changes`：這一輪改變了什麼，包括同一輪較早的改變。
- `seq`：這份數值在聊天裡屬於哪個位置。

#### 錯誤

- `BUSY`：聊天裡的 AI 正在回覆。
- `CONTEXT_UNAVAILABLE`：頁面還沒有對話。
- `INVALID_ARGS`：`patch` 是空的、不是一般物件，或寫成 JSON 超過 16 KiB。
- `INVALID_ARGS`：路徑不存在、數值的型別和原本不同，或結構固定的物件會多出或少掉 key。
- `INVALID_ARGS`：數值會超過 `variables.json` 的限制。
- `INVALID_ARGS`：卡片沒有數值。
- `NETWORK`：請求失敗，或沒有收到回應。可以用同樣的數值再設定一次。
- `NOT_SUPPORTED`：頁面沒有 context，或平台已經把它關閉。
- `RATE_LIMITED`：短時間內呼叫太多次。這次呼叫沒有做任何事。有 `error.data.retryAfter` 時，等那麼多秒再試。

#### 限制

- `patch`：寫成 JSON 最多 16 KiB。

#### 版本

- 2026-11-17 起提供。

檢查 `sdk.capabilities().contexts`。是 `false` 時，這個方法會以 `NOT_SUPPORTED` 拒絕。

#### 注意

- 頁面不會收到這次改變：不會發出 `state:change`；在之後的回覆改變了數值，或頁面重新載入這段對話之前，`sdk.state.get()` 傳回的仍是舊的數值。卡片必須用傳回的 `data` 計算下一次改變。
- `set` 是寫入數值，不是加上數值。卡片必須等一次呼叫完成，再計算下一次。
- 命令列工具的預覽在 `sdk.state.set` 之後會送出 `state:change`，聊天頁不會。

#### 範例

```js
async function buyTwice() {
  const now = sdk.state.get()
  if (!now) return
  const first = await sdk.state.set({ place: '市場', money: now.data.money - 20 })
  const second = await sdk.state.set({ money: first.data.money - 5 })
  sdk.debug.log(second.data.money)
}

buyTwice().catch((error) => sdk.debug.log('被拒絕：', error.code))
```

#### 另見

[`sdk.state.get`](#sdk.state.get)、[從腳本改變數值](#change)

### `state:change` {#state:change}

#### 名稱

`state:change` — 卡片數值改變了

#### 語法

```ts
sdk.on('state:change', (data: CardStatePayload) => void)
```

#### 說明

頁面收到某則訊息記下的數值時發出，每一則這樣的訊息一次，依照順序。在那之後才登記的處理函式，會立刻收到最後一次的事件。

先前的訊息被改寫或移除時，會為每一則仍有數值的訊息重新發出一次，目前的數值在最後。玩家換到另一段對話時，如果卡片有數值，會以對話開始時的數值發出一次。

#### 參數

- `data` (`CardStatePayload`)：這份數值。
  - `messageId`：記下數值的訊息。對話開始時的數值是 `null`。
  - `data`：數值，結構和 `variables.json` 的 `data` 相同。
  - `changes`：這則訊息改變了什麼，和 `sdk.state.get` 相同。對話開始時的數值是空陣列。

#### 版本

- 2026-11-09 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 頁面打開時，如果還沒有任何訊息記下數值，不會發出事件。卡片必須用 `sdk.state.get()` 讀一次。
- 載入較舊的訊息不會發出這個事件。
- `sdk.state.set` 不會發出這個事件。

#### 範例

```js
sdk.on('state:change', ({ data, changes }) => {
  for (const change of changes) sdk.debug.log(change.path, change.old, change.new)
  sdk.debug.log(data)
})
```

#### 另見

[`sdk.state.get`](#sdk.state.get)、[`sdk.state.set`](#sdk.state.set)

## 型別 {#types}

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
