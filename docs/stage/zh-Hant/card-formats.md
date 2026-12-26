# 卡片格式

卡片格式會改變什麼，以及怎麼把其他平台的卡片搬過來。

卡片格式說明樣式是照哪個平台的寫法寫的。它會改變[顯示規則](rules.md)裡的樣式怎麼套用，以及頁面能不能是淺色。AI 讀到的內容不受影響。

匯入時會自動設定格式。新卡片只有在頁面要跟著玩家的深淺色設定時，才需要設定格式。

## 有哪些格式 {#formats}

`rules.json` 的 `cardFormat`：

| `cardFormat` | 顯示規則裡的樣式 | 深淺色 | 程式碼區塊裡的整份 HTML 文件 |
|---|---|---|---|
| 空白，或 `mmd` | 套用到整個頁面 | 一律深色 | 內容畫在訊息裡 |
| `tavern` | 只套用在訊息裡 | 跟著玩家的設定 | 在自己的框裡執行 |
| `fengyue` | 套用到整個頁面 | 跟著玩家的設定 | 內容畫在訊息裡 |

- 其他值一律當成 `mmd`。
- 使用 `tavern` 時，頁面會在每個選擇器前面加上 `.mes_text `。`p { … }` 改變的是訊息裡的段落，`body { … }` 沒有作用。
- 使用 `fengyue` 時，點開場選項會直接送出。見[開場選項](opening.md#choices)。
- 不論哪種格式，[卡片樣式](styles.md#card-css)都套用到整個頁面。

新卡片要跟著玩家的深淺色設定時，在 `rules.json` 設定 `"cardFormat": "tavern"`，並把頁面的樣式都寫在[卡片樣式](styles.md#card-css)。外觀固定的卡片不需要格式，直接[設定顏色](styles.md)。

## 從 SillyTavern 搬來的卡片 {#tavern}

在編輯器或用[命令列工具](https://cli.hearthroom.club)匯入卡片的 PNG 或 JSON 檔。人設、開場白、世界書和正則腳本都會帶過來，格式會設成 `tavern`。

程式碼區塊裡的整份文件會在自己的框裡執行，並已載入 jQuery、jQuery UI、Lodash 和 Font Awesome。框裡沒有 `sdk`。

## 從 MMD 搬來的卡片 {#mmd}

匯入規則檔、世界書和人設。規則檔裡的欄位：

| 欄位 | 變成 |
|---|---|
| `chatVersion: 1` | 使用沙箱聊天頁的卡片。較舊的檔案使用傳統聊天頁。 |
| `statusbar` | [功能欄](rules.md#function-bar) |
| `beginning` | 開場白 |
| `regex_scripts` | 顯示規則。不會帶過來的欄位：`trimStrings`、`markdownOnly`、`promptOnly`、`runOnEdit`、`substituteRegex`、`minDepth`、`maxDepth`。 |
| `pageDepth` | 功能欄在傳統聊天頁的層級。沙箱聊天頁不使用。 |

為 MMD 沙箱頁寫的腳本在這裡也能執行，`sdk` 和 `data-chat` 的名稱都相同。輸入區有以下差異：

- 快捷按鈕、送出鍵、模型按鈕和「更多」按鈕是帶有 `role="button"` 的 `div`。`button[data-chat="send"]` 和 `:disabled` 找不到任何元素。
- 快捷按鈕的名稱在 `data-shortcut`。`[data-action="model"]` 只會是模型按鈕。
- 模型按鈕和送出鍵各有兩個，分別給收合和展開的輸入框使用。`document.querySelector` 傳回第一個。
- 元素之間的層數比較多。在 MMD 有效的 `>` 或 `+` 選擇器，在這裡可能找不到元素。
- 沒有 `instruction-bar`、`instruction-chip`、`instruction-back` 和 `assistant-tip`。

## 從 AI 風月搬來的卡片 {#fengyue}

在編輯器匯入卡片。卡片原本的頁面樣式會放進[卡片樣式](styles.md#card-css)，詳細介紹會變成[開場網頁](opening.md)。

卡片樣式認得風月各部分的名稱，會套用到這裡對應的部分：

| 選擇器 | 部分 |
|---|---|
| `#customized-answer-content` | AI 訊息的泡泡 |
| `#customized-question-content` | 玩家訊息的泡泡 |
| `#ai-chat-input` | 輸入框 |
| `#ai-send-button` | 送出鍵 |

只有卡片樣式會這樣做。寫在顯示規則裡時，這些選擇器找不到任何元素，除非那條規則設定了 `"cssDialect": "fengyue"`。

## 只設定一條規則的格式 {#dialect}

顯示規則可以有 `cssDialect` 欄位，值是 `tavern`、`mmd` 或 `fengyue`。那條規則裡的樣式會照那個平台的寫法處理，不受卡片格式影響。匯入時會自動設定，新規則不需要。

使用 `fengyue` 時，`!important` 會被移除，`.dark` 表示深色頁面，給 `body`、`html` 和 `:root` 的規則會略過。

## 其他平台的選擇器 {#selectors}

以下是其他平台的 class 和 id，頁面上也有，讓原本的樣式能繼續使用：`.mes`、`.mes_text`、`#msglistview`、`#scrollview`、`.chat-scope-box`、`#chat`。

新卡片要使用 [`data-chat` 的名稱](layout.md#nodes)。

## 常見錯誤 {#mistakes}

- **在 `tavern` 卡片的顯示規則裡改整頁樣式。** 那些樣式只會套用在訊息裡。要寫在卡片樣式。
- **自己設定頁面的 `data-theme`。** 它由平台設定，會被改回來。要選擇格式，或設定顏色。
- **畫面正常的卡片，又去改它的格式。** 樣式的套用方式會跟著改變。只有畫面不對時才需要改。
