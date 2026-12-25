# 樣式與顏色

卡片的樣式寫在哪裡、哪一個優先，以及改變泡泡、輸入框和背景的變數。

卡片用 CSS 改變聊天頁的外觀。大部分卡片只需要下面八個變數。

## 卡片樣式 {#card-css}

卡片樣式寫在 `card.css`，或編輯器的「卡片樣式」。檔案裡只有 CSS，不加 `<style>` 標籤，最大 512 KiB。

```css
.canvas-root {
  --lt-canvas-bg: #121b28;
  --lt-canvas-bubble-ai-bg: #243447;
  --lt-canvas-bubble-user-bg: #37465b;
  --lt-canvas-bubble-fg: #f2f2f5;
  --lt-canvas-composer-field-bg: #1e2938;
  --lt-canvas-send-bg: #355a7c;
  --lt-canvas-accent: #8fc9ff;
  --lt-canvas-font: system-ui, sans-serif;
}
```

| 變數 | 改變的部分 |
|---|---|
| `--lt-canvas-bg` | 對話的背景，沒有顯示背景圖時 |
| `--lt-canvas-bubble-ai-bg` | AI 訊息的泡泡 |
| `--lt-canvas-bubble-user-bg` | 玩家訊息的泡泡 |
| `--lt-canvas-bubble-fg` | 兩種泡泡裡的文字 |
| `--lt-canvas-composer-field-bg` | 輸入框 |
| `--lt-canvas-send-bg` | 送出鍵，可以送出訊息時 |
| `--lt-canvas-accent` | 標記和選取的項目 |
| `--lt-canvas-font` | 頁面的字型 |

這些變數在傳統聊天頁也有效。必須寫在 `.canvas-root`。

## 哪一個樣式優先 {#order}

從弱到強：

1. 平台的樣式
2. 卡片樣式
3. [顯示規則](rules.md)裡的樣式

後面的一組一定優先，不論選擇器怎麼寫。所以卡片不需要 `!important`；寫在卡片樣式裡時會被移除。

同一組裡面依照 CSS 原本的規則。

## 改變其中一個部分 {#parts}

沒有變數的部分，用 [`data-chat` 的名稱](layout.md#nodes)尋找：

```css
[data-chat="message"][data-from="ai"] [data-chat="message-body"] {
  border-left: 3px solid #8fc9ff;
}
[data-chat="header"] {
  letter-spacing: 1px;
}
```

## 深色與淺色 {#theme}

格式是 [`tavern` 或 `fengyue`](card-formats.md#formats) 的卡片跟著玩家的設定，其他卡片一律是深色。頁面的 `data-theme` 屬性說明目前是哪一種：

```css
[data-chat="root"][data-theme="dark"] { --my-paper: #121b28; --my-ink: #f2f2f5; }
[data-chat="root"][data-theme="light"] { --my-paper: #f4efe6; --my-ink: #2b2118; }
.canvas-root {
  --lt-canvas-bg: var(--my-paper);
  --lt-canvas-bubble-ai-bg: var(--my-paper);
  --lt-canvas-bubble-user-bg: var(--my-paper);
  --lt-canvas-bubble-fg: var(--my-ink);
}
```

`--my-` 開頭的變數是卡片自己取的名稱。`--lt-canvas-` 開頭的變數必須單獨寫在 `.canvas-root`：加上 `[data-theme="light"]` 之類的條件時，頁面會繼續使用原本的值。

用自己的顏色畫畫面的腳本，要在 `theme:change` 時重新畫。

## 手機與桌機 {#size}

`--rpx` 是會隨頁面寬度改變的長度，等於頁面寬度的 1/750；頁面寬度在 961 像素以上時，固定是半個像素。`calc(750 * var(--rpx))` 是手機的整個寬度。

```css
.card-panel {
  width: calc(690 * var(--rpx));
  font-size: 15px;
}
@media (min-width: 961px) {
  .card-panel { width: 420px; }
}
```

`card-panel` 代表卡片自己的元素。字級要用 `px`，小手機上才看得清楚。

## 給自己元素用的顏色 {#chat-vars}

以下變數在深色和淺色頁面各有一個值。卡片的元素使用它們，兩種頁面都適合：

```js
const note = document.createElement('p')
note.textContent = '潮水正在上漲。'
note.style.cssText = 'padding: 12px; border-radius: 8px; background: var(--chat-surface); color: var(--chat-text); border: 1px solid var(--chat-border)'
sdk.stage.el().append(note)
sdk.stage.open('content')
```

其中一些也會改變平台部分的顏色，表裡會註明。泡泡和輸入區只使用前面 `--lt-canvas-` 開頭的變數。卡片要在 `[data-chat="root"]` 改變這些值。

| 名稱 | 說明 |
|---|---|
| `--chat-bg` | 背景。作者舞台也使用。 |
| `--chat-surface` | 面板。[狀態面板和選項按鈕](rules.md#blocks)也使用。 |
| `--chat-text` | 文字。狀態面板和選項按鈕也使用。 |
| `--chat-text-muted` | 次要文字。狀態面板的項目名稱也使用。 |
| `--chat-border` | 線條。狀態面板和選項按鈕也使用。 |
| `--chat-accent` | 強調色。狀態面板的進度條和對話框的確認按鈕也使用。 |
| `--chat-bubble-user-bg` | 預設值和 `--chat-bg` 相同。平台的泡泡不使用它。 |
| `--chat-bubble-ai-bg` | 預設值和 `--chat-bg` 相同。平台的泡泡不使用它。 |
| `--chat-bubble-text` | 預設值和 `--chat-text` 相同。平台的泡泡不使用它。 |
| `--chat-share-pick-bg` | 選取的項目。 |
| `--chat-composer-bg` | 輸入區的背景。 |
| `--chat-composer-text` | 輸入區的文字。 |
| `--chat-shortcut-bg` | 快捷按鈕。 |
| `--chat-shortcut-text` | 快捷按鈕的文字。 |
| `--chat-input-bg` | 輸入框。 |
| `--chat-input-text` | 輸入框的文字。 |
| `--chat-input-placeholder` | 空白輸入框的提示文字。 |
| `--chat-input-border` | 輸入框的邊線。 |
| `--chat-modal-bg` | 對話框。平台在送出訊息前詢問的對話框也使用。 |
| `--chat-modal-surface` | 對話框裡的面板。狀態面板的標籤也使用。 |
| `--chat-modal-text` | 對話框的文字，平台的對話框也使用。 |
| `--chat-modal-muted` | 對話框的次要文字，平台的對話框也使用。 |
| `--chat-modal-accent` | 對話框的強調色。 |
| `--chat-modal-input-bg` | 對話框裡的輸入框。 |
| `--chat-modal-input-text` | 對話框裡輸入框的文字。 |
| `--chat-modal-cancel-bg` | 取消按鈕。 |
| `--chat-modal-btn-bg` | 對話框的按鈕，平台的對話框也使用。 |
| `--chat-modal-btn-border` | 對話框按鈕的邊線，平台的對話框也使用。 |
| `--chat-more-item-bg` | 選單的項目。和 `--chat-modal-surface` 相同。 |
| `--chat-viewport-height` | 頁面的高度，單位是 `px`。由平台設定，卡片不得修改。 |

## 常見錯誤 {#mistakes}

- **改 `--chat-bubble-ai-bg`，想改變泡泡的顏色。** 泡泡不使用這個變數。要改 `--lt-canvas-bubble-ai-bg`。
- **把變數寫在 `:root`。** 頁面在更裡層設定了自己的值。要寫在 `.canvas-root` 或 `[data-chat="root"]`。
- **只改背景。** 文字可能會看不清楚。文字顏色要一起設定，淺色頁面也要看過。
- **用 `*` 改變所有元素。** 平台的按鈕也會跟著改變。要指定元素。

## 參考 {#reference}

### `theme:change` {#theme:change}

#### 名稱

`theme:change` — 頁面在深色與淺色之間切換了

#### 語法

```ts
sdk.on('theme:change', () => void)
```

#### 說明

玩家改變設定之後發出。這時頁面的 `data-theme` 已經是新的值。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 一律是深色的卡片不會收到這個事件。
- 頁面打開時不會發出。第一次要在腳本裡讀取 `data-theme`。

#### 範例

```js
const page = document.querySelector('[data-chat="root"]')
const draw = () => {
  sdk.stage.el().textContent = page.dataset.theme === 'light' ? '白天' : '夜晚'
}
draw()
sdk.stage.open('content')
sdk.on('theme:change', draw)
```

#### 另見

[深色與淺色](#theme)、[有哪些格式](card-formats.md#formats)
