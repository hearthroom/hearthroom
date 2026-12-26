# 對話歷史

讀取對話的全部訊息，包括不在頁面上的，並得知每一次改變。

頁面只畫出看得到的部分附近的訊息。卡片需要依照整個故事計算時，例如日記或分數，用 `sdk.history` 讀取訊息。

## 讀取全部 {#read-all}

```js
async function readAll() {
  for (;;) {
    try {
      const messages = []
      let page = await sdk.history.list({ content: true })
      messages.push(...page.items)
      while (!page.complete) {
        page = await sdk.history.list({ content: true, cursor: page.cursor, revision: page.revision })
        messages.push(...page.items)
      }
      return messages
    } catch (error) {
      if (error.code !== 'HISTORY_STALE') throw error
    }
  }
}

if (sdk.history.capabilities().available) {
  readAll()
    .then((messages) => sdk.debug.log(messages.length, '則訊息'))
    .catch((error) => sdk.debug.log('被拒絕：', error.code))
}
```

最後一頁的 `complete` 是 `true` 之後，才能使用結果。讀取途中對話改變時，下一頁會以 `HISTORY_STALE` 拒絕，這時要從頭讀取。

## 讓結果保持最新 {#follow}

改變可能來自這個頁面，也可能來自另一台裝置。`onChange` 通知時，把結果標示為過期，再讀取一次。同一時間只讀取一次；讀取途中又有改變時從頭讀取，最多三次：

```js
let old = true
let reading = false
const total = document.createElement('p')
sdk.stage.el().append(total)
sdk.stage.open('content')

async function count() {
  if (reading || !sdk.history.capabilities().available) return
  reading = true
  try {
    for (let tries = 0; old && tries < 3; tries += 1) {
      old = false
      try {
        let page = await sdk.history.list()
        let n = page.items.length
        while (!page.complete) {
          page = await sdk.history.list({ cursor: page.cursor, revision: page.revision })
          n += page.items.length
        }
        total.textContent = `到目前為止有 ${n} 則訊息`
      } catch (error) {
        old = true
        if (error.code !== 'HISTORY_STALE') throw error
      }
    }
  } finally {
    reading = false
  }
}

const stop = sdk.history.onChange(({ final }) => {
  old = true
  if (final) count().catch((error) => sdk.debug.log('被拒絕：', error.code))
})
sdk.on('dispose', stop)
```

## 哪一則回覆屬於哪一則訊息 {#reply-to}

AI 訊息的 `replyTo`，是引出這則回覆的玩家訊息的 `id`。平台無法判斷時是 `null`，例如較早的對話。這時不得改用它的前一則訊息。

重新生成回覆時，兩則訊息都會得到新的 `id`。玩家編輯回覆時，`id` 不變。

## 常見錯誤 {#mistakes}

- **把錯誤當成沒有訊息。** 發生錯誤時，什麼都無法確定。要保留上一次的結果，或不顯示。
- **把 `id` 和訊息事件的 `serverId` 比較。** 兩者是不同的識別碼，不能混用。
- **每收到一段文字就讀取全部。** 還在書寫的文字不在歷史裡。要等 `onChange`。

## 參考 {#reference}

### `sdk.history.capabilities` {#sdk.history.capabilities}

#### 名稱

`sdk.history.capabilities` — 查詢能不能讀取歷史

#### 語法

```ts
sdk.history.capabilities(): HistoryCapabilities
```

#### 說明

這是同步呼叫。頁面打開期間，數值可能改變。

#### 回傳值

物件。

- `version`：`1`。
- `available`：現在可以使用 `sdk.history.list` 時是 `true`。
- `reason`：不能使用的原因，只供除錯。它的值未保證。

#### 錯誤

沒有。

#### 版本

- 2026-10-25 起提供。

能執行卡片腳本的頁面都有。

#### 範例

```js
sdk.debug.log(sdk.history.capabilities().available)
```

#### 另見

[`sdk.history.list`](#sdk.history.list)

### `sdk.history.list` {#sdk.history.list}

#### 名稱

`sdk.history.list` — 讀取一頁訊息

#### 語法

```ts
sdk.history.list(options?: HistoryOptions): Promise<HistoryPage>
```

#### 說明

從最早的訊息開始，依照順序傳回。

#### 參數

- `options` (`HistoryOptions`, 可省略)：讀取什麼。
  - `cursor`：前一頁的 `cursor`。省略時從第一頁開始。
  - `revision`：第一頁的 `revision`。之後的每一頁都必須帶上，讓全部的頁屬於同一個狀態。
  - `limit`：一頁有幾則訊息，1 到 200。
  - `content`：`true` 會附上文字。省略時沒有 `content`、`toolCall`、`reason` 和 `reasonCode`。

#### 回傳值

Promise，完成時得到一頁。

- `conversationKey`：對話的識別碼。它不是 `sdk.archive` 的 `id`。
- `revision`：對話的狀態，是由數字組成的文字。
- `items`：訊息。
- `items.id`：訊息在歷史裡的識別碼。
- `items.order`：在對話裡的位置，是文字。
- `items.role`：`user` 或 `ai`。
- `items.kind`：開場白是 `opening`，其他是 `message`。
- `items.state`：`complete`、`partial`（中途停止的回覆）、`failed` 或 `streaming`。
- `items.complete`：文字完整時是 `true`。
- `items.contentVersion`：文字改變時會改變。
- `items.replyTo`：參見[哪一則回覆屬於哪一則訊息](#reply-to)。
- `items.content`：原本的文字，還沒有套用顯示規則。
- `items.toolCall`：[卡片工具](tools.md)的結果。
- `items.reason`：工具沒有結果的原因。
- `items.reasonCode`：回覆到達長度上限而停止時是 `output_limit`。
- `complete`：最後一頁是 `true`。
- `cursor`：下一頁使用的值，最後一頁是 `null`。

#### 錯誤

- `HISTORY_CURSOR_INVALID`：選項的格式不對，或 cursor 不符合。
- `HISTORY_LIMIT`：`limit` 超出範圍，或同時讀取太多次。
- `HISTORY_STALE`：第一頁之後對話改變了。不帶 `cursor` 和 `revision` 重新開始。
- `HISTORY_UNAVAILABLE`：不能讀取歷史，或呼叫途中換到另一段對話。
- `HOST_DENIED`：這個頁面不提供歷史。
- `NETWORK`：請求失敗。

#### 限制

- 一頁最多 200 則訊息。使用 `content: true` 時，文字最多 512 KiB，所以一頁可能少於 `limit`。
- 同時最多讀取 2 次。

#### 版本

- 2026-10-25 起提供。

`sdk.history.capabilities().available` 是 `true`。

#### 範例

```js
if (sdk.history.capabilities().available) {
  sdk.history.list({ limit: 20, content: true })
    .then(({ items }) => { if (items[0]) sdk.debug.log(items[0].content) })
    .catch((error) => sdk.debug.log('被拒絕：', error.code))
}
```

#### 另見

[讀取全部](#read-all)、[`sdk.history.onChange`](#sdk.history.onChange)

### `sdk.history.onChange` {#sdk.history.onChange}

#### 名稱

`sdk.history.onChange` — 得知對話的改變

#### 語法

```ts
sdk.history.onChange(callback: (event: HistoryChange) => void): () => void
```

#### 說明

每次儲存改變之後呼叫函式，包括不在頁面上的訊息。頁面看得到時，另一台裝置的改變會在 15 秒內得知；玩家回到頁面時也會檢查。

#### 參數

- `callback` (`(event: HistoryChange) => void`)：函式，得到一個事件。

#### 回傳值

函式。呼叫它之後不再通知。

#### 錯誤

- `HISTORY_CURSOR_INVALID`：`callback` 不是函式。
- `HISTORY_LIMIT`：登記的函式超過 64 個。

#### 限制

- 同時最多 64 個函式。

#### 版本

- 2026-10-25 起提供。

`sdk.history.capabilities().available` 是 `true`。不能使用時，函式會以 `kind: 'unavailable'` 呼叫一次。

#### 注意

- `kind` 是 `append`、`update`、`remove`、`truncate`、`replace`、`reset` 或 `unavailable`。`reset` 表示必須重新讀取全部，開始時也會有一次。
- 一次改變可能分成幾個部分，最後一個的 `final` 是 `true`。
- `changes` 最多 200 項，每項有 `op`（`add`、`update`、`remove`）、`id` 和 `replyTo`。

#### 範例

```js
const stop = sdk.history.onChange(({ kind, changes }) => sdk.debug.log(kind, changes.length))
sdk.on('dispose', stop)
```

#### 另見

[讓結果保持最新](#follow)、[`sdk.history.list`](#sdk.history.list)

## 型別 {#types}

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
interface HistoryCapabilities {
  version: 1
  available: boolean
  reason: string
}
```

```ts
interface HistoryChange {
  conversationKey: string | null
  previousRevision: string | null
  revision: string | null
  kind: 'append' | 'update' | 'remove' | 'truncate' | 'replace' | 'reset' | 'unavailable'
  changes: HistoryChangeItem[]
  part: number
  final: boolean
}
```

```ts
interface HistoryChangeItem {
  op: 'add' | 'update' | 'remove'
  id: string
  replyTo: string | null
  replacementId?: string
}
```

```ts
interface HistoryItem extends CardToolOutput {
  id: string
  order: string
  role: 'user' | 'ai'
  kind: 'opening' | 'message'
  state: 'streaming' | 'complete' | 'partial' | 'failed'
  complete: boolean
  contentVersion: string
  replyTo: string | null
  content?: string
  reasonCode?: 'output_limit'
}
```

```ts
interface HistoryOptions {
  cursor?: string
  revision?: string
  limit?: number
  content?: boolean
}
```

```ts
interface HistoryPage {
  conversationKey: string
  revision: string
  items: HistoryItem[]
  complete: boolean
  cursor: string | null
}
```
