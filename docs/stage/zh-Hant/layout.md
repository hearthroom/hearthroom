# 頁面版面與作者舞台

卡片能找到的頁面各部分、可以放自己按鈕的位置，以及用來顯示自己畫面的舞台。

聊天頁有固定的幾個部分。腳本和樣式用 `data-chat` 與 `data-slot` 屬性找到它們，這些名稱不會改變。

```text
root
├─ header          角色名稱與頁面按鈕
│  └─ slot header-extra
├─ context-tabs    只在顯示 context 紀錄時出現
├─ slot statusbar  功能欄
├─ messages
│  └─ message
│     └─ message-body
├─ slot left、slot right
├─ author-stage    卡片自己的畫面
└─ composer
   ├─ input
   └─ send
```

其他元素、class 名稱，以及這些部分之間隔了幾層，都未保證。

## 頁面各部分 {#nodes}

用 `[data-chat="名稱"]` 尋找。

| 名稱 | 說明 |
|---|---|
| `root` | 整個聊天頁。 |
| `header` | 頁面頂端的列。 |
| `context-tabs` | 顯示 [context](contexts.md) 紀錄的分頁，內容由平台放入。 |
| `messages` | 頂端列與輸入區之間的範圍。 |
| `message` | 一則訊息。 |
| `message-body` | 訊息的內容，已套用顯示規則。 |
| `message-avatar` | 訊息的頭像。不顯示頭像時是空的。 |
| `author-stage` | [作者舞台](#stage)。 |
| `composer` | 輸入區。 |
| `input` | 輸入框。讀寫文字要使用 [`sdk.input`](input.md)。 |
| `send` | 送出鍵。共有兩個，分別給收合和展開的輸入框使用，其中一個是隱藏的。 |

以下屬性說明頁面的狀態。卡片可以讀取，不得修改。

| 部分 | 屬性 | 值 |
|---|---|---|
| `root` | `data-theme` | `dark`、`light` |
| `root` | `data-composer` | `visible`、`hidden` |
| `root` | `data-busy` | AI 正在回覆時是 `1` |
| `root` | `data-context-view` | context 的分頁蓋住聊天時才有 |
| `message` | `data-from` | `ai`、`user`、`system`。`system` 是平台的提示。 |
| `message` | `data-state` | 第一個字出現前是 `pending`，之後是 `streaming`、`done` |
| `message` | `data-msg-id` | 訊息的 `serverId`，有的時候才有 |
| `message-body` | `data-generating` | 內容是等待動畫、還不是回覆時是 `1` |
| `author-stage` | `data-stage` | `closed`、`content`、`full` |

`header` 裡還有四個部分的名稱不會改變。樣式可以使用它們，腳本可以讀取它們。

| 部分 | 選擇器 |
|---|---|
| 返回鍵 | `[data-lt="back"]` |
| 頭像 | `[data-lt="avatar"]` |
| 角色名稱 | `[data-lt="title"]` |
| 頁面按鈕 | `[data-lt="header-actions"]` |

## 放自己按鈕的位置 {#slots}

用 `[data-slot="名稱"]` 尋找。

| 名稱 | 說明 |
|---|---|
| `header-extra` | 頂端列裡，在角色名稱與頁面按鈕之間。沒有內容時不佔空間。頁面較窄、內容放不下時，可以左右捲動。 |
| `statusbar` | [功能欄](rules.md#function-bar)，在頂端列下方。功能欄有內容時才有。 |
| `left` | 訊息的左側邊緣。 |
| `right` | 訊息的右側邊緣。 |

```js
const right = document.querySelector('[data-slot="right"]')
const map = document.createElement('button')
map.textContent = '地圖'
map.style.cssText = 'position: absolute; right: 0; top: 30%; width: 44px; height: 44px'
map.onclick = () => {
  sdk.stage.el().textContent = '你在港口。'
  sdk.stage.open('content')
}
right.append(map)
```

- `header-extra` 裡的按鈕最高 52 像素。從那裡打開的選單必須使用 `position: fixed`，因為超出寬度的部分會被切掉。
- 功能欄最高佔頁面高度的 30%，更長的內容在裡面捲動。
- `left` 和 `right` 本身沒有寬度，所以內容必須使用 `position: absolute`。

## 不要蓋住訊息 {#dock}

左右邊緣的按鈕蓋住訊息時，頁面會把訊息變窄。這適用於 `left` 和 `right` 的內容，以及使用 `position: fixed` 的元素。

元素貼著邊緣，而且寬度在 48 像素以內時才算。元素的最外層設定了 CSS 變數 `--lt-dock` 時，以這個變數為準，不看上面的條件：

| `--lt-dock` | 作用 |
|---|---|
| `left`、`right` | 頁面在那一側讓出空間，最多是訊息寬度的 30%。 |
| `none` | 頁面不為這個元素讓出空間。 |

如果讓出空間會讓訊息寬度少於原本的 75% 或 240 像素，頁面就不讓出。讓出的寬度寫在 `html` 元素的 `--lt-canvas-dock-left` 和 `--lt-canvas-dock-right`。

## 顯示自己的畫面 {#stage}

作者舞台是一個空的元素，用來放卡片自己的畫面，例如地圖、商店或遊戲。頁面打開時，舞台是關閉的。

```js
const stage = sdk.stage.el()
stage.innerHTML = `
  <h2>商店</h2>
  <button id="buy">買一盞提燈</button>
  <button id="leave">離開</button>
`
stage.querySelector('#buy').onclick = () => {
  sdk.message.send('我買了一盞提燈。').catch((error) => sdk.debug.log('被拒絕：', error.code))
  sdk.stage.close()
}
stage.querySelector('#leave').onclick = () => sdk.stage.close()
sdk.stage.open('full')
```

| 模式 | 蓋住的範圍 |
|---|---|
| `content` | 訊息。頂端列、功能欄和輸入區仍可使用。 |
| `full` | 整個頁面。畫面裡必須有離開的方法。 |

舞台沒有內距；裡面設定 `height: 100%` 的元素會填滿舞台。按鈕和輸入欄在卡片設定[樣式](styles.md#chat-vars)之前，是瀏覽器預設的外觀。

舞台關閉後，內容會保留。在 `content` 模式，頁面頂端的返回鍵會關閉舞台。在 `full` 模式，瀏覽器或手機的返回會關閉舞台。在 `content` 模式使用瀏覽器或手機的返回，會離開頁面。

## 上下層 {#layers}

| `z-index` | 用在 |
|---|---|
| 沒有設定 | 頁面各部分 |
| 2000 | `content` 模式的舞台 |
| 3000 | `full` 模式的舞台 |
| 3500 到 7999 | 給卡片的對話框和選單使用 |
| 9000 | 平台的對話框 |

## 常見錯誤 {#mistakes}

- **用 class 名稱或位置尋找元素。** 它們會改變。要使用這一頁的名稱。
- **把內容放進舞台，卻沒有打開。** 呼叫 `sdk.stage.open` 之前什麼都看不到。
- **打開 `full` 模式，卻沒有關閉的按鈕。** 沒有返回鍵的手機會離不開這個畫面。
- **把訊息的元素存起來，之後再修改。** 泡泡會重新畫過。要在 `message:mount` 裡重新尋找。

## 參考 {#reference}

### `sdk.stage.open` {#sdk.stage.open}

#### 名稱

`sdk.stage.open` — 顯示作者舞台

#### 語法

```ts
sdk.stage.open(mode?: 'content' | 'full'): void
```

#### 說明

用指定的模式顯示舞台。已經用另一種模式打開時，會改成新的模式。這是同步呼叫。舞台的內容不會改變。

#### 參數

- `mode` (`'content' | 'full'`, 可省略)：`content` 蓋住訊息，`full` 蓋住整個頁面。其他值一律當成 `content`。省略時是 `content`。

#### 錯誤

沒有。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 內容比舞台高時，舞台可以捲動。

#### 範例

```js
sdk.stage.el().textContent = '第二章'
sdk.stage.open('full')
setTimeout(() => sdk.stage.close(), 2000)
```

#### 另見

[`sdk.stage.close`](#sdk.stage.close)、[`sdk.stage.el`](#sdk.stage.el)、[`stage:close`](#stage:close)、[顯示自己的畫面](#stage)

### `sdk.stage.close` {#sdk.stage.close}

#### 名稱

`sdk.stage.close` — 隱藏作者舞台

#### 語法

```ts
sdk.stage.close(): void
```

#### 說明

隱藏舞台。內容會保留，卡片的計時器也會繼續執行。這是同步呼叫。舞台已經關閉時不會有任何作用。

#### 錯誤

沒有。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 這個呼叫不會發出 `stage:close` 事件。

#### 範例

```js
sdk.stage.close()
```

#### 另見

[`sdk.stage.open`](#sdk.stage.open)、[`sdk.stage.visible`](#sdk.stage.visible)、[`stage:close`](#stage:close)

### `sdk.stage.el` {#sdk.stage.el}

#### 名稱

`sdk.stage.el` — 取得作者舞台的元素

#### 語法

```ts
sdk.stage.el(): HTMLElement
```

#### 說明

傳回用來放卡片畫面的元素。頁面打開期間都是同一個元素。這是同步呼叫。

#### 回傳值

舞台的元素。

#### 錯誤

沒有。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 元素的背景是變數 `--chat-bg`。卡片可以設定自己的樣式。

#### 範例

```js
const stage = sdk.stage.el()
stage.style.padding = '16px'
stage.textContent = '地圖是空的。'
sdk.stage.open('content')
```

#### 另見

[`sdk.stage.open`](#sdk.stage.open)、[顯示自己的畫面](#stage)

### `sdk.stage.visible` {#sdk.stage.visible}

#### 名稱

`sdk.stage.visible` — 查詢作者舞台是否顯示

#### 語法

```ts
sdk.stage.visible(): boolean
```

#### 說明

這是同步呼叫。

#### 回傳值

舞台用任一種模式打開時是 `true`。

#### 錯誤

沒有。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 範例

```js
if (!sdk.stage.visible()) sdk.debug.log('舞台是關閉的')
```

#### 另見

[`sdk.stage.open`](#sdk.stage.open)、[`sdk.stage.close`](#sdk.stage.close)

### `stage:close` {#stage:close}

#### 名稱

`stage:close` — 平台關閉了作者舞台

#### 語法

```ts
sdk.on('stage:close', () => void)
```

#### 說明

玩家用返回關閉舞台時，以及舞台打開期間換到另一段對話時發出。處理函式執行時，舞台已經關閉。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- `sdk.stage.close()` 不會發出這個事件。
- 沒有登記這個事件的卡片，從 `full` 模式被關閉後，頁面可以顯示一個重新打開舞台的按鈕。登記了這個事件的卡片，必須自己提供回去的方法。
- 卡片在用 `full` 打開舞台之前，已經用 `history.pushState` 加入自己的步驟時，返回會觸發這個步驟的 `popstate`，不會關閉舞台。卡片必須自己關閉。

#### 範例

```js
sdk.on('stage:close', () => sdk.debug.log('暫停遊戲'))
```

#### 另見

[`sdk.stage.open`](#sdk.stage.open)、[`back`](#back)

### `back` {#back}

#### 名稱

`back` — 玩家按了頁面的返回鍵

#### 語法

```ts
sdk.on('back', () => void)
```

#### 說明

舞台關閉時，玩家按下頁面頂端的返回鍵就會發出。之後玩家會離開頁面。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 卡片不能讓玩家留在頁面上。進度必須在這之前就存好，不能等到這裡才存。
- 用瀏覽器或手機的返回離開頁面時，不會發出這個事件。

#### 範例

```js
sdk.on('back', () => sdk.debug.log('玩家離開了'))
```

#### 另見

[`stage:close`](#stage:close)、[存檔與暫存](saves.md)
