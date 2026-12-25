# 投票、計數與排行

一張卡的全部玩家共用的數字，例如投票、共同的目標或排行榜。

[`sdk.save`](saves.md) 的數值屬於一位玩家。`sdk.shared` 處理全部玩家合計的數字：投票，或附有排行榜的計數器。

## 宣告 {#declare}

`rules.json` 的 `sharedState` 列出每一個投票和計數器：

```json
{
  "sharedState": {
    "polls": { "p1-4": { "options": ["north", "south"], "share": true } },
    "counters": { "boss": { "goal": 100000, "maxStep": 50, "perMember": 500, "period": "week" } }
  }
}
```

| 欄位 | 說明 |
|---|---|
| `options` | 2 到 12 個選項 |
| `share` | `true` 時，這個投票也可以用在[分享連結](share.md#answers) |
| `goal` | 計數器到這個數字為止，可以省略 |
| `maxStep` | 一次呼叫最多加多少，1 到 1000 |
| `perMember` | 一位玩家在一個週期內最多加多少 |
| `period` | `none`、`day` 或 `week`。每個週期重新計算，以 UTC+8 的時間為準 |

一張卡最多 16 個投票和 16 個計數器。名稱和選項有 1 到 64 個字元，可以使用英文字母、數字、`.`、`_` 和 `-`，第一個必須是字母或數字。

## 投票與共同的目標 {#example}

```js
const stage = sdk.stage.el()
const draw = async () => {
  const { 'p1-4': poll, boss } = await sdk.shared.read(['p1-4', 'boss'])
  stage.textContent = `北 ${poll?.counts.north ?? 0}，南 ${poll?.counts.south ?? 0}。傷害：${boss?.total ?? 0}`
  const button = (label, act) => {
    const b = document.createElement('button')
    b.textContent = label
    b.onclick = () => act().then(draw).catch(failed)
    stage.append(b)
  }
  button('往北走', () => sdk.shared.vote('p1-4', 'north'))
  button('攻擊巨龍', () => sdk.shared.add('boss', 5))
}
const failed = (error) => {
  const words = { UNAUTHORIZED: '登入後才能參加。', LIMIT_REACHED: '目前能做的都做完了。', NOT_ELIGIBLE: '請先玩一下。' }
  stage.textContent = words[error.code] ?? '沒有成功。'
  sdk.debug.log('沒有完成：', error.code)
}
draw().catch(failed)
sdk.stage.open('content')
```

- 每個人都可以讀取。寫入時，玩家必須已經登入，並且和這張卡開始過對話。
- 其他人改變數字時，頁面不會通知。需要時再讀取一次，最多每 10 秒一次。
- AI 看不到這些數字。需要讓 AI 知道時，要送出訊息。
- 作者可以用草稿測試全部的功能。這些數字和玩家的分開計算。

## 常見錯誤 {#mistakes}

- **每次點擊都加一次。** 要累積點擊，再一次加上，最多 `maxStep`。
- **用計數器保留一位玩家的進度。** 要使用 `sdk.save`。
- **讀取沒有宣告的 key。** `sdk.shared.read` 會略過它，不會出錯。

## 參考 {#reference}

### `sdk.shared.read` {#sdk.shared.read}

#### 名稱

`sdk.shared.read` — 讀取投票和計數器

#### 語法

```ts
sdk.shared.read(keys: string | string[]): Promise<Record<string, SharedItem>>
```

#### 說明

傳回目前的數字。

#### 參數

- `keys` (`string | string[]`)：一個名稱，或有 1 到 16 個名稱的陣列。

#### 回傳值

Promise，完成時得到物件，每個已宣告的名稱各有一項。`kind` 是 `poll` 時，有 `counts`（各選項的票數）、`total` 和 `mine`（這位玩家的票）。`kind` 是 `counter` 時，有 `total`、`mine`（這位玩家加了多少）、`goal`、`reachedAt`（達成目標的時間，毫秒，或 `null`）和 `previous`（上一個週期的合計）。玩家沒有登入時沒有 `mine`；計數器沒有設定時，沒有 `goal`、`reachedAt` 和 `previous`。

#### 錯誤

- `HOST_DENIED`：這個頁面不提供共用資料。
- `INVALID_ARGS`：`keys` 是空的、格式不對或名稱太多。
- `NETWORK`：請求失敗。
- `RATE_LIMITED`：短時間內請求太多次。
- `SHARED_DISABLED`：作者或平台暫停了共用資料。

#### 版本

- 2026-10-25 起提供。

能執行卡片腳本的頁面都有。

#### 範例

```js
sdk.shared.read('boss')
  .then(({ boss }) => sdk.debug.log(boss?.total))
  .catch((error) => sdk.debug.log('沒有讀到：', error.code))
```

#### 另見

[宣告](#declare)、[`sdk.shared.leaderboard`](#sdk.shared.leaderboard)

### `sdk.shared.vote` {#sdk.shared.vote}

#### 名稱

`sdk.shared.vote` — 投票

#### 語法

```ts
sdk.shared.vote(key: string, option: string): Promise<{ mine: string }>
```

#### 說明

每位玩家在一個投票裡有一票。再呼叫一次會改變選擇。

#### 參數

- `key` (`string`)：投票的名稱。
- `option` (`string`)：其中一個選項。

#### 回傳值

Promise，完成時得到物件。

- `mine`：這位玩家的票。

#### 錯誤

- `HOST_DENIED`：這個頁面不提供共用資料，或玩家正在閱讀舊的對話。
- `INVALID_ARGS`：參數不是字串。
- `LIMIT_REACHED`：玩家今天在這個投票裡已經投了 10 次。
- `NETWORK`：請求失敗。
- `NOT_DECLARED`：卡片沒有這個投票。
- `NOT_ELIGIBLE`：玩家還沒有玩過這張卡。
- `OPTION_INVALID`：投票沒有這個選項。
- `RATE_LIMITED`：短時間內請求太多次。
- `SHARED_DISABLED`：作者或平台暫停了共用資料。
- `UNAUTHORIZED`：玩家沒有登入。

#### 限制

- 每位玩家在每個投票裡，每天最多 10 次。選擇相同的選項不計算。
- 每位玩家每分鐘最多寫入 30 次。全部卡片的投票、計數、新分享連結和回答合併計算。

#### 版本

- 2026-10-25 起提供。

能執行卡片腳本的頁面都有。

#### 範例

```js
sdk.shared.vote('p1-4', 'north')
  .then(({ mine }) => sdk.debug.log(mine))
  .catch((error) => sdk.debug.log('沒有存成：', error.code))
```

#### 另見

[`sdk.shared.read`](#sdk.shared.read)、[收集回答](share.md#answers)

### `sdk.shared.add` {#sdk.shared.add}

#### 名稱

`sdk.shared.add` — 增加計數器

#### 語法

```ts
sdk.shared.add(key: string, delta: number): Promise<{ total: number; mine: number; reachedAt: number | null }>
```

#### 說明

玩家剩下的額度或離目標的差距少於 `delta` 時，只會加上剩下的部分。

#### 參數

- `key` (`string`)：計數器的名稱。
- `delta` (`number`)：1 到 `maxStep` 的整數。

#### 回傳值

Promise，完成時得到物件。

- `total`：呼叫之後的合計。
- `mine`：這位玩家在這個週期內加了多少。
- `reachedAt`：達成目標的時間，毫秒，或 `null`。

#### 錯誤

- `HOST_DENIED`：這個頁面不提供共用資料，或玩家正在閱讀舊的對話。
- `INVALID_ARGS`：`key` 不是字串，或 `delta` 不是 1 到 `maxStep` 的整數。
- `LIMIT_REACHED`：沒有加上任何數字。`error.data.reason` 是 `goal` 表示已經達成目標，是 `limit` 表示玩家已經加到 `perMember`。
- `NETWORK`：請求失敗。數字可能已經加上。
- `NOT_DECLARED`：卡片沒有這個計數器。
- `NOT_ELIGIBLE`：玩家還沒有玩過這張卡。
- `RATE_LIMITED`：短時間內請求太多次。
- `SHARED_DISABLED`：作者或平台暫停了共用資料。
- `UNAUTHORIZED`：玩家沒有登入。

#### 限制

- 每位玩家每分鐘最多寫入 30 次。全部卡片的投票、計數、新分享連結和回答合併計算。

#### 版本

- 2026-10-25 起提供。

能執行卡片腳本的頁面都有。

#### 範例

```js
sdk.shared.add('boss', 5)
  .then(({ total, mine }) => sdk.debug.log(total, mine))
  .catch((error) => sdk.debug.log('沒有加上：', error.code))
```

#### 另見

[`sdk.shared.leaderboard`](#sdk.shared.leaderboard)、[宣告](#declare)

### `sdk.shared.leaderboard` {#sdk.shared.leaderboard}

#### 名稱

`sdk.shared.leaderboard` — 讀取加了最多的玩家

#### 語法

```ts
sdk.shared.leaderboard(key: string, options?: { limit?: number }): Promise<SharedLeaderboard>
```

#### 說明

傳回這個週期的排行。數字相同時，先到達的玩家在前。

#### 參數

- `key` (`string`)：計數器的名稱。
- `options` (可省略)：讀取什麼。
  - `limit`：幾位玩家，1 到 50。省略時是 10。

#### 回傳值

Promise，完成時得到物件。

- `items`：玩家，數字最高的在前。
- `items.rank`：名次。
- `items.name`：玩家的公開名稱，或 `null`。
- `items.value`：這位玩家加了多少。
- `mine`：目前玩家的名次和數字。玩家沒有登入或沒有加過時沒有這個欄位。
- `mine.rank`：名次。
- `mine.value`：數字。

#### 錯誤

- `HOST_DENIED`：這個頁面不提供共用資料。
- `INVALID_ARGS`：參數的格式不對，或 `limit` 超出範圍。
- `NETWORK`：請求失敗。
- `NOT_DECLARED`：卡片沒有這個計數器。
- `RATE_LIMITED`：短時間內請求太多次。
- `SHARED_DISABLED`：作者或平台暫停了共用資料。

#### 版本

- 2026-10-25 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 名稱由玩家決定，要用 `textContent` 寫到頁面上。

#### 範例

```js
sdk.shared.leaderboard('boss', { limit: 3 }).then(({ items }) => {
  sdk.stage.el().textContent = items.map(({ rank, name, value }) => `${rank}. ${name ?? '？'} ${value}`).join('、')
  sdk.stage.open('content')
}).catch((error) => sdk.debug.log('沒有讀到：', error.code))
```

#### 另見

[`sdk.shared.add`](#sdk.shared.add)

## 型別 {#types}

```ts
interface SharedCounter {
  kind: 'counter'
  total: number
  mine?: number
  goal?: number
  reachedAt?: number | null
  previous?: number
}
```

```ts
type SharedItem = SharedPoll | SharedCounter
```

```ts
interface SharedLeaderboard {
  items: Array<{
    rank: number
    name: string | null
    value: number
  }>
  mine?: {
    rank: number
    value: number
  }
}
```

```ts
interface SharedPoll {
  kind: 'poll'
  counts: Record<string, number>
  total: number
  mine?: string | null
}
```
