# 限制總表

全部的大小和數量上限。

## 功能 {#functions}

| 名稱 | 限制 |
|---|---|
| [`sdk.archive.fork`](archives.md#sdk.archive.fork) | 60 秒內最多 10 次，`sdk.archive` 全部會改變內容的方法合併計算。平台拒絕的變更也計入。 |
| [`sdk.archive.open`](archives.md#sdk.archive.open) | 60 秒內最多 10 次，`sdk.archive` 全部會改變內容的方法合併計算。平台拒絕的變更也計入。 |
| [`sdk.archive.remove`](archives.md#sdk.archive.remove) | 60 秒內最多 10 次，`sdk.archive` 全部會改變內容的方法合併計算。平台拒絕的變更也計入。 |
| [`sdk.archive.rename`](archives.md#sdk.archive.rename) | 60 秒內最多 10 次，`sdk.archive` 全部會改變內容的方法合併計算。平台拒絕的變更也計入。 |
| [`sdk.archive.save`](archives.md#sdk.archive.save) | 60 秒內最多 10 次，`sdk.archive` 全部會改變內容的方法合併計算。平台拒絕的變更也計入。 |
| [`sdk.archive.start`](archives.md#sdk.archive.start) | 60 秒內最多 10 次，`sdk.archive` 全部會改變內容的方法合併計算。平台拒絕的變更也計入。 |
| [`sdk.batch.open`](context-models.md#sdk.batch.open) | 每位玩家一分鐘內的估價與新批次合計 60 次。 |
| [`sdk.cache.set`](saves.md#sdk.cache.set) | 所有值加起來最多 1 MiB，計算方式和 `sdk.save.set` 相同。key 的數量不限。 |
| [`sdk.channel.append`](channel.md#sdk.channel.append) | 每次呼叫 64 個事件。 |
| [`sdk.channel.append`](channel.md#sdk.channel.append) | 一條事件流 20,000 個事件。 |
| [`sdk.channel.checkpoint`](channel.md#sdk.channel.checkpoint) | 每條事件流 16 個存檔點。 |
| [`sdk.context.quote`](context-models.md#sdk.context.quote) | 每位玩家一分鐘內的估價與新批次合計 60 次。 |
| [`sdk.context.quoteMany`](context-models.md#sdk.context.quoteMany) | 每次最多 16 項、2 MiB。每一項都計入一分鐘 60 次。 |
| [`sdk.context.run`](contexts.md#sdk.context.run) | `vars`：寫成 JSON 最多 64 KiB，並受宣告裡的 `input.maxBytes` 限制，沒有寫時是 16 KiB。 |
| [`sdk.context.run`](contexts.md#sdk.context.run) | 一段對話最多同時執行 16 個呼叫，每個實例一個。 |
| [`sdk.context.run`](contexts.md#sdk.context.run) | 一段對話最多 256 個實例，每份宣告 64 個。 |
| [`sdk.generation.act`](generation.md#sdk.generation.act) | 60 秒內最多 3 次。 |
| [`sdk.history.list`](history.md#sdk.history.list) | 一頁最多 200 則訊息。使用 `content: true` 時，文字最多 512 KiB，所以一頁可能少於 `limit`。 |
| [`sdk.history.list`](history.md#sdk.history.list) | 同時最多讀取 2 次。 |
| [`sdk.history.onChange`](history.md#sdk.history.onChange) | 同時最多 64 個函式。 |
| [`sdk.message.edit`](messages.md#sdk.message.edit) | 60 秒內最多 10 次。 |
| [`sdk.message.send`](messages.md#sdk.message.send) | 60 秒內，點擊送出最多 3 則，其他時候最多 3 則。 |
| [`sdk.save.set`](saves.md#sdk.save.set) | 每張卡、每位玩家最多 10 個 key。 |
| [`sdk.save.set`](saves.md#sdk.save.set) | 所有值加起來最多 1 MiB，單一值可以用滿。大小是 `JSON.stringify(value)` 的 UTF-8 位元組數。 |
| [`sdk.save.set`](saves.md#sdk.save.set) | 同一個頁面任何 60 秒內最多 60 次，所有 key 合計。送出後才失敗的也算一次；以 `INVALID_ARGS` 拒絕的不算。 |
| [`sdk.share.respond`](share.md#sdk.share.respond) | 每條連結每天最多改變 10 次。 |
| [`sdk.share.respond`](share.md#sdk.share.respond) | 每位玩家每分鐘最多寫入 30 次。全部卡片的投票、計數、新分享連結和回答合併計算。 |
| [`sdk.share.tallyLink`](share.md#sdk.share.tallyLink) | 每位玩家在 24 小時內，每張卡最多 20 條新連結。 |
| [`sdk.share.tallyLink`](share.md#sdk.share.tallyLink) | 每位玩家每分鐘最多寫入 30 次。全部卡片的投票、計數、新分享連結和回答合併計算。 |
| [`sdk.shared.add`](shared.md#sdk.shared.add) | 每位玩家每分鐘最多寫入 30 次。全部卡片的投票、計數、新分享連結和回答合併計算。 |
| [`sdk.shared.vote`](shared.md#sdk.shared.vote) | 每位玩家在每個投票裡，每天最多 10 次。選擇相同的選項不計算。 |
| [`sdk.shared.vote`](shared.md#sdk.shared.vote) | 每位玩家每分鐘最多寫入 30 次。全部卡片的投票、計數、新分享連結和回答合併計算。 |
| [`sdk.state.set`](state.md#sdk.state.set) | `patch`：寫成 JSON 最多 16 KiB。 |
| [`sdk.workshop.packs.apply`](workshop.md#sdk.workshop.packs.apply) | 一次 1 到 10000 項改變。 |

## 卡片的檔案 {#files}

| 部分 | 上限 |
|---|---|
| `card.css` | 512 KiB |
| `opening.html` | 100 MB |
| 擴充的開場網頁 | 512 KiB |
| 一條顯示規則，尋找的文字和內容合計 | 512 KiB |
| 全部的顯示規則合計 | 32 MiB |
| `rules.json` 的 `sharedState` | 16 個投票和 16 個計數器。參見[投票、計數與排行](shared.md#declare)。 |

大小以 UTF-8 的位元組計算，一個中文字是 3 個位元組。
