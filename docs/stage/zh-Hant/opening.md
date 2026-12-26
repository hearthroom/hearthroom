# 開場網頁與開場選項

玩家說第一句話之前看到的畫面，以及怎麼用自己的網頁開始對話。

玩家還沒說話時，新對話可以顯示三樣內容：

| 部分 | 寫在哪裡 | AI 會不會讀到 |
|---|---|---|
| 開場白 | `welcome.md`，或編輯器的「開場白」 | 會，是 AI 的第一則訊息 |
| 開場網頁 | `opening.html`，或編輯器的「網頁內容」 | 不會 |
| 開場選項 | `card.json` 的 `prologue`，或編輯器的「開場選項」 | 只讀到送出的那一個 |

開場網頁在訊息上方。玩家的第一則訊息送出後就會消失，每一段新對話都會再出現。

## 寫一頁開場網頁 {#page}

```html
<style>
  body { font-family: system-ui, sans-serif; text-align: center; }
  button { min-height: 44px; padding: 0 20px; }
</style>
<h1>燈塔</h1>
<p>{{char}} 正在等 {{user}}。</p>
<button onclick="hearthroom.send('我走上樓梯。')">走上樓梯</button>
<button onclick="hearthroom.fill('我大喊：')">大喊</button>
```

這個檔案是一個獨立的頁面，有自己的 `body`、樣式和腳本。平台會加上文件類型、字元編碼和畫面寬度的設定。

| 項目 | 行為 |
|---|---|
| 顏色 | 一開始是白底深色字，網站是深色時也一樣。頁面可以自己設定。 |
| 寬度 | 和聊天區同寬。 |
| 高度 | 和內容同高，最高到聊天區的高度。更長的內容在頁面裡捲動。`100vh` 是這個頁面框的高度。 |
| `{{user}}`、`{{char}}` | 在文字，以及 `title`、`alt`、`placeholder`、`aria-label` 屬性和 `input` 的 `value` 裡會被取代。在腳本和樣式裡保持原樣。 |
| `<a href="#part">` | 捲動到 `id` 相同的元素。 |
| 大小 | 最大 100 MB。擴充裡的開場網頁最大 512 KiB。 |

## 從頁面開始對話 {#start}

頁面裡有一個 `hearthroom` 物件，提供兩個函式。兩個都沒有回傳值，超過 8000 個字的部分會被切掉，空的文字會被忽略。

| 函式 | 作用 |
|---|---|
| `hearthroom.fill(text)` | 取代輸入框的文字，不會送出。 |
| `hearthroom.send(text)` | 把文字當成玩家的訊息送出。 |

呼叫 `send` 之前，玩家必須剛點過這個頁面。沒有點過時，作用和 `fill` 相同。目前不能送出訊息時，也只會填入輸入框。輸入框裡已經有玩家自己打的其他文字時，`send` 不會有任何作用。

頁面複製到剪貼簿的文字，也會填入輸入框。

```html
<label>你的名字 <input id="name" value="阿澤"></label>
<label>你的職業
  <select id="trade"><option>水手</option><option>醫生</option></select>
</label>
<button id="start">開始</button>
<script>
  document.getElementById('start').onclick = () => {
    const name = document.getElementById('name').value
    const trade = document.getElementById('trade').value
    hearthroom.send(`我叫${name}，是一名${trade}。`)
  }
</script>
```

## 頁面不能做的事 {#limits}

開場網頁和聊天、卡片腳本是分開的。

- 裡面沒有 `sdk`，不能讀寫存檔、卡片數值和訊息。
- `localStorage`、`sessionStorage`、cookie 和 `indexedDB` 會丟出錯誤。
- `alert`、`confirm`、`prompt` 和新視窗都不會打開。`target="_blank"` 的連結沒有作用。
- 指向其他網站的連結，會讓頁面變成錯誤頁。頁面不得有這種連結。
- 用 `fetch` 讀取其他網站會被拒絕。能不能讀取素材庫未保證，所以資料必須直接寫在頁面裡。
- 頁面太大、不能存在卡片裡時，相對網址和 `location.reload()` 都不能使用。圖片、字型和腳本必須使用完整的 `https://` 網址。

需要 `sdk` 的畫面，要寫在[作者舞台](layout.md#stage)。

## 開場選項 {#choices}

開場選項是替玩家準備的第一句話。最多顯示 20 個，直到玩家的第一則訊息送出為止。

點選項會發生什麼，由 `rules.json` 的 `openingMode`，或編輯器的「開局呈現」決定：

| `openingMode` | 沒有開場網頁的卡片 | 有開場網頁的卡片 |
|---|---|---|
| `greeting` | 填入輸入框。 | 填入輸入框。 |
| `page` | 直接送出。 | 填入輸入框。 |

沒有設定 `openingMode` 時，格式是 `fengyue` 的卡片和 `page` 相同，其他卡片和 `greeting` 相同。有開場網頁時，選項收在快捷按鈕左邊的按鈕裡，不顯示在訊息下方。

使用 `page` 時，開場白可以留空，由玩家先開口。

顯示在訊息下方的選項可以改樣式：`.prologue-scope[data-lt="prologue"]` 是整份清單，`.prologue-content` 是一個選項。

## 常見錯誤 {#mistakes}

- **頁面一載入就呼叫 `hearthroom.send`。** 玩家沒有點過，文字只會填入輸入框。
- **在 `await` 或計時器之後才呼叫。** 過了幾秒，先前的點擊就不算了。要先把文字準備好。
- **在開場網頁使用 `sdk`。** 裡面沒有。要使用作者舞台。
- **把圖片寫成 `data:` 網址。** 頁面會變得很大，打開也慢。要先上傳，再使用圖片的網址。
