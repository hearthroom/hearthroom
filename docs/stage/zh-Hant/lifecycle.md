# 啟動、事件與功能檢查

頁面啟動的順序、腳本怎麼接收事件，以及怎麼知道頁面提供哪些功能。

腳本在頁面打開時執行一次。之後發生的每一件事，都由事件告訴腳本。

## 頁面打開時的順序 {#order}

1. 執行卡片的腳本。
2. 頁面上的每一則訊息：`message:new`、`message:mount`、`message:done`。
3. `ready`。

頁面只載入最新的 30 則訊息。玩家向上捲動時才會載入較早的訊息，並發出同樣的事件。需要整個故事的卡片，要讀取[對話歷史](history.md)。從訊息推算狀態的卡片，必須[儲存結果](saves.md)，因為下次進場時會從不同的訊息開始。

玩家換到另一段對話時，頁面不會重新載入，腳本也不會再執行：

1. `stage:close`，作者舞台原本打開時才有。
2. `conversation:switch`。
3. 新對話的每一則訊息：`message:new`、`message:mount`、`message:done`。

`ready` 只發出一次。腳本裡的變數保留原本的值，所以卡片必須自己換掉屬於舊對話的內容：

```js
let clues = []
const begin = () => {
  clues = []
  sdk.stage.el().textContent = '還沒有線索。'
}
sdk.on('conversation:switch', begin)
sdk.on('message:done', ({ role, content }) => {
  if (role === 'ai' && content.includes('[線索]')) clues.push(content)
  sdk.stage.el().textContent = `${clues.length} 條線索`
})
begin()
sdk.stage.open('content')
```

## 事件 {#events}

| 名稱 | 說明 |
|---|---|
| [`back`](layout.md#back) | 玩家按了頁面的返回鍵 |
| [`conversation:switch`](#conversation:switch) | 玩家換到另一段對話 |
| [`dispose`](#dispose) | 頁面正在關閉 |
| [`generation:outcome`](generation.md#generation:outcome) | 失敗通知出現、改變或消失 |
| [`generation:phase`](generation.md#generation:phase) | AI 進入另一個階段 |
| [`input:change`](input.md#input:change) | 輸入框的文字改變了 |
| [`message:done`](messages.md#message:done) | 一則訊息完成了 |
| [`message:mount`](messages.md#message:mount) | 訊息的泡泡畫好了 |
| [`message:new`](messages.md#message:new) | 清單加入了一則訊息 |
| [`message:stream`](messages.md#message:stream) | AI 又寫了一些內容 |
| [`message:unmount`](messages.md#message:unmount) | 訊息的泡泡被拿掉了 |
| [`model:change`](generation.md#model:change) | 模型、費用或能力改變了 |
| [`ready`](#ready) | 頁面上的訊息已經畫好 |
| [`share:change`](share.md#share:change) | sdk.share 的內容改變了 |
| [`stage:close`](layout.md#stage:close) | 平台關閉了作者舞台 |
| [`state:change`](state.md#state:change) | 卡片數值改變了 |
| [`theme:change`](styles.md#theme:change) | 頁面在深色與淺色之間切換了 |

- 處理函式得到一個參數 `data`，或沒有參數。
- 一個處理函式發生錯誤時，其他的照常執行。
- 處理函式不能移除，到頁面關閉為止都有效。沒有 `sdk.off` 和 `sdk.once`。
- 使用表格裡沒有的名稱不會出錯，但它的處理函式永遠不會執行。
- 平台顯示在訊息之間的通知不會發出事件。

事件發生之後仍然可以加上處理函式。這時，頁面上的每一則訊息會再以 `message:mount` 和 `message:done` 呼叫它，`state:change` 則以現在的數值呼叫一次。其他事件不會重複。

## 使用之前先檢查 {#detect}

不是每個頁面都提供全部的功能。編輯器的預覽比真正的對話少，打開很久的頁面也可能沒有較新的功能。檢查方法有以下幾種：

| 功能 | 檢查方法 |
|---|---|
| 多個 AI、事件流、模型選單 | [`sdk.capabilities()`](#sdk.capabilities) |
| 卡片工具 | `sdk.message.capabilities().tools` |
| 對話歷史 | `sdk.history.capabilities().available` |
| 其他 | 直接呼叫，並處理錯誤 `HOST_DENIED` 和 `NOT_SUPPORTED` |

```js
const can = sdk.capabilities?.() ?? {}
sdk.stage.el().textContent = can.contexts ? '每位客人各自思考。' : '由一位旁白替所有人說話。'
sdk.stage.open('content')
```

## 常見錯誤 {#mistakes}

- **換對話之後等 `ready`。** 它不會再發出。要使用 `conversation:switch`。
- **在處理函式裡再加上處理函式。** 每次呼叫都會多一個，而且全部都會執行。要在開始時加上一次。
- **在 `dispose` 裡存檔。** 頁面已經在關閉，請求可能送不出去。要在數值改變時存檔。

## 參考 {#reference}

### `sdk.on` {#sdk.on}

#### 名稱

`sdk.on` — 接收事件

#### 語法

```ts
sdk.on(event: string, handler: (payload?: unknown) => void): void
```

#### 說明

每次發出這個事件時，呼叫處理函式。同一個事件有幾個處理函式時，依照加上的順序執行。

#### 參數

- `event` (`string`)：事件的名稱。參見[表格](#events)。
- `handler` (`(payload?: unknown) => void`)：處理函式。它得到事件的 `data`，或沒有參數。

#### 錯誤

沒有。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 對於 `message:mount`、`message:done` 和 `state:change`，已經發生過的部分可能會在 `sdk.on` 傳回之前就呼叫處理函式。

#### 範例

```js
sdk.on('message:done', ({ role, content }) => {
  if (role === 'ai') sdk.debug.log('回覆的長度：', content.length)
})
```

#### 另見

[`ready`](#ready)、[`message:done`](messages.md#message:done)、[事件](#events)

### `ready` {#ready}

#### 名稱

`ready` — 頁面上的訊息已經畫好

#### 語法

```ts
sdk.on('ready', () => void)
```

#### 說明

打開頁面時已有的訊息，全部的事件都發出之後，發出一次。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 之後才加上的處理函式不會執行。顯示規則裡的腳本一定在這個事件之前執行。

#### 範例

```js
sdk.on('ready', () => {
  sdk.stage.el().textContent = '歡迎。'
  sdk.stage.open('content')
})
```

#### 另見

[`sdk.on`](#sdk.on)、[`conversation:switch`](#conversation:switch)、[頁面打開時的順序](#order)

### `conversation:switch` {#conversation:switch}

#### 名稱

`conversation:switch` — 玩家換到另一段對話

#### 語法

```ts
sdk.on('conversation:switch', (data: { conversationId: string } | undefined) => void)
```

#### 說明

打開、複製或開始一段對話之後，新對話的訊息畫出來之前發出。這時作者舞台已經關閉。

#### 參數

- `data`：新的對話。新對話還沒有 `id` 時沒有這個參數。
  - `conversationId`：對話的 `id`，和 `sdk.archive.list()` 傳回的相同。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- `sdk.save` 的數值屬於玩家和這張卡，不屬於某一段對話，這時不會改變。

#### 範例

```js
sdk.on('conversation:switch', (data) => {
  sdk.debug.log(data ? '現在是 ' + data.conversationId : '一段新的對話')
})
```

#### 另見

[`sdk.archive.open`](archives.md#sdk.archive.open)、[`sdk.archive.start`](archives.md#sdk.archive.start)、[每段對話各有自己的進度](saves.md#per-conversation)

### `dispose` {#dispose}

#### 名稱

`dispose` — 頁面正在關閉

#### 語法

```ts
sdk.on('dispose', () => void)
```

#### 說明

頁面關閉或卡片重新載入時發出。還沒有結束的請求會放棄。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 瀏覽器或手機自行結束頁面時，未保證會發出。

#### 範例

```js
const clock = setInterval(() => {}, 1000)
sdk.on('dispose', () => clearInterval(clock))
```

#### 另見

[經常存檔又不超過次數上限](saves.md#save-often)

### `sdk.capabilities` {#sdk.capabilities}

#### 名稱

`sdk.capabilities` — 查詢這個頁面提供哪些功能

#### 語法

```ts
sdk.capabilities(): { contexts: boolean; channels: boolean; modelPicker: boolean; runningBubble: boolean; rooms: boolean; roomAi: boolean; roomAsk: boolean }
```

#### 說明

這是同步呼叫。頁面打開期間，數值可能改變，要在需要時讀取。

多人卡還要分別檢查 `rooms`、`roomAi` 和 `roomAsk`。參見[多人房間](rooms.md)。

#### 回傳值

物件，每項功能是 `true` 或 `false`。

- `contexts`：卡片可以自己呼叫 AI：[`sdk.context`](contexts.md)、`sdk.batch`、`sdk.main` 和 `sdk.state.set`。
- `channels`：[事件流](channel.md) `sdk.channel`，以及 `sdk.context.drop`。
- `modelPicker`：`sdk.context.pickModel`。
- `runningBubble`：`sdk.context.showRunning`。

#### 錯誤

沒有。

#### 版本

- 2026-11-17 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 不在這裡的功能，有[其他的檢查方法](#detect)。

#### 範例

```js
const { contexts, modelPicker } = sdk.capabilities()
sdk.debug.log('多個 AI：', contexts, '模型選單：', modelPicker)
```

#### 另見

[使用之前先檢查](#detect)、[`sdk.message.capabilities`](tools.md#sdk.message.capabilities)、[`sdk.history.capabilities`](history.md#sdk.history.capabilities)

### `sdk.version` {#sdk.version}

#### 名稱

`sdk.version` — sdk 的版本

#### 語法

```ts
sdk.version: string
```

#### 說明

字串，值是 `1`。增加新功能時這個值不會改變，所以不能用它判斷頁面提供什麼。

#### 錯誤

沒有。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 範例

```js
sdk.debug.log(sdk.version)
```

#### 另見

[`sdk.capabilities`](#sdk.capabilities)、[使用之前先檢查](#detect)

### `sdk.debug.log` {#sdk.debug.log}

#### 名稱

`sdk.debug.log` — 寫到除錯面板

#### 語法

```ts
sdk.debug.log(...args: unknown[]): void
```

#### 說明

在[除錯面板](scripts.md#debug)加上一行。沒有打開面板的頁面不會有任何反應，所以發布的卡片可以保留這些呼叫。

#### 參數

- `args` (`unknown[]`)：任意個數的值。物件會寫成 JSON。

#### 錯誤

沒有。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 範例

```js
sdk.debug.log('金幣：', { gold: 3, silver: 12 })
```

#### 另見

[找出錯誤](scripts.md#debug)
