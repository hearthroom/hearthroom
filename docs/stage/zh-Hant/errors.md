# 錯誤代碼

`sdk` 可能傳回的每一個 `error.code`、它的意思，以及哪些值得再試一次。

`sdk` 的呼叫失敗時，錯誤的 `name` 是 `SdkError`，並有以下欄位：

| 欄位 | 說明 |
|---|---|
| `code` | 下面的其中一個代碼。程式只能依這個欄位判斷。 |
| `message` | 只供除錯的文字。文字未保證，隨時可能改變。 |
| `data` | 部分代碼附帶的補充資料，可能沒有。 |

同步的方法會直接丟出錯誤；非同步的方法傳回 Promise，並以這個錯誤拒絕。每個條目會列出適用的原因。

## 處理錯誤 {#handle}

```js
async function load() {
  try {
    return await sdk.archive.list()
  } catch (error) {
    if (error.code === 'NETWORK') return null
    if (error.code === 'HOST_DENIED') return { items: [] }
    throw error
  }
}

load()
  .then((list) => sdk.debug.log(list ? list.items.length : '稍後再試'))
  .catch((error) => sdk.debug.log('被拒絕：', error.code))
```

同一個代碼可能有幾種原因。需要分辨時，要在呼叫之前檢查，例如存檔之前先讀 `sdk.save.limits()` 和 `sdk.save.keys()`，而不是事後讀 `error.message`。

## 代碼 {#codes}

| 名稱 | 說明 |
|---|---|
| `BATCH_CLOSED` | 批次已經關閉、過期或不存在。要打開新的批次。 |
| `BUSY` | 有別的動作還在進行，結束之後可以再試。 |
| `CHARGE_LIMIT` | 估價高於卡片允許一次呼叫使用的積分。 |
| `CONFLICT` | `idempotencyKey` 之前用在不同的值，或擴充的分組在讀取之後改變了。要使用新的 key，或重新讀取。 |
| `CONTEXT_UNAVAILABLE` | 這裡沒有這個 context、呼叫、存檔點或對話，或它不能使用。 |
| `HISTORY_CURSOR_INVALID` | `sdk.history` 的參數不合規則。不帶 cursor 重新開始。 |
| `HISTORY_LIMIT` | `limit` 超出範圍，或同時讀取、登記的處理函式太多。 |
| `HISTORY_STALE` | 讀取途中對話改變了。從第一頁重新開始。 |
| `HISTORY_UNAVAILABLE` | 這裡不能讀取對話，或玩家換到另一段對話。 |
| `HOST_DENIED` | 這個頁面不提供這項功能，或目前的狀態不允許。狀態改變之後再試才有用，例如玩家登入之後。 |
| `INSUFFICIENT` | 玩家或批次的積分不足。 |
| `INVALID_ARGS` | 參數不合規則，卡片必須修正。 |
| `LIMIT_REACHED` | 數量或大小已經到達上限。`error.data` 可能附有 `count` 與 `limit`，或 `reason`。 |
| `MODEL_UNSUPPORTED` | 選擇的模型做不到這個 context 需要的事。請玩家換一個模型。 |
| `NETWORK` | 請求失敗，或無法得知結果。可以再試一次；方法有 `idempotencyKey` 時要用同一個 key。重複儲存同一個值沒有影響。 |
| `NOT_DECLARED` | 卡片沒有宣告這個共用的 key。 |
| `NOT_ELIGIBLE` | 玩家不能參加，例如還沒有玩過這張卡。 |
| `NOT_SUPPORTED` | 這個頁面沒有這項功能。要先檢查 `sdk.capabilities()`。 |
| `OPTION_INVALID` | 選項不在宣告的選項裡。 |
| `OUTDATED` | 內容已經在別處改變，沒有寫入。 |
| `PAUSED` | 卡片長時間呼叫得太頻繁。等 `error.data.retryAfter` 秒。 |
| `RATE_LIMITED` | 短時間內呼叫太多次。有 `error.data.retryAfter` 時，等那個秒數。 |
| `SHARED_DISABLED` | 作者或平台關閉了這張卡的共用資料。 |
| `SHARE_CONTEXT_INVALID` | 分享碼不合規則。 |
| `UNAUTHORIZED` | 不是在玩家點擊時呼叫、玩家拒絕，或玩家沒有登入。 |
| `UNKNOWN_CAPABILITY` | 頁面不認得這個請求，因為頁面比卡片需要的版本舊。 |
