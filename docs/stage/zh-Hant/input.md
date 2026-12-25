# 輸入框

讀取、填寫玩家打字的輸入框，或隱藏它，改用自己的。

輸入區在頁面底部，包括玩家打字的輸入框、送出與停止按鈕，以及模型名稱。卡片可以在輸入框寫字、得知玩家打了什麼，或隱藏整個輸入區。

## 替玩家填好文字 {#fill}

```js
const lines = ['我打開門。', '我先聽聽動靜。']

for (const line of lines) {
  const button = document.createElement('button')
  button.textContent = line
  button.onclick = () => {
    sdk.input.set(line)
    sdk.input.focus()
  }
  sdk.stage.el().append(button)
}
sdk.stage.open('content')
```

這時不會送出任何內容。玩家可以修改，再自己送出。要直接送出時，使用 [`sdk.message.send`](messages.md#send)。

## 使用自己的輸入框 {#own}

```js
const box = document.createElement('input')
const go = document.createElement('button')
go.textContent = '說出口'
sdk.stage.el().append(box, go)
sdk.stage.open('content')
sdk.composer.hide()

go.onclick = () => {
  const text = box.value.trim()
  if (!text) return
  sdk.message.send(text)
    .then(() => { box.value = '' })
    .catch((error) => sdk.debug.log('被拒絕：', error.code))
}
```

訊息被拒絕時，文字會留在輸入框裡。輸入區隱藏期間，玩家沒有停止按鈕。`sdk` 沒有停止回覆的功能。所以卡片關閉自己的畫面時，必須重新顯示輸入區。

玩家也看不到模型。卡片可以用 [`sdk.model.get`](generation.md#sdk.model.get) 顯示模型名稱，並點擊頁面的模型按鈕來打開模型清單。輸入區隱藏時也能使用：

```js
const model = document.createElement('button')
model.textContent = sdk.model.get().name || '模型'
model.onclick = () => document.querySelector('[data-chat="model-chip"]')?.click()
sdk.stage.el().append(model)
sdk.stage.open('content')
```

## 常見錯誤 {#mistakes}

- **在腳本一開始就寫入。** 輸入框還沒準備好，呼叫會丟出錯誤。要在 `ready` 裡或點擊之後寫入。
- **每次打開頁面都寫入輸入框。** `set` 和 `clear` 會移除玩家上次沒送出的文字。輸入框會保留內容，所以 `add` 會在每次進場時再加一次。只在點擊之後寫入。
- **玩家打字時寫入文字。** 玩家的文字會被取代，組字到一半時也一樣。只在點擊之後寫入。
- **等待訊息送出前的事件。** 沒有這種事件。要改變 AI 讀到的內容而不改變訊息，使用 [`sdk.main.onCompose`](contexts.md#main)。
- **隱藏輸入區後不再顯示。** 玩家不能打字，也不能停止回覆。關閉自己的畫面時，要呼叫 `sdk.composer.show()`。
- **在頁面裡尋找輸入框。** 它在頁面裡的位置會改變。要使用 `sdk.input`。

## 參考 {#reference}

### `sdk.input.get` {#sdk.input.get}

#### 名稱

`sdk.input.get` — 讀取輸入框的文字

#### 語法

```ts
sdk.input.get(): string
```

#### 說明

傳回輸入框目前的內容。這是同步呼叫。

#### 回傳值

字串。輸入框沒有內容時是空字串。

#### 錯誤

沒有。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 輸入區隱藏時也能使用。

#### 範例

```js
sdk.debug.log('目前打了：', sdk.input.get())
```

#### 另見

[`sdk.input.set`](#sdk.input.set)、[`input:change`](#input:change)

### `sdk.input.set` {#sdk.input.set}

#### 名稱

`sdk.input.set` — 取代輸入框的文字

#### 語法

```ts
sdk.input.set(text: string): void
```

#### 說明

取代全部文字。這是同步呼叫，不會送出任何內容。文字和原本不同時，會接著發出 `input:change`。

#### 參數

- `text` (`string`)：新的文字。

#### 錯誤

- `INVALID_ARGS`：`text` 不是字串。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 必須在 `ready` 之後呼叫，例如在 `ready` 事件或點擊裡。在腳本一開始呼叫會丟出沒有 `code` 的錯誤。
- 玩家上次沒送出的文字可能在 `ready` 之後才放進輸入框，這時會取代卡片在 `ready` 裡寫的文字。`ready` 時它是否已經在輸入框裡，未保證。
- 玩家打字時呼叫不會被拒絕。卡片不得在這時改變輸入框。
- 之後游標的位置未保證。用 `sdk.input.setCursor` 設定。

#### 範例

```js
sdk.on('ready', () => {
  sdk.input.set('我打開門。')
})
```

#### 另見

[`sdk.input.add`](#sdk.input.add)、[`sdk.input.insert`](#sdk.input.insert)、[`sdk.input.clear`](#sdk.input.clear)、[替玩家填好文字](#fill)

### `sdk.input.add` {#sdk.input.add}

#### 名稱

`sdk.input.add` — 在輸入框最後加上文字

#### 語法

```ts
sdk.input.add(text: string): void
```

#### 說明

把 `text` 接在原本的內容後面，中間不加空格。其他行為和 `sdk.input.set` 相同。

#### 參數

- `text` (`string`)：要加上的文字。

#### 錯誤

- `INVALID_ARGS`：`text` 不是字串。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- `sdk.input.set` 的注意事項也適用。
- 輸入框會把文字留作玩家的草稿。每次打開頁面都呼叫的卡片，會在每次進場時再加一次。

#### 範例

```js
sdk.on('ready', () => {
  if (sdk.input.get().includes('然後我等著。')) return
  sdk.input.add('然後我等著。')
})
```

#### 另見

[`sdk.input.set`](#sdk.input.set)、[`sdk.input.insert`](#sdk.input.insert)

### `sdk.input.insert` {#sdk.input.insert}

#### 名稱

`sdk.input.insert` — 在游標的位置加上文字

#### 語法

```ts
sdk.input.insert(text: string): void
```

#### 說明

把 `text` 加在 `sdk.input.getCursor` 傳回的位置。選取的文字會保留，接在新文字後面。其他行為和 `sdk.input.set` 相同。

#### 參數

- `text` (`string`)：要插入的文字。

#### 錯誤

- `INVALID_ARGS`：`text` 不是字串。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- `sdk.input.set` 的注意事項也適用。

#### 範例

```js
sdk.on('ready', () => {
  sdk.input.insert('（小聲）')
})
```

#### 另見

[`sdk.input.getCursor`](#sdk.input.getCursor)、[`sdk.input.setCursor`](#sdk.input.setCursor)、[`sdk.input.add`](#sdk.input.add)

### `sdk.input.clear` {#sdk.input.clear}

#### 名稱

`sdk.input.clear` — 清空輸入框

#### 語法

```ts
sdk.input.clear(): void
```

#### 說明

移除全部文字，和 `sdk.input.set('')` 相同。

#### 錯誤

沒有。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 玩家打的文字無法復原。
- `sdk.input.set` 的注意事項也適用。

#### 範例

```js
sdk.on('ready', () => {
  sdk.input.clear()
})
```

#### 另見

[`sdk.input.set`](#sdk.input.set)

### `sdk.input.focus` {#sdk.input.focus}

#### 名稱

`sdk.input.focus` — 把游標放進輸入框

#### 語法

```ts
sdk.input.focus(): void
```

#### 說明

讓輸入框取得焦點，玩家可以直接打字。這是同步呼叫。

#### 錯誤

沒有。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 不是由觸控引起的呼叫，手機是否打開鍵盤未保證。
- 輸入區隱藏時不會有任何作用。

#### 範例

```js
sdk.input.focus()
```

#### 另見

[`sdk.input.blur`](#sdk.input.blur)、[`sdk.input.setCursor`](#sdk.input.setCursor)

### `sdk.input.blur` {#sdk.input.blur}

#### 名稱

`sdk.input.blur` — 讓游標離開輸入框

#### 語法

```ts
sdk.input.blur(): void
```

#### 說明

移除輸入框的焦點，手機會收起鍵盤。文字會保留。這是同步呼叫。

#### 錯誤

沒有。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 範例

```js
sdk.input.blur()
```

#### 另見

[`sdk.input.focus`](#sdk.input.focus)

### `sdk.input.getCursor` {#sdk.input.getCursor}

#### 名稱

`sdk.input.getCursor` — 讀取游標的位置

#### 語法

```ts
sdk.input.getCursor(): number
```

#### 說明

傳回游標的位置；有選取文字時，傳回選取範圍的開頭。這是同步呼叫。

#### 回傳值

從 0 開始的數字，0 是第一個字之前。計算方式和 `String.length` 相同。

#### 錯誤

沒有。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 範例

```js
const before = sdk.input.get().slice(0, sdk.input.getCursor())
sdk.debug.log('游標之前：', before)
```

#### 另見

[`sdk.input.setCursor`](#sdk.input.setCursor)、[`sdk.input.insert`](#sdk.input.insert)

### `sdk.input.setCursor` {#sdk.input.setCursor}

#### 名稱

`sdk.input.setCursor` — 移動游標

#### 語法

```ts
sdk.input.setCursor(position: number): void
```

#### 說明

移動輸入框裡的游標，並取消選取。輸入框不會因此取得焦點。這是同步呼叫。

#### 參數

- `position` (`number`)：新的位置。小數會捨去；小於 0 時是 0，超過結尾時是結尾。

#### 錯誤

- `INVALID_ARGS`：`position` 不是有限的數字。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 範例

```js
sdk.input.setCursor(sdk.input.get().length)
```

#### 另見

[`sdk.input.getCursor`](#sdk.input.getCursor)、[`sdk.input.focus`](#sdk.input.focus)

### `sdk.composer.hide` {#sdk.composer.hide}

#### 名稱

`sdk.composer.hide` — 隱藏輸入區

#### 語法

```ts
sdk.composer.hide(): void
```

#### 說明

隱藏輸入框、送出與停止按鈕，以及輸入區的其他內容，並移除輸入框的焦點。空出來的地方給訊息使用。這是同步呼叫。輸入區會一直隱藏，直到呼叫 `sdk.composer.show` 或頁面重新載入。

#### 錯誤

沒有。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 輸入框裡的文字會保留。
- `sdk.input` 和 `sdk.message.send` 仍可使用。

#### 範例

```js
sdk.composer.hide()
```

#### 另見

[`sdk.composer.show`](#sdk.composer.show)、[`sdk.composer.visible`](#sdk.composer.visible)、[使用自己的輸入框](#own)

### `sdk.composer.show` {#sdk.composer.show}

#### 名稱

`sdk.composer.show` — 重新顯示輸入區

#### 語法

```ts
sdk.composer.show(): void
```

#### 說明

在 `sdk.composer.hide` 之後顯示輸入區。這是同步呼叫。輸入區已經顯示時不會有任何改變；玩家閱讀舊的對話時也不會。

#### 錯誤

沒有。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 範例

```js
sdk.composer.show()
```

#### 另見

[`sdk.composer.hide`](#sdk.composer.hide)、[`sdk.composer.visible`](#sdk.composer.visible)

### `sdk.composer.visible` {#sdk.composer.visible}

#### 名稱

`sdk.composer.visible` — 查詢卡片是否顯示輸入區

#### 語法

```ts
sdk.composer.visible(): boolean
```

#### 說明

傳回卡片最後的選擇。這是同步呼叫。

#### 回傳值

一開始和 `sdk.composer.show` 之後是 `true`，`sdk.composer.hide` 之後是 `false`。

#### 錯誤

沒有。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 玩家閱讀舊的對話時，輸入區是隱藏的，但這個值不會改變。

#### 範例

```js
if (!sdk.composer.visible()) sdk.composer.show()
```

#### 另見

[`sdk.composer.show`](#sdk.composer.show)、[`sdk.composer.hide`](#sdk.composer.hide)

### `input:change` {#input:change}

#### 名稱

`input:change` — 輸入框的文字改變了

#### 語法

```ts
sdk.on('input:change', (data: string) => void)
```

#### 說明

每次文字和原本不同時發出：玩家打字、卡片寫入，或頁面改變文字，例如訊息送出之後。事件的參數是文字本身，不是物件。

#### 參數

- `data` (`string`)：改變之後的全部文字。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 頁面打開時已經在輸入框裡的文字，不會發出事件。用 `sdk.input.get()` 讀取。
- 寫入相同的文字不會發出事件。

#### 範例

```js
sdk.on('input:change', (text) => sdk.debug.log('字數：', text.length))
```

#### 另見

[`sdk.input.get`](#sdk.input.get)、[`sdk.input.set`](#sdk.input.set)
