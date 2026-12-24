# 寫卡指南

本指南說明角色卡的組成、兩種聊天頁的差異、規則與腳本的寫法，以及從其他平台匯入時的注意事項。

## 卡片的組成

| 欄位 | 說明 |
|---|---|
| 名稱、直式背景、橫式背景（選填） | 直圖也會用於 PNG 匯出與聊天頭像。 |
| 簡介 | 榜單卡片上的摘要。 |
| 人設 | 角色的身分、說話方式與世界觀。 |
| 開場白 | 對話的第一則訊息，可設定多個備選。 |
| 世界書 | 依關鍵詞觸發的補充設定。 |
| 規則 | 正規表示式規則，將回覆中的特定文字轉換為版面、狀態欄或按鈕。 |
| 聊天頁 | 卡片使用的聊天頁：沙箱或傳統。新卡預設為沙箱。 |

卡片儲存後，編輯頁右側的「對話測試」面板即可直接對話。在寬螢幕上，拖曳面板左緣的把手可調整預覽寬度。

## 聊天頁

兩種聊天頁使用相同的介面（頁首、訊息、輸入區、面板），差異在於卡片的規則與腳本在何處執行。

### 沙箱

卡片的畫面與腳本在獨立於站台的隔離頁面中執行。

- 樣式與腳本可修改整個聊天畫面。
- 腳本無法存取玩家的登入狀態。
- 送出、重新生成等會消耗點數的動作，只回應玩家本人的點擊。

### 傳統

規則直接套用在站台的聊天頁上。僅在既有卡片於沙箱中運作異常時使用。

### 切換

在編輯頁「基本」分區的「聊天頁」選項切換。既有卡片切到沙箱後，開啟「對話測試」確認功能欄、開場白內的面板、浮動按鈕、選單與各面板的顯示是否與先前一致。多數卡片不需修改；若有效果缺失，參考「從傳統頁遷移」。

### 側邊欄

貼在畫面左右的固定按鈕列若壓到訊息，聊天頁會自動把對話欄往內縮，讓訊息不被遮住。沙箱與傳統聊天頁都適用。

自動判斷只處理貼齊畫面邊緣、寬度約 48px 以內的欄；全螢幕彈窗、浮在中間的面板與較寬的欄不處理。在側邊欄的最外層元素設定 CSS 變數 `--lt-dock` 可覆寫判斷，寫在元素的 `style` 屬性上在各種卡片格式都有效：

| 值 | 效果 |
|---|---|
| `left`／`right` | 視為停靠在該側的側邊欄。不必貼齊邊緣，寬度上限放寬到對話欄的 30%。 |
| `none` | 不為這個元素讓出空間。寫在 `:root` 上則整張卡都不自動調整（SillyTavern 格式卡片的顯示規則樣式只作用於訊息內，`:root` 無效）。 |

```html
<div id="my-sidebar" style="position: fixed; left: 0; top: 30%; --lt-dock: left;">…</div>
```

讓出空間後對話欄寬度若少於原本的 75%，則不調整。實際讓出的寬度寫在 `<html>` 的 `--lt-canvas-dock-left`、`--lt-canvas-dock-right`（未調整時不存在），可用來對齊卡片自己的元素。

## 規則

每條規則可以勾選套用於 AI 回覆、玩家訊息或系統訊息。新建規則預設只勾 AI 回覆；既有規則沒有套用對象設定時，維持三種都套用。酒館匯入依原腳本的玩家／AI 設定換算。三種都不勾仍可儲存，這條規則不套用於訊息；功能欄仍依所有啟用規則展開。

每條規則由「尋找」與「取代」組成。回覆文字在顯示前依序套用所有規則。

### 尋找

固定字串（如 `《狀態欄》`）或正規表示式（如 `/<status>([\s\S]*?)<\/status>/g`）。使用正規表示式時，取代內容中的 `$1`、`$2` 對應擷取群組。

### 取代

任意 HTML，可包含 `<style>` 與 `<script>`。所有規則的 `<style>` 合併為一份樣式表套用；每段 `<script>` 每張卡執行一次。

### 卡片樣式與層級

編輯器的「卡片樣式」用來設定整張卡的 CSS，直接貼入 CSS，不必加 `<style>` 標籤或填匹配文字，聊天頁開啟時只套用一次。CLI 卡片資料夾使用 `card.css`，上限為 512 KiB，以 UTF-8 位元組計算。

風月寫法的 CSS 放在「卡片樣式」，作者不用選來源。只有這個欄位會自動把 `#customized-answer-content`、`#ai-chat-input`、`#ai-send-button` 等已知風月選擇器對到本站的氣泡、輸入框與送出鍵；欄位內的其他選擇器照寫的生效。同一段 CSS 可以混用風月與本站選擇器，`.mes` 不會被當成酒館來源標記。 想讓舊卡使用最新的風月相容效果，可以重新匯入。

顯示規則裡的 `<style>` 維持原有政策：既存 `cssDialect` 與已編譯樣式標記繼續有效，其餘照原卡片格式（酒館只作用在訊息內，其他格式照寫的生效）。顯示規則不新增風月選擇器的自動對應。

卡片樣式高於平台預設與主題，低於顯示規則的樣式。需要蓋過卡片基本外觀時，在顯示規則中設定。既有匯入卡會保留已儲存的樣式設定與優先序，開啟、儲存時不用重選來源或改動這些設定。

### 常用外觀變數

這些變數在兩種聊天頁共用；在「卡片樣式」的 `.canvas-root` 中設定，就能調整卡片的基本外觀。

| 外觀 | 變數 |
|---|---|
| AI 氣泡底色 | `--lt-canvas-bubble-ai-bg` |
| 氣泡文字顏色（AI 與玩家共用） | `--lt-canvas-bubble-fg` |
| 玩家氣泡底色 | `--lt-canvas-bubble-user-bg` |
| 輸入框底色 | `--lt-canvas-composer-field-bg` |
| 送出鍵底色 | `--lt-canvas-send-bg` |
| 強調色 | `--lt-canvas-accent` |
| 字型（完整的 CSS font-family 名單） | `--lt-canvas-font` |
| 對話背景色 | `--lt-canvas-bg` |

```css
.canvas-root {
  --lt-canvas-bubble-ai-bg: #243447;
  --lt-canvas-bubble-fg: #f2f2f5;
  --lt-canvas-bubble-user-bg: #37465b;
  --lt-canvas-composer-field-bg: #1e2938;
  --lt-canvas-send-bg: #355a7c;
  --lt-canvas-accent: #8fc9ff;
  --lt-canvas-font: system-ui, sans-serif;
  --lt-canvas-bg: #121b28;
}
```

既有 MMD 變數仍可使用，包括 `--background-color`、`--primary-font-color` 與 `--input-background-color`。變數只影響有使用它的元素；卡片直接指定的 CSS 可能優先。

### 功能欄

規則編輯器中的「功能欄」是固定顯示在訊息列表上方的內容，只對玩家顯示，不會送給模型。一般做法是在此放置觸發詞（如 `【狀態欄】【美化】`），再由規則展開為實際的面板。

### 巨集

| 巨集 | 值 |
|---|---|
| `{{user}}` | 玩家的稱呼 |
| `{{char}}` | 角色名稱 |
| `{{random::甲::乙}}` | 隨機抽取一項（亦支援 `{{random:甲,乙}}` 與網址內的 `\:`） |

### 限制

- 單條規則上限 512 KB。
- 整份規則超過上限時，編輯器會顯示超出的量。

規則編輯器的「測試」欄可貼入範例回覆，即時檢視套用結果。

## 沙箱作者 API

沙箱頁提供固定的節點屬性與 `sdk` 物件，與魅魔島（MMD）新版沙箱相同，同一份腳本可在兩個平台執行。

### 節點

以 `data-chat` 屬性選取節點，不要依賴 class 名稱。

| 選擇器 | 說明 |
|---|---|
| `[data-chat="root"]` | 聊天畫面的根節點。`data-theme` 為 `dark`／`light`；`data-composer` 表示輸入區是否顯示。 |
| `[data-chat="message"]` | 一則訊息。`data-from` 為 `ai`／`user`；`data-state` 為 `pending`／`streaming`／`done`；`data-msg-id` 為伺服器端的訊息 ID。 |
| `[data-chat="message-body"]` | 訊息正文（套用規則後的 HTML）。 |
| `[data-slot="statusbar"]` | 功能欄。 |
| `[data-slot="left"]`／`[data-slot="right"]` | 左右側邊欄的位置。放在這裡的內容視為停靠在該側的側邊欄，對話欄會讓出空間（見「側邊欄」）。 |
| `[data-chat="author-stage"]` | 作者舞台。`sdk.stage.open('content')` 覆蓋訊息區，`open('full')` 覆蓋整頁。 |
| `[data-chat="input"]` | 輸入框。 |
| `[data-chat="composer"]` | 輸入區。 |

### CSS 變數

沙箱殼另外有 `--chat-*` 變數（如 `--chat-bg`、`--chat-text`、`--chat-accent`），僅適用於沙箱。需要和舊版聊天頁共用的樣式，請用[常用外觀變數](#常用外觀變數)。

### sdk

| 方法 | 說明 |
|---|---|
| `sdk.input.get()` / `set(text)` / `add(text)` / `insert(text)` / `clear()` / `focus()` / `blur()` / `getCursor()` / `setCursor(pos)` | 讀寫輸入框。 |
| `sdk.composer.show()` / `hide()` / `visible()` | 顯示或隱藏輸入區。 |
| `sdk.message.send(text)` | 以玩家身分送出訊息。若不是在玩家的點擊事件中呼叫，會先向玩家確認。 |
| `sdk.message.edit(id, text)` | 改寫指定訊息並重送。同樣需玩家確認。 |
| `sdk.save.get(key)` / `set(key, value)` / `remove(key)` / `keys()` | 存檔。每張卡每位玩家最多 10 個 key，全部加總 1 MB，單一 key 可以用滿；key 限英數、`_`、`-`；`sdk.save.limits()` 回目前的上限；跨裝置保留。 |
| `sdk.cache.get(key)` / `set(key, value)` / `remove(key)` | 暫存。僅在本次頁面載入期間有效。 |
| `sdk.stage.open(mode)` / `close()` / `el()` / `visible()` | 作者舞台。`full` 時，瀏覽器或手機的返回會先關閉舞台（卡片收到 `stage:close`），再按一次才離開頁面。 |
| `sdk.role.get()` | 角色名稱與頭像。 |
| `sdk.user.get()` | 玩家稱呼、頭像與介面語言（`locale`，例如 `zh-Hans`）。 |
| `sdk.text.convert(text)` / `sdk.text.ready()` | 把腳本自己畫的字轉成玩家的簡繁，跟頁面轉回覆的方式相同；卡片語言跟玩家同一種字形時原樣回。字典載好之前 `convert` 原樣回；`ready()` 在載好時完成，不需要轉時立刻完成。 |
| `sdk.model.get()` | 玩家目前選的模型：`{name, cost}`，`name` 是模型名（頂欄那個「模型名 · 線路名」），`cost` 是下一輪預估的點數（動態計價是區間，例如 `127–251`）。平台還沒給時兩個都是空字串。打開模型清單請點輸入區的模型鍵。 |
| `sdk.generation.get()` | 這一輪在等什麼：`{phase, since}`。`phase` 是 `idle`、`preparing`（剛送出、還沒有任何回應）、`summarizing`（平台在整理劇情，擋在第一個字前，可能幾十秒）、`thinking`（模型在思考、正文還沒來；不思考的模型沒有這段）或 `writing`（正文串流中）；`since` 是進入這個階段的時間（毫秒）。只有階段，不含思考內容。另有 `outcome`：上一輪沒正常寫完時，聊天頁在那一則底下畫的那張卡，`{kind, label, sub, actions}`；正常結束或生成中是 `null`。`kind` 是 `model-error`、`network-error`、`server-error`、`rate-limit`、`quota`（積分不足）、`filtered`、`length-cap`、`stopped`、`compact-retryable`、`outcome-unconfirmed`（結果還在路上，沒有按鍵，好了會自己出現）或 `interrupted`（Agent 這一輪還沒跑完）；`label`、`sub` 是那張卡上玩家語言的字；`actions` 是 `[{action, label}]`，`action` 只會是 `retry`、`continue`、`switch-model`、`model-settings`、`capacity`、`refresh`、`retry-stream-off`、`edit-message`、`switch-lane`、`resend-traditional`。後四個只出現在 `filtered` 卡上：`retry-stream-off` 先關閉這段對話的流式輸出再重試，`edit-message` 打開被擋下的那則訊息來修改（送出後取代它），`switch-lane` 打開模型選單並停在目前模型的其他線路，`resend-traditional` 把被擋下、含簡體字的那則訊息整句轉成繁體後直接取代它送出（同一則只給一次）。 |
| `sdk.generation.act(action)` | 按那張卡上的一顆鍵（`outcome.actions` 裡的 `action`），效果跟玩家點平台那張卡一樣：重試沿用同一句、不會多送一則。只能在玩家點擊的當下呼叫（否則 `UNAUTHORIZED`，不會詢問）；卡上沒有這顆鍵 `INVALID_ARGS`；生成中 `BUSY`；每分鐘 3 次。回傳 Promise。 |
| `sdk.archive.list()` / `save(title?)` / `fork(messageId)` / `open(id)` / `start(opening?)` / `rename(id, title)` / `remove(id)` | 平台的對話存檔（每張卡最多 20 段，含目前這段，跨裝置）。`open` 讀檔（原本的進度原樣留在清單裡）；`save` 把目前進度留一份並取名，回 `{id, current}`；`fork` 從某一則（氣泡的 `serverId`）另開一段；`start` 另開新檔（0＝主開場、1..＝替代開場）；`list` 回 `{items, count, limit}`，每列有 `id, title, isCurrent, messageCount, lastMessage, createTime, lastUpdateTime`。會改變存檔的操作請在玩家點擊當下呼叫，用卡片自己的確認畫面；不在點擊當下呼叫時，頁面會先問玩家。 |
| `sdk.on(event, handler)` | 訂閱事件。 |
| `sdk.debug.log(...args)` | 寫入除錯面板。從卡片頁的「試玩草稿」開啟對話後，在網址加上 `?sdkDebug=1` 可顯示面板；面板只在作者本人試玩時出現。 |

### 事件

| 事件 | 時機 |
|---|---|
| `ready` | 既有訊息全部掛載完成後觸發一次。 |
| `message:new` | 新訊息建立。 |
| `message:mount` | 訊息節點掛載到畫面。 |
| `message:stream` | 串流輸出更新。 |
| `message:done` | 訊息完成。 |
| `message:unmount` | 訊息節點移除。 |
| `input:change` | 輸入框內容變更。 |
| `conversation:switch` | 切換對話（讀檔、存檔、分叉、另開新檔之後）。載荷 `{ conversationId }`。 |
| `theme:change` | 深淺色切換。 |
| `back` | 玩家按下返回。 |
| `stage:close` | 平台關閉作者舞台（例如玩家按返回）；自己呼叫 `close()` 不會觸發。監聽這個事件的卡片，要自己在畫面上提供回到舞台的入口；沒有監聽時，玩家按返回離開 `full` 舞台後，平台會顯示回去的按鈕。 |
| `dispose` | 頁面即將卸載。 |
| `model:change` | 玩家換了模型，或下一輪的點數變了（上下文長度、思考深度）。載荷同 `sdk.model.get()`。 |
| `generation:phase` | 這一輪等待的階段變了。載荷是 `{phase, since}`；不補發，晚到的腳本請呼叫 `get()`。 |
| `generation:outcome` | 上一輪的結局變了（失敗卡出現、玩家重試後收掉）。載荷同 `sdk.generation.get().outcome`，可能是 `null`；不補發。 |

主線使用卡片工具時，伺服器受理後 `sdk.message.send()` 就會完成。請從 `message:done` 讀取這一輪的結果。模型線路暫時不可用時，事件會同時帶 `reasonCode: "service_unavailable"`、`reason: "interrupted"` 和 `toolCall: null`。一般中斷只帶 `reason: "interrupted"`，省略 `reasonCode`。事件的 `content` 可能為空。工具不受支援而改跑一般文字時，若同樣遇到線路不可用，事件會保留 `reason: "unsupported"`。兩種情況的處理方式見[卡片工具指南](https://github.com/hearthroom/cli/blob/main/docs/card-tools.md)。

強制工具回覆達到輸出上限時，`message:done` 和 `sdk.history.list({content:true})` 會帶 `reason: "interrupted"`、`reasonCode: "output_limit"` 與 `toolCall: null`。已產生的部分正文可從 `content` 取得。Context 工具回覆從 `sdk.context.run()` 讀取相同的兩個原因欄位，部分正文放在 `text`。確認工具結果有效後，才依它更新遊戲狀態。

卡片用 `sdk.context.run()` 呼叫 AI 時，頁面會顯示泡泡，標出進行中的次數。若出現的時機或次數會洩漏劇情（例如隱藏身分的夜晚），先確認 `sdk.capabilities().runningBubble` 為 true，再呼叫 `sdk.context.showRunning(false)` 隱藏；`showRunning(true)` 恢復顯示。重新載入後泡泡會再出現，所以卡片每次啟動都要重新宣告。隱藏時，請在畫面上放自己的停止按鈕，並在整個保密階段一直顯示。玩家仍可從「更多動作」選單的「卡片操作紀錄」停止呼叫；平台因呼叫太頻繁而暫停卡片（`PAUSED`）時，泡泡照樣出現。

### 執行規則

- 開頁時，每則既有訊息依序觸發 `message:new`、`message:mount`、`message:done`，最後觸發 `ready`。
- 在訊息掛載後才訂閱 `message:mount` 或 `message:done` 的處理函式，會收到已掛載訊息的補發。
- 事件處理函式內的 `document.querySelector` 只搜尋該則訊息；處理函式外為一般的 `document`。
- 腳本無法對外部網址發出請求。外部 `<script src="https://…">`、圖片與字型可正常載入。

### 錯誤碼

| 錯誤碼 | 說明 |
|---|---|
| `UNAUTHORIZED` | 玩家拒絕了需要確認的操作。 |
| `RATE_LIMITED` | 呼叫過於頻繁。 |
| `INVALID_ARGS` | 參數不合法。 |
| `HOST_DENIED` | 宿主頁拒絕此操作。 |
| `BUSY` | 正在生成中。 |
| `LIMIT_REACHED` | 對話存檔已滿；`err.data` 是 `{ count, limit }`，請玩家先刪一段。 |
| `NOT_SUPPORTED` | 目前環境不支援此功能。 |

## 從傳統頁遷移

傳統頁的規則直接套用在站台的聊天頁上，作者常用的選擇器為 `.mes`（訊息）、`.mes_text`（正文）、`.mes.Ai`／`.mes.User`（發言者）、`#msglistview`（列表）、`.chat-scope-box`（對話區）。這些選擇器在沙箱頁中同樣存在。

- 只使用樣式與文字取代的卡片不需修改。
- 以 `<img onerror="…">` 啟動腳本的做法在沙箱中可用；放在功能欄或開場白中的引擎片段都會被執行。
- 直接讀寫站台頁面其他區域的腳本，改用 `sdk`。
- `localStorage` 在沙箱中可用，但資料只存在卡片自己的來源下；需要跨裝置保留時改用 `sdk.save.*`。

## 匯入

| 來源 | 方式 |
|---|---|
| SillyTavern | 將 PNG 或 JSON 角色卡拖入「基本」分區。人設、開場白、世界書與正則腳本自動填入；PNG 內的立繪用作直式背景；另附主背景時優先採用主背景。 |
| 魅魔島（MMD）三件套 | 匯入規則檔（含開場白與 `chatVersion`）、世界書 JSON 與人設 TXT；缺檔時只更新有提供的欄位，保留已填草稿。標有 `chatVersion: 1` 自動選沙箱頁，舊版選傳統頁，並預設附帶「側邊自動留白（關閉）」規則。 |

匯入後在「對話測試」確認顯示無誤，再儲存並發布。

## 疑難排解

| 現象 | 處理 |
|---|---|
| 開卡後畫面空白十餘秒 | 首次載入沙箱頁的資源較慢，之後由快取加速。超過 20 秒仍空白時會出現提示，重新整理即可。 |
| 卡片的導覽或遮罩覆蓋畫面、無法捲動 | 這是卡片自帶的教學層，按它的「跳過」。 |
| 腳本沒有反應 | 從「試玩草稿」開啟對話，在網址加上 `?sdkDebug=1` 開啟除錯面板，檢視腳本錯誤與 `sdk.debug.log` 的輸出。 |
| 存檔失敗 | 確認 key 只含英數、`_`、`-`，所有 key 加總未超過 1 MB，且該卡的 key 數未達 10 個。 |
| 訊息兩側比預期窄，或側邊浮動鈕壓住文字 | 貼齊邊緣的裝飾元素被判為側邊欄時，在該元素加上 `--lt-dock: none`。若 MMD 匯入卡有左右浮動鈕卻壓到文字，到「正規表示式規則」停用「側邊自動留白（關閉）」，並將 `* { padding: 0 }` 限定在卡片自己的容器內。 |
| 選項框或面板往上疊蓋前文 | 本站不將 HTML 標籤之間的換行當成空行，原站用來抵銷空行的負邊距（如 `margin-top: -60px`）會直接撞進前段。移除負邊距，或在卡片外層容器加上 `white-space: pre-line`。 |
| 狀態欄在同場角色變多時退回原始文字 | 單條規則在同一則訊息替換出的總字數超過 256 KB（或原文長度的 4 倍）時會整條退回原文。將共用的 `<style>`、`<script>` 與外框拆成只載入一次的獨立規則，條目規則只替換資料。 |
| 面板底部按鈕被輸入列擋住，或滑動時跳回頂端 | 全螢幕面板請在「正規表示式規則」取消勾選「降低層級」。腳本檢查面板是否已掛載請寫 `!panel.isConnected`，不要比對 `parentNode !== document.body`；內層長清單需設定高度上限與 `overflow-y: auto`。 |
| 點擊卡片裡的連結後顯示拒絕連線 | 切換分頁或展開說明改用 `<button type="button">`；開啟外部網站請用帶 `target="_blank" rel="noopener noreferrer"` 的完整 `https://` 連結，不要呼叫 `window.open`。 |
| 繁體介面下腳本抓不到簡體欄位，或側邊按鈕消失 | 規則搜尋詞會自動匹配繁簡字形，但卡片自己的 `<script>` 讀畫面文字時需同時寫入繁簡字形（沙箱自繪文字可用 `sdk.text.convert`）。若搬卡後部分按鈕消失，移除腳本內檢查原站網址的條件即可。 |

## 分享圖片與文案

卡片腳本可以在玩家點擊按鈕後分享圖片與文案。HTTPS 卡片框架由宿主委派 `web-share` 與 `clipboard-write`：`navigator.share` 可接收預先準備的圖片 `File` 與文字；`navigator.clipboard.write` 搭配 `ClipboardItem` 可寫入 PNG，`navigator.clipboard.writeText` 可寫入文案。這些是瀏覽器能力，不是新增的 `sdk` 方法或 HTTP 端點。

請在點擊前準備好檔案，在點擊處理函式內直接呼叫，保留使用者啟動狀態。提供操作前先檢查 `navigator.share`、`navigator.canShare({ files: [file] })`、`navigator.clipboard.write` 與 `ClipboardItem`。支援情況取決於瀏覽器、作業系統、權限與接收 App，分享後不保證圖片和文字都保留。請捕捉拒絕與取消；不支援或被拒絕時提供下載圖片與可選取的文案，取消後不要自動重開分享面板。宿主不委派 `clipboard-read`。本機不透明來源的預覽仍可能拒絕呼叫，請在目標裝置的實際跨來源卡片上驗證。

## 帶情境的分享連結

卡片腳本可以產生一條帶情境碼的分享連結：朋友從這條連結開卡時，腳本讀得到同一個碼，卡片就能做出「你朋友選了這個，換你」。`sdk.share.link(code)`（一般卡為 `window.stage.share.link`）同步回傳這張卡的分享連結：卡片頁 `/cards/<number>`，帶著已登入玩家的推薦碼，給了情境碼就再加上 `?share=<code>`。請在點擊前產生連結，在點擊處理函式內交給 `navigator.share`。

朋友那一端以 `sdk.share.context` 讀回情境碼；沒有，或正在看自己過去的對話時是 `null`。情境碼只收 1–64 個英數字與 `.`、`_`、`-`，開頭須為英數字；不合規則時沙盒卡丟出 `SHARE_CONTEXT_INVALID`，一般卡得到 `null`。平台只負責送到：情境碼不會送進模型、不含玩家資料，而且任何人都能手打，請只接受卡片自己定義的碼。朋友是否已有存檔由卡片判斷（例如 `sdk.archive.list()`；遊客沒有存檔）。

`sdk.share.audience` 表示誰打得開這條連結：`author`（僅自己可見的卡，新朋友打不開）、`link` 或 `public`。平台開關關閉時 `sdk.share.enabled` 為 false，`context` 為 `null`，`link()` 回傳不帶情境的一般連結。`sdk.share.qr(text)` 回傳 `{ size, path }`（`size` × `size` 格的 SVG path），可畫進分享圖。推薦碼較晚取得時會觸發 `share:change`。作者可以用 `?mode=source&share=<code>` 在草稿上測試。


## 可靠的訊息歷史

頁級作者 API 提供沙盒卡的 `sdk.history` 與一般卡的 `stage.history`。先探測 `capabilities().available`；舊宿主與預覽可能不支援。`list({cursor,revision,content:true})` 只讀目前玩家、目前卡、目前會話；所有分頁必須沿用第一頁的 revision；累積每一頁，直到收到 `complete:true` 的最後一頁，才能採用整份清單。

每個項目都有 `replyTo: string | null`。`role: 'ai'` 時，它是觸發這則回覆的玩家訊息之不透明 `id`，與這份 history 使用同一組 ID，目標可能在另一頁。玩家訊息、開場白與無法核實對應的回覆填 `null`；舊資料或從分叉複製的訊息可能沒有可核實關聯，舊宿主也可能省略欄位。這些情況都當未知，不要靠相鄰順序猜。

重新生成會建立新的玩家與 AI 訊息 ID，新回覆指向新的玩家 ID。手動編輯 AI 回覆保留它的 ID 與 `replyTo`。退回會移除捨棄的訊息；玩家訊息被刪除而 AI 回覆仍保留時，該回覆的 `replyTo` 變成 `null`。一般接續原回覆的續寫（`contine`／`continue_response`）仍不支援；繼續已保存的 Agent 準備進度會沿用原玩家訊息 ID。

`onChange` 的每個項目都有 `{op, id, replyTo}`（也可能有 `replacementId`）。`add`／`update` 的 `replyTo` 是讀取變更時可核實的關聯，不是事件舊 revision 的快照；`remove` 一律是 `null`。事件用來使衍生狀態失效；即使只收到玩家訊息的刪除，也要重新讀完整清單，因為 AI 回覆的關聯可能一併變成未知。

`onChange(callback)` 回取消訂閱函式，從未 mount 或已 hollow 的訊息真刪除仍有變更，viewport unmount 不算刪除。收到第一包事件時，先將衍生狀態標為待確認，重新取得完整清單後再計算。舊游標、reset 或 unavailable 代表未知，不是空歷史。

可選正文只有已終止的可見原文，不含 thinking、生成中文字或 moderation 隱藏內容；`item.complete` 不把部分／失敗回覆當成功。revision 與不透明 ID 不是玩家身分。

其他裝置在前景每 15 秒與回前景時檢查；離開卡片時取消訂閱。

## 投票、共鬥計數與分享回流

在 `rules.json` 的 `sharedState` 宣告的投票與計數器，由所有玩這張卡的人共用。`sdk.shared`（一般卡為 `window.stage.shared`）提供讀寫：

- `read(keys)` 收一個 key 或最多 16 個，回傳 `{ [key]: { kind: 'poll', counts, total, mine? } | { kind: 'counter', total, mine?, goal?, reachedAt?, previous? } }`。沒宣告的 key 不在結果裡；`mine` 是玩家自己投的選項或貢獻，遊客沒有；`previous` 是上一期的總數。
- `vote(key, option)` 回傳 `{ mine }`。同一題每人每天最多投或改 10 次，第一次投票也算；投回同一個選項不算。
- `add(key, delta)` 加上 1 到該計數器 `maxStep` 之間的整數，回傳 `{ total, mine, reachedAt }`。
- `leaderboard(key, { limit })` 回傳 `{ items: [{ rank, name, value }], mine? }`：這一期貢獻最多的玩家（預設 10 名，最多 50 名），以公開暱稱顯示，不列出測試帳號。計數器的 `total`、`mine` 和排行榜，每一期都重新開始。

所有人都能讀；寫入需要已登入、而且玩過這張卡的玩家（開過一段對話即可）。數字不會主動推給卡片，請自行重讀，間隔至少 10 秒。作者可以在自己任何一張卡上試，包括全新的私卡和 CLI 推的試玩卡；作者的數字跟玩家的分開。

分享回流建立在分享連結上。`sdk.share.tallyLink(code, pollKey)` 為宣告了 `share: true` 的投票產生帶平台短碼（`?share=~XXXXXXXX`）的連結。這是非同步呼叫，請在點擊前準備好；同一組情境碼與投票會拿回同一條連結，每位玩家每天最多 20 條，連結 90 天內有效。朋友開啟後，`sdk.share.context` 是情境碼，`sdk.share.poll` 是可以回答的題目 `{ key, options }`（沒有時為 `null`），以 `sdk.share.respond(option)` 回答。這些回答每條連結各記一份，跟這題本身的投票分開。分享者用 `sdk.share.results()` 讀自己發出的連結，每筆是 `{ context, pollKey, total, counts, updatedAt }`：`total` 即時更新，`counts` 要有 3 位朋友回答才出現，每天更新一次。卡片不會知道誰分享、誰回答。卡片可以依這些數字解鎖卡內內容，但不會因此發放平台積分。

兩種頁面使用同一組錯誤碼：`SHARED_DISABLED`（平台或作者已暫停）、`NOT_DECLARED`、`OPTION_INVALID`、`NOT_ELIGIBLE`（還沒玩過，或回答自己的連結）、`UNAUTHORIZED`（未登入）、`RATE_LIMITED`（稍後再試）、`LIMIT_REACHED`（`err.data.reason` 為 `goal` 或 `limit`）、`HOST_DENIED`（舊版遊玩頁；看過去的對話或審核試玩時只能讀；從沒送審、也沒設過能見度的卡，例如試玩卡，不能用 `tallyLink` 產生回流連結，因為別人打不開）。作者試玩（`?mode=source`）與測試帳號各有自己的一份數字，不混進玩家的；可以在編輯頁的「玩家投票與計數」或用 `hearthroom card state` 查看、暫停與歸零。
