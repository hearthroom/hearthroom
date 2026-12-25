# 腳本

卡片的 JavaScript 寫在哪裡、什麼時候執行、能使用什麼。

腳本讓卡片能做事：按鈕有作用、數值能保留、畫面能畫出來。腳本使用 [`sdk`](messages.md) 這個物件操作聊天頁。

## 腳本寫在哪裡 {#where}

腳本寫在[顯示規則](rules.md)的 `replace` 欄位裡，放在 `<script>` 標籤中。只有腳本的規則是這樣：

```json
{
  "rules": [
    {
      "name": "script",
      "find": "[card-script]",
      "replace": "<script>\nsdk.on('ready', () => sdk.debug.log('卡片已啟動'))\n</script>"
    }
  ]
}
```

`[card-script]` 這段文字不需要出現在任何地方。頁面打開時腳本就會執行，不論規則有沒有找到內容。

## 什麼時候執行 {#when}

1. 頁面畫出功能欄。
2. 腳本依照規則的順序執行一次。
3. 頁面畫出訊息。
4. 發出 `ready` 事件。

所以腳本一開始找不到訊息，要使用事件：

```js
sdk.on('ready', () => {
  sdk.input.set('你好')
})
sdk.on('message:mount', ({ role }) => {
  const body = document.querySelector('[data-chat="message-body"]')
  if (body && role === 'ai') body.style.borderLeft = '3px solid var(--chat-accent)'
})
```

在訊息事件裡，`document.querySelector` 會先找那則訊息的泡泡。在 `await` 之後或計時器裡，會找整個頁面。見[在訊息泡泡裡加東西](messages.md#bubble)。

- 兩條規則裡有相同的腳本時，只執行一次。
- 在腳本最外層宣告的名稱，卡片後面的腳本都能使用。
- 發生錯誤時，只有那一段腳本會停止。
- 在編輯器的預覽裡，每次修改後都會重新執行腳本。腳本不得重複建立自己的按鈕。

### 屬於訊息的腳本 {#message-scripts}

同時符合以下兩項時，腳本會延後，和訊息一起執行：

- 同一條規則裡還有 HTML 元素；
- 腳本沒有使用 `sdk`，或只使用 `sdk.input`。

這時，每一則套用這條規則的訊息，都會在回覆完成後執行腳本，腳本可以找到那則訊息裡的元素：

```json
{
  "rules": [
    {
      "name": "dice",
      "find": "[dice]",
      "replace": "<button class=\"dice\">擲骰子</button><script>\ndocument.querySelector('.dice').onclick = (event) => {\n  event.target.textContent = 1 + Math.floor(Math.random() * 6)\n}\n</script>"
    }
  ]
}
```

只需要執行一次的腳本，要單獨放在一條規則裡。

## 其他地方的檔案 {#external}

使用卡片資料夾時，較長的腳本可以放在自己的檔案裡：在規則寫 `<script src="assets/shop.js"></script>`。命令列工具會上傳檔案，並換成它的網址。

`<script src>` 可以載入網址是 `https://` 開頭的檔案。這些檔案依照規則的順序執行，但卡片後面的腳本不會等它們。

```js
import('https://cdn.jsdelivr.net/npm/canvas-confetti@1.9.3/+esm')
  .then(({ default: confetti }) => {
    sdk.stage.el().innerHTML = '<button id="party">慶祝</button>'
    sdk.stage.el().querySelector('#party').onclick = () => confetti()
    sdk.stage.open('content')
  })
  .catch(() => sdk.debug.log('檔案沒有載入'))
```

加上 `type="module"` 的腳本會當成模組執行，順序在卡片的其他腳本之後。

卡片素材庫裡的檔案比其他網站的檔案可靠。其他網站的檔案可能會改變或消失。

## 聲音、分享與複製 {#media}

這些是瀏覽器的功能，不屬於 `sdk`。必須在玩家點擊時直接呼叫，前面不得有 `await`。瀏覽器可能拒絕，所以要處理錯誤。

```js
const song = new Audio('https://interactive-examples.mdn.mozilla.net/media/cc0-audio/t-rex-roar.mp3')
const play = document.createElement('button')
play.textContent = '播放或停止音樂'
play.onclick = () => {
  if (!song.paused) return song.pause()
  song.play().catch(() => sdk.debug.log('瀏覽器沒有播放聲音'))
}
const copy = document.createElement('button')
copy.textContent = '複製規則'
copy.onclick = () => navigator.clipboard.writeText('兩位玩家，三個回合。')
  .catch(() => sdk.debug.log('瀏覽器沒有複製文字'))
sdk.stage.el().append(play, copy)
sdk.stage.open('content')
```

- 範例的聲音檔是公開示範檔。發布的卡片要換成自己素材庫裡的網址。
- `navigator.share` 會打開裝置的分享選單。分享圖片之前，要先檢查 `navigator.canShare({ files: [file] })`；不能分享時提供下載。
- 玩家關閉分享選單時，Promise 會以 `name` 為 `AbortError` 的錯誤拒絕。卡片不得自動再打開一次。
- 要複製圖片時，使用 `navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])`。
- 卡片可以寫入剪貼簿，不能讀取。

## 腳本能使用什麼 {#limits}

| 想做的事 | 可不可以 |
|---|---|
| 改變整個聊天頁 | 可以 |
| 從 `https` 網址載入腳本、樣式、圖片和字型 | 可以 |
| 用 `fetch` 讀取素材庫的檔案 | 可以 |
| 用 `fetch` 或 `WebSocket` 連到其他網站 | 不可以 |
| 播放 `https` 網址的聲音和影片 | 可以，要在玩家點擊之後 |
| 用 `<iframe>` 顯示其他網站 | 不可以 |
| 把 `<form>` 送到某個網址 | 不可以。`submit` 處理函式會執行，並且必須呼叫 `event.preventDefault()`。 |
| 讀取玩家的帳號或登入狀態 | 不可以 |
| `localStorage`、`indexedDB` | 可以，只限這張卡、這部裝置。不能遺失的資料要使用 [`sdk.save`](saves.md)。 |
| 打開連結 | 可以，頁面會在新分頁打開。 |

有些呼叫需要玩家點擊，腳本模擬的點擊不算。各個呼叫的條目都有註明。

## 找出錯誤 {#debug}

用「試玩草稿」打開卡片，在頁面網址加上 `sdkDebug=1`。只有作者可以使用。畫面上會出現一個面板，列出腳本的錯誤、被略過的規則，以及 `sdk.debug.log` 寫出的內容。

## 常見錯誤 {#mistakes}

- **在腳本一開始尋找訊息。** 這時訊息還沒畫出來。要使用 `message:mount`。
- **把腳本寫在功能欄或開場白裡。** 要寫在規則裡。
- **向其他伺服器要資料。** 頁面會拒絕。資料要放在卡片或素材庫裡。
- **在腳本的文字裡寫 `</script>` 或 `<style>`。** `</script>` 會讓腳本在那裡結束，`<style>…</style>` 會被取出。要寫成 `<\/script>`，樣式要寫在[卡片樣式](styles.md#card-css)。
- **重複建立同一個按鈕。** 要先用 `id` 尋找，沒有才建立。
