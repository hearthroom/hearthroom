# 開始

卡片可以為聊天頁加上什麼、第一張有畫面和存檔的卡片，以及接下來讀哪一頁。

舞台是玩家和卡片對話的頁面。卡片可以改變它：顏色、回覆的樣子、按鈕，以及卡片自己的整個畫面。做法是使用 HTML、CSS 和 JavaScript。

## 各部分寫在哪裡 {#parts}

| 部分 | 檔案 | 編輯器裡的位置 | 說明 |
|---|---|---|---|
| 顏色與外觀 | `card.css` | 卡片樣式 | [樣式與顏色](styles.md) |
| 把 AI 寫的文字變成面板和按鈕 | `rules.json` | 顯示規則 | [顯示規則](rules.md) |
| 行為 | 顯示規則裡的 `<script>` | 顯示規則 | [腳本](scripts.md) |
| 一直看得到的按鈕 | `rules.json` 的 `mountTrigger` | 功能欄 | [功能欄](rules.md#function-bar) |
| 第一則訊息之前的頁面 | `opening.html` | 開場網頁 | [開場網頁與開場選項](opening.md) |

這些檔案屬於卡片資料夾，由[命令列工具](https://cli.hearthroom.club)讀寫。網頁上的編輯器修改的是同一份內容。

## 第一張卡片 {#first-card}

這張卡片在頂端的列有一個按鈕，按下後打開一個畫面，玩家可以收集金幣。重新載入或換一台裝置之後，金幣仍然在。

1. 建立卡片，寫好人設和開場白。
2. 新增一條顯示規則，尋找的文字是 `[coins-script]`，內容如下：

```html
<script>
sdk.on('ready', () => {
  let coins
  try {
    coins = sdk.save.get('coins') ?? 0
  } catch (error) {
    return sdk.debug.log('這個頁面沒有存檔：', error.code)
  }

  document.getElementById('open-coins')?.remove()
  const open = document.createElement('button')
  open.id = 'open-coins'
  open.textContent = '金幣'
  open.onclick = () => { draw(); sdk.stage.open('content') }
  document.querySelector('[data-slot="header-extra"]').append(open)

  const draw = () => {
    sdk.stage.el().innerHTML = `
      <h2>${coins} 枚金幣</h2>
      <button id="collect">收集一枚</button>
      <button id="tell">告訴角色</button>
      <button id="close">關閉</button>
    `
    document.getElementById('collect').onclick = async () => {
      coins += 1
      draw()
      try {
        await sdk.save.set('coins', coins)
      } catch (error) {
        coins -= 1
        draw()
        sdk.debug.log('沒有存成：', error.code)
      }
    }
    document.getElementById('tell').onclick = () => {
      sdk.stage.close()
      sdk.message.send(`我拿出 ${coins} 枚金幣。`).catch((error) => sdk.debug.log('沒有送出：', error.code))
    }
    document.getElementById('close').onclick = () => sdk.stage.close()
  }
})
</script>
```

3. 儲存卡片，用「試玩草稿」打開。

使用卡片資料夾時，同一條規則寫在 `rules.json`。`replace` 是一段 JSON 文字，換行寫成 `\n`：

```json
{
  "pageMode": "sandbox",
  "rules": [
    {
      "name": "coins",
      "find": "[coins-script]",
      "replace": "<script>\nsdk.on('ready', () => sdk.debug.log('Card started'))\n</script>"
    }
  ]
}
```

樣式寫在同一個資料夾的 `card.css`。人設與其他檔案見[卡片資料夾說明](https://cli.hearthroom.club/guides/card-folder/)。

這段腳本用[固定的名稱](layout.md#nodes)找到頁面上的位置，在[作者舞台](layout.md#stage)畫出畫面，用 [`sdk.save`](saves.md) 保留數值，用 [`sdk.message.send`](messages.md) 替玩家說話。

## 依照要做的事找頁面 {#tasks}

| 要做的事 | 頁面 |
|---|---|
| 保留進度 | [存檔與暫存](saves.md) |
| 讓 AI 改變金錢、地點或好感 | [卡片數值](state.md) |
| 讓 AI 依固定的欄位回答 | [卡片工具](tools.md) |
| 讓幾個角色各自思考 | [一張卡裡有多個 AI](contexts.md) |
| 顯示卡片自己的畫面 | [作者舞台](layout.md#stage) |
| 讀取之前說過的話 | [對話歷史](history.md) |
| 顯示 AI 正在做什麼，或回覆為什麼失敗 | [模型與回覆狀態](generation.md) |
| 讓玩家保留幾段故事 | [對話存檔](archives.md) |
| 讓朋友回答、投票或比賽 | [分享連結](share.md)、[投票、計數與排行](shared.md) |

## 兩種聊天頁 {#page-kinds}

在編輯器建立的卡片使用沙箱頁。自己寫 `rules.json` 時，要設定 `"pageMode": "sandbox"`。這個欄位就是編輯器的「聊天頁」，決定卡片使用哪一種頁面：

| `pageMode` | 頁面 |
|---|---|
| `sandbox` | 這份文檔說明的頁面。 |
| `classic`，或沒有值 | 較早的頁面。那裡沒有這份文檔的 `sdk` 和 `data-chat` 名稱。 |
| `immersive` | 較早的值，新卡片不使用。 |

傳統頁的腳本可以使用下列功能，和 `sdk` 的同名功能相同：

| 傳統頁 | 說明 |
|---|---|
| `window.stage.share`、`window.stage.shared` | [分享連結](share.md)、[投票、計數與排行](shared.md) |
| `window.stage.history` | [對話歷史](history.md) |
| `window.stage.workshop` | [擴充](workshop.md) |
| `window.stage.state.get`、`window.stage.state.of` | [卡片數值](state.md) |
| `window.stage.archive.start` | [對話存檔](archives.md) |

在 `sdk.share.link` 會丟出錯誤的情形下，`window.stage.share.link` 傳回 `null`。

## 常見錯誤 {#mistakes}

- **出現 `sdk is not defined`。** 卡片使用傳統頁，或腳本寫在[開場網頁](opening.md)裡。
- **用預覽檢查存檔和 AI 呼叫。** 編輯器的預覽沒有提供每一項功能。要用「試玩草稿」測試。
- **一次寫完全部。** 從上面的範例開始，一次改一個地方，並查看[除錯面板](scripts.md#debug)。
