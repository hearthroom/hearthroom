# 對話存檔

列出、打開、複製和開始這張卡片的對話，例如用於卡片自己的讀檔畫面。

玩家和一張卡片可以有幾段對話，頁面上稱為存檔。`sdk.archive` 讓卡片在自己的畫面顯示它們。卡片自己保留的數值是另一件事，使用 [`sdk.save`](saves.md)。

## 讀檔畫面 {#load-screen}

```js
const screen = sdk.stage.el()
const failed = (error) => {
  screen.textContent = error.code === 'LIMIT_REACHED' ? '存檔已滿，請先刪除一段故事。' : '沒有成功。'
}
const draw = async () => {
  const { items, count, limit } = await sdk.archive.list()
  screen.replaceChildren(`故事：${count}／${limit}`)
  for (const item of items) {
    const button = document.createElement('button')
    button.textContent = (item.title || item.lastMessage || '未命名') + (item.isCurrent ? '（目前）' : '')
    button.disabled = item.isCurrent
    button.onclick = () => sdk.archive.open(item.id).catch(failed)
    screen.append(button)
  }
  const fresh = document.createElement('button')
  fresh.textContent = '新的故事'
  fresh.onclick = () => sdk.archive.start(0).catch(failed)
  screen.append(fresh)
}
draw().catch(failed)
sdk.stage.open('content')
```

換對話之後頁面不會重新載入。參見[這時發生的事](lifecycle.md#order)。

## 由誰確認 {#confirm}

在玩家點擊時呼叫，會直接執行。需要確認時，卡片必須用自己的文字詢問玩家，尤其是在 `sdk.archive.remove` 之前。其他時候呼叫，頁面會先詢問玩家。

## 常見錯誤 {#mistakes}

- **在 `await` 之後才呼叫。** 要先讀取列表，再於點擊時直接呼叫會改變內容的方法。
- **沒有詢問就刪除。** 刪除的對話無法恢復。
- **把 `sdk.archive.save` 當成 `sdk.save.set`。** 前者複製對話，後者保留數值。

## 參考 {#reference}

### `sdk.archive.list` {#sdk.archive.list}

#### 名稱

`sdk.archive.list` — 列出這張卡片的對話

#### 語法

```ts
sdk.archive.list(): Promise<{ items: ArchiveItem[]; count: number; limit: number }>
```

#### 說明

包括目前打開的對話。不需要玩家點擊。

#### 回傳值

Promise，完成時得到物件。

- `items`：全部的對話。
- `items.id`：對話的識別碼，用於其他呼叫。
- `items.title`：玩家取的標題，可能是空的。
- `items.isCurrent`：目前打開的對話是 `true`。
- `items.messageCount`：訊息的數量。
- `items.lastMessage`：最後一則訊息的開頭。
- `items.createTime`：開始的時間，是文字。
- `items.lastUpdateTime`：最後一則訊息的時間，是文字。
- `count`：對話的數量。
- `limit`：最多幾段。每張卡 20 段，目前的對話也計算在內。

#### 錯誤

- `BUSY`：呼叫途中玩家換了對話。
- `HOST_DENIED`：這個頁面沒有對話存檔。
- `INVALID_ARGS`：平台拒絕了請求。
- `NETWORK`：請求失敗。

#### 版本

- 2026-10-08 起提供。

能執行卡片腳本的頁面都有。

#### 範例

```js
sdk.archive.list()
  .then(({ count, limit }) => sdk.debug.log(count, '／', limit))
  .catch((error) => sdk.debug.log('被拒絕：', error.code))
```

#### 另見

[`sdk.archive.open`](#sdk.archive.open)、[讀檔畫面](#load-screen)

### `sdk.archive.open` {#sdk.archive.open}

#### 名稱

`sdk.archive.open` — 打開另一段對話

#### 語法

```ts
sdk.archive.open(id: string): Promise<void>
```

#### 說明

目前的對話仍然留在列表裡。`id` 就是目前的對話時，不會有任何改變。

#### 參數

- `id` (`string`)：來自 `sdk.archive.list()` 的 `id`。

#### 回傳值

Promise，在頁面換到那段對話時完成。這時訊息可能還在載入。

#### 錯誤

- `BUSY`：正在回覆，或另一個存檔動作還沒有結束。
- `HOST_DENIED`：這個頁面沒有對話存檔。
- `INVALID_ARGS`：`id` 是空的、不是字串，或沒有這段對話。
- `NETWORK`：請求失敗。
- `RATE_LIMITED`：短時間內改變太多次。
- `UNAUTHORIZED`：不是在點擊時呼叫，而且玩家沒有同意。

#### 限制

- 60 秒內最多 10 次，`sdk.archive` 全部會改變內容的方法合併計算。平台拒絕的變更也計入。

#### 版本

- 2026-10-08 起提供。

能執行卡片腳本的頁面都有。

#### 範例

```js
sdk.archive.list().then(({ items }) => {
  const other = items.find((item) => !item.isCurrent)
  if (!other) return
  const button = document.createElement('button')
  button.textContent = '到另一段故事'
  button.onclick = () => sdk.archive.open(other.id).catch((error) => sdk.debug.log('被拒絕：', error.code))
  sdk.stage.el().append(button)
  sdk.stage.open('content')
}).catch((error) => sdk.debug.log('被拒絕：', error.code))
```

#### 另見

[`conversation:switch`](lifecycle.md#conversation:switch)、[`sdk.archive.list`](#sdk.archive.list)

### `sdk.archive.save` {#sdk.archive.save}

#### 名稱

`sdk.archive.save` — 保留對話現在的樣子

#### 語法

```ts
sdk.archive.save(title?: string): Promise<{ id: string; current: string }>
```

#### 說明

到目前為止的對話會以這個標題留在列表裡，玩家在它的副本裡繼續。

#### 參數

- `title` (`string`, 可省略)：保留下來的對話的標題，最多 100 個字元。省略時不改變標題。

#### 回傳值

Promise，完成時得到物件。

- `id`：保留下來的對話。
- `current`：玩家繼續使用的副本。

#### 錯誤

- `BUSY`：正在回覆，或另一個存檔動作還沒有結束。
- `HOST_DENIED`：這個頁面沒有對話存檔，或對話還沒有開始。
- `INVALID_ARGS`：`title` 不是字串、超過 100 個字元，或平台拒絕了請求。
- `LIMIT_REACHED`：存檔已滿。`error.data` 有 `count` 和 `limit`。
- `NETWORK`：請求失敗。
- `RATE_LIMITED`：短時間內改變太多次。
- `UNAUTHORIZED`：不是在點擊時呼叫，而且玩家沒有同意。

#### 限制

- 60 秒內最多 10 次，`sdk.archive` 全部會改變內容的方法合併計算。平台拒絕的變更也計入。

#### 版本

- 2026-10-08 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 玩家已經換到副本，所以會發出 `conversation:switch`。
- 只有標題沒有寫入時，呼叫仍然成功。

#### 範例

```js
const button = document.createElement('button')
button.textContent = '決鬥前先存檔'
button.onclick = () => sdk.archive.save('決鬥之前').catch((error) => sdk.debug.log('被拒絕：', error.code))
sdk.stage.el().append(button)
sdk.stage.open('content')
```

#### 另見

[`sdk.archive.fork`](#sdk.archive.fork)、[`sdk.archive.rename`](#sdk.archive.rename)

### `sdk.archive.fork` {#sdk.archive.fork}

#### 名稱

`sdk.archive.fork` — 從較早的訊息開始一份副本

#### 語法

```ts
sdk.archive.fork(messageId: string): Promise<{ id: string }>
```

#### 說明

玩家在副本裡繼續。到目前為止的對話保持不變。

#### 參數

- `messageId` (`string`)：副本最後一則訊息的 `serverId`。

#### 回傳值

Promise，完成時得到物件。

- `id`：副本。

#### 錯誤

- `BUSY`：正在回覆，或另一個存檔動作還沒有結束。
- `HOST_DENIED`：這個頁面沒有對話存檔，或對話還沒有開始。
- `INVALID_ARGS`：`messageId` 是空的、不是字串，或這則訊息不在頁面上、還沒有儲存。
- `LIMIT_REACHED`：存檔已滿。`error.data` 有 `count` 和 `limit`。
- `NETWORK`：請求失敗。
- `RATE_LIMITED`：短時間內改變太多次。
- `UNAUTHORIZED`：不是在點擊時呼叫，而且玩家沒有同意。

#### 限制

- 60 秒內最多 10 次，`sdk.archive` 全部會改變內容的方法合併計算。平台拒絕的變更也計入。

#### 版本

- 2026-10-08 起提供。

能執行卡片腳本的頁面都有。

#### 範例

```js
sdk.on('message:mount', ({ role, serverId }) => {
  const body = document.querySelector('[data-chat="message-body"]')
  if (role !== 'ai' || !serverId || !body) return
  const button = document.createElement('button')
  button.textContent = '從這裡繼續'
  button.onclick = () => sdk.archive.fork(serverId).catch((error) => sdk.debug.log('被拒絕：', error.code))
  body.append(button)
})
```

#### 另見

[`sdk.archive.save`](#sdk.archive.save)、[`message:mount`](messages.md#message:mount)

### `sdk.archive.start` {#sdk.archive.start}

#### 名稱

`sdk.archive.start` — 開始一段新的對話

#### 語法

```ts
sdk.archive.start(opening?: number): Promise<{ id: string }>
```

#### 說明

目前的對話仍然留在列表裡。不會送出訊息，也不扣積分。

#### 參數

- `opening` (`number`, 可省略)：開場白的編號：`0` 是主要的開場白，`1` 以上是其他開場白。省略時使用主要的開場白；還沒有任何對話時，使用玩家選擇的開場白。

#### 回傳值

Promise，完成時得到物件。

- `id`：新的對話。

#### 錯誤

- `BUSY`：正在回覆，或另一個存檔動作還沒有結束。
- `HOST_DENIED`：這個頁面沒有對話存檔。
- `INVALID_ARGS`：`opening` 不是 0 以上的整數，或平台拒絕了請求。
- `LIMIT_REACHED`：存檔已滿。`error.data` 有 `count` 和 `limit`。
- `NETWORK`：請求失敗。
- `NOT_SUPPORTED`：玩家正在閱讀不能送出訊息的舊對話。
- `RATE_LIMITED`：短時間內改變太多次。
- `UNAUTHORIZED`：不是在點擊時呼叫，而且玩家沒有同意。

#### 限制

- 60 秒內最多 10 次，`sdk.archive` 全部會改變內容的方法合併計算。平台拒絕的變更也計入。

#### 版本

- 2026-10-08 起提供。

能執行卡片腳本的頁面都有。

#### 範例

```js
const button = document.createElement('button')
button.textContent = '新的故事'
button.onclick = () => sdk.archive.start(0).catch((error) => sdk.debug.log('被拒絕：', error.code))
sdk.stage.el().append(button)
sdk.stage.open('content')
```

#### 另見

[`conversation:switch`](lifecycle.md#conversation:switch)、[開場網頁與開場選項](opening.md)

### `sdk.archive.rename` {#sdk.archive.rename}

#### 名稱

`sdk.archive.rename` — 改變對話的標題

#### 語法

```ts
sdk.archive.rename(id: string, title: string): Promise<void>
```

#### 說明

對話留在原來的位置，頁面不會改變。

#### 參數

- `id` (`string`)：來自 `sdk.archive.list()` 的 `id`。
- `title` (`string`)：新的標題，最多 100 個字元。

#### 回傳值

Promise，在標題儲存之後完成。

#### 錯誤

- `BUSY`：正在回覆。
- `HOST_DENIED`：這個頁面沒有對話存檔。
- `INVALID_ARGS`：參數不是字串、`id` 是空的、`title` 超過 100 個字元，或沒有這段對話。
- `NETWORK`：請求失敗。
- `RATE_LIMITED`：短時間內改變太多次。
- `UNAUTHORIZED`：不是在點擊時呼叫，而且玩家沒有同意。

#### 限制

- 60 秒內最多 10 次，`sdk.archive` 全部會改變內容的方法合併計算。平台拒絕的變更也計入。

#### 版本

- 2026-10-08 起提供。

能執行卡片腳本的頁面都有。

#### 範例

```js
sdk.archive.list().then(({ items }) => {
  const button = document.createElement('button')
  button.textContent = '為這段故事命名'
  button.onclick = () => sdk.archive.rename(items[0].id, '漫長的冬天').catch((error) => sdk.debug.log('被拒絕：', error.code))
  sdk.stage.el().append(button)
  sdk.stage.open('content')
}).catch((error) => sdk.debug.log('被拒絕：', error.code))
```

#### 另見

[`sdk.archive.list`](#sdk.archive.list)

### `sdk.archive.remove` {#sdk.archive.remove}

#### 名稱

`sdk.archive.remove` — 刪除一段對話

#### 語法

```ts
sdk.archive.remove(id: string): Promise<void>
```

#### 說明

刪除對話和全部的訊息，無法恢復。刪除目前的對話時，頁面會換到另一段。

#### 參數

- `id` (`string`)：來自 `sdk.archive.list()` 的 `id`。

#### 回傳值

Promise，在刪除之後完成。

#### 錯誤

- `BUSY`：正在回覆、另一個存檔動作還沒有結束，或平台還在處理這段對話。
- `HOST_DENIED`：這個頁面沒有對話存檔。
- `INVALID_ARGS`：`id` 是空的、不是字串，或沒有這段對話。
- `NETWORK`：請求失敗。
- `RATE_LIMITED`：短時間內改變太多次。
- `UNAUTHORIZED`：不是在點擊時呼叫，而且玩家沒有同意。

#### 限制

- 60 秒內最多 10 次，`sdk.archive` 全部會改變內容的方法合併計算。平台拒絕的變更也計入。

#### 版本

- 2026-10-08 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- `sdk.save` 的數值不會刪除。

#### 範例

```js
sdk.archive.list().then(({ items }) => {
  const old = items.find((item) => !item.isCurrent)
  if (!old) return
  const button = document.createElement('button')
  button.textContent = '刪除另一段故事'
  button.onclick = () => {
    button.textContent = '確定要刪除嗎？'
    button.onclick = () => sdk.archive.remove(old.id).catch((error) => sdk.debug.log('被拒絕：', error.code))
  }
  sdk.stage.el().append(button)
  sdk.stage.open('content')
}).catch((error) => sdk.debug.log('被拒絕：', error.code))
```

#### 另見

[`sdk.archive.list`](#sdk.archive.list)、[由誰確認](#confirm)

## 型別 {#types}

```ts
interface ArchiveItem {
  id: string
  title: string
  isCurrent: boolean
  messageCount: number
  lastMessage: string
  createTime: string
  lastUpdateTime: string
}
```
