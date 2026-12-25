# 讓多個 AI 共用一條事件流

用 `sdk.channel` 把遊戲裡發生的事寫一次，讓每個座位的 AI 只讀到它可以知道的部分。

一場有幾個座位的遊戲裡，每個 AI 跟著同一串事件，但不是每件事都能讓所有 AI 知道。事件流是這段對話裡一份有順序的清單。腳本把每個事件寫一次，並標明誰看得到；讀取事件流的 context 會拿到屬於它的部分作為歷史，卡片不必替每個座位重複一遍。

## 宣告誰看得到什麼 {#declare}

宣告的 `history` 寫成 `"from": "channel"`，這個 context 就會讀取事件流。其他欄位和[一般的 context](contexts.md#declare) 相同。

```json
{
  "id": "seat",
  "name": "座位",
  "preset": "contexts/seat.preset.json",
  "history": {
    "from": "channel",
    "select": { "audience": ["all", "wolves"], "kinds": ["speech", "vote", "dawn"] },
    "render": "{{speaker}}: {{text}}",
    "fold": { "marker": "dawn" }
  }
}
```

| 欄位 | 說明 |
|---|---|
| `select.audience` | 1 到 16 個標籤。其中任何一個也在事件的 `audience` 裡，這個 context 就看得到那個事件。 |
| `select.kinds` | 最多 32 種事件。省略時是全部。 |
| `render` | 一個事件怎麼寫給 AI 看，最多 512 位元組。必須包含 `{{text}}`，也可以用 `{{speaker}}` 和 `{{kind}}`。 |
| `fold.marker` | 一種事件。寫入這種事件後，會取代先前的事件，範圍是 `audience` 被它涵蓋的那些，例如用天亮時的摘要取代整晚的經過。 |

`all`、`wolves` 這些標籤由你自己命名。一份宣告只有一個 `select`，所以有兩個陣營的遊戲需要兩份宣告。

## 寫入事件，讓座位回答 {#write}

```js
async function wolvesTalk() {
  await sdk.channel.append([
    { kind: 'speech', audience: ['all'], speaker: '主持人', text: '天黑了。' },
    { kind: 'speech', audience: ['wolves'], speaker: '莉娜', text: '別選西奧。' },
  ])
  return sdk.context.run('seat', {}, { instance: 'theo', label: '西奧' })
}

if (sdk.capabilities().channels) {
  wolvesTalk()
    .then((result) => sdk.debug.log(result.text))
    .catch((error) => sdk.debug.log('被拒絕：', error.code))
}
```

每次 `run` 會加上這個實例上一次呼叫之後寫入的事件，再加上 `vars`；空的 `vars` 不會加入。回答會進入這個實例的歷史，但不會進入事件流：要讓其他座位聽到，腳本必須把它寫成事件。

## 存檔與讀檔 {#save-points}

`checkpoint` 記下事件流目前的位置，傳回一個代號。把代號和遊戲的其他內容一起存檔。

```js
async function saveGame(state) {
  const { token } = await sdk.channel.checkpoint()
  await sdk.save.set('game', { state, token })
}

async function loadGame() {
  const game = sdk.save.get('game')
  if (!game) return null
  try {
    await sdk.channel.restore(game.token)
  } catch (error) {
    if (error.code !== 'CONTEXT_UNAVAILABLE') throw error
    await sdk.channel.restore(null)
  }
  return game.state
}

if (sdk.capabilities().channels) {
  saveGame({ day: 1 })
    .then(loadGame)
    .then((state) => sdk.debug.log(state))
    .catch((error) => sdk.debug.log('被拒絕：', error.code))
}
```

存檔屬於卡片，代號屬於一段對話。玩家在另一段對話讀檔時，`restore` 會得到 `CONTEXT_UNAVAILABLE`；範例這時改用空的事件流，配上存檔裡的遊戲狀態繼續。

## 事件保留多久 {#lifetime}

目前的位置或任何一個存檔點還到得了的事件會保留，其餘的會刪除。

玩家在聊天裡改寫或回到先前的訊息時，那則訊息之後寫入的事件會移除。聊天裡的 AI 正在回覆時寫入的事件，屬於那一輪。複製出來的對話從空的事件流開始。

## 常見錯誤 {#mistakes}

- **用錯標籤寫入祕密。** 誰看得到在寫入時就固定了，`append` 之前要先檢查。
- **以為座位之間聽得到彼此。** 腳本把回答寫成事件之後，其他座位才看得到。
- **以為玩家看不到事件流。** 事件是腳本在玩家的瀏覽器裡寫入的，開發者工具看得到。

## 參考 {#reference}

### `sdk.channel.append` {#sdk.channel.append}

#### 名稱

`sdk.channel.append` — 把事件寫入事件流

#### 語法

```ts
sdk.channel.append(events: ChannelEvent | ChannelEvent[], options?: { source?: string }): Promise<{ seq: number }>
```

#### 說明

把一個事件，或依照順序把幾個事件，加到事件流的最後。這是非同步呼叫，不使用 AI，也不扣積分。同一次呼叫的事件會全部寫入，或全部不寫入。

context 從下一次 `run` 開始看得到這些事件，執行中的呼叫看不到。

#### 參數

- `events` (`ChannelEvent | ChannelEvent[]`)：一個事件，或 1 到 64 個事件的陣列。
  - `kind`：事件的種類：1 到 48 個英文字母、數字、`_` 或 `-`。
  - `audience`：誰看得到：1 到 16 個標籤，每個是 1 到 64 個英文字母、數字、`_` 或 `-`。
  - `speaker`：說話的人，最多 64 個字。可以省略。
  - `text`：AI 讀到的文字，最多 2,048 位元組。
  - `meta`：給腳本用的一般物件，寫成 JSON 最多 512 位元組。AI 不會讀到。可以省略。
- `options` (可省略)：哪一條事件流。
  - `source`：DLC 的 `workshopId`，代表那個 DLC 的事件流。省略時是卡片的事件流。

#### 回傳值

Promise。事件寫入之後完成。

- `seq`：最後寫入的事件的編號。編號只會變大。

#### 錯誤

- `CONTEXT_UNAVAILABLE`：頁面還沒有對話，或 `source` 的 DLC 沒有啟用。
- `INVALID_ARGS`：事件不符合上面的規則，或 `options` 有不存在的名稱。
- `INVALID_ARGS`：沒有任何事件，或超過 64 個。
- `LIMIT_REACHED`：事件流會超過 20,000 個事件。
- `NETWORK`：請求失敗，或沒有收到回應。這時無法得知事件有沒有寫入，再送一次可能會寫入兩次。
- `NOT_SUPPORTED`：`sdk.capabilities().channels` 是 `false`。
- `RATE_LIMITED`：短時間內呼叫太多次。這次呼叫沒有做任何事。有 `error.data.retryAfter` 時，等那麼多秒再試。

#### 限制

- 每次呼叫 64 個事件。
- 一條事件流 20,000 個事件。

#### 版本

- 2026-12-19 起提供。

檢查 `sdk.capabilities().channels`。是 `false` 時，這個方法會以 `NOT_SUPPORTED` 拒絕。

#### 注意

- 寫入的事件不能修改。要更正，就再寫一個事件。
- 順序重要時，卡片必須等一次 `append` 完成，再呼叫下一次。

#### 範例

```js
if (sdk.capabilities().channels) {
  sdk.channel.append({ kind: 'vote', audience: ['all'], speaker: '西奧', text: '我投莉娜。', meta: { target: 'lina' } })
    .then(({ seq }) => sdk.debug.log(seq))
    .catch((error) => sdk.debug.log('被拒絕：', error.code))
}
```

#### 另見

[`sdk.context.run`](contexts.md#sdk.context.run)、[`sdk.channel.checkpoint`](#sdk.channel.checkpoint)、[宣告誰看得到什麼](#declare)

### `sdk.channel.checkpoint` {#sdk.channel.checkpoint}

#### 名稱

`sdk.channel.checkpoint` — 記下事件流目前的位置

#### 語法

```ts
sdk.channel.checkpoint(options?: { source?: string }): Promise<{ token: string }>
```

#### 說明

記下事件流現在的位置，傳回它的代號。事件流本身不變。這是非同步呼叫，不使用 AI，也不扣積分。

一條事件流保留最新的 16 個存檔點。再多一個就會刪除最舊的，連同只有它到得了的事件。

#### 參數

- `options` (可省略)：哪一條事件流。
  - `source`：DLC 的 `workshopId`，代表那個 DLC 的事件流。省略時是卡片的事件流。

#### 回傳值

Promise，值是代號。

- `token`：傳給 `sdk.channel.restore` 的值，只在這段對話有效。

#### 錯誤

- `CONTEXT_UNAVAILABLE`：頁面還沒有對話，或 `source` 的 DLC 沒有啟用。
- `INVALID_ARGS`：`options` 有不存在的名稱，或 `source` 不合規則。
- `NETWORK`：請求失敗，或沒有收到回應。
- `NOT_SUPPORTED`：`sdk.capabilities().channels` 是 `false`。
- `RATE_LIMITED`：短時間內呼叫太多次。這次呼叫沒有做任何事。有 `error.data.retryAfter` 時，等那麼多秒再試。

#### 限制

- 每條事件流 16 個存檔點。

#### 版本

- 2026-12-19 起提供。

檢查 `sdk.capabilities().channels`。是 `false` 時，這個方法會以 `NOT_SUPPORTED` 拒絕。

#### 注意

- 存檔點只包含事件，以及讀取這條事件流的 context 的回答。卡片必須自己儲存遊戲狀態。

#### 範例

```js
if (sdk.capabilities().channels) {
  sdk.channel.checkpoint()
    .then(({ token }) => sdk.save.set('checkpoint', token))
    .catch((error) => sdk.debug.log('被拒絕：', error.code))
}
```

#### 另見

[`sdk.channel.restore`](#sdk.channel.restore)、[`sdk.channel.unpin`](#sdk.channel.unpin)、[`sdk.save.set`](saves.md#sdk.save.set)、[存檔與讀檔](#save-points)

### `sdk.channel.restore` {#sdk.channel.restore}

#### 名稱

`sdk.channel.restore` — 回到存檔點，或從空的事件流開始

#### 語法

```ts
sdk.channel.restore(token: string | null, options?: { source?: string }): Promise<void>
```

#### 說明

把事件流移到一個存檔點。之後的事件不再看得到，新的事件接在存檔點後面。傳入 `null` 時，事件流從空的開始。

這是非同步呼叫。代號存在時，平台會先停止這個來源所有 context 執行中的呼叫，等積分結算。

#### 參數

- `token` (`string | null`)：`sdk.channel.checkpoint` 的代號；`null` 代表空的事件流。
- `options` (可省略)：哪一條事件流。
  - `source`：DLC 的 `workshopId`，代表那個 DLC 的事件流。省略時是卡片的事件流。

#### 回傳值

Promise。事件流移動之後完成，不帶值。

#### 錯誤

- `BUSY`：執行中的呼叫沒有及時結束。事件流沒有移動，可以再試一次。
- `CONTEXT_UNAVAILABLE`：頁面還沒有對話，或 `source` 的 DLC 沒有啟用。
- `CONTEXT_UNAVAILABLE`：這段對話沒有這個代號、它已經刪除，或因為超過 16 個而被移除。沒有停止任何呼叫。
- `INVALID_ARGS`：`token` 不是字串，也不是 `null`；或 `options` 有不存在的名稱。
- `NETWORK`：請求失敗，或沒有收到回應。
- `NOT_SUPPORTED`：`sdk.capabilities().channels` 是 `false`。
- `RATE_LIMITED`：短時間內呼叫太多次。這次呼叫沒有做任何事。有 `error.data.retryAfter` 時，等那麼多秒再試。

#### 版本

- 2026-12-19 起提供。

檢查 `sdk.capabilities().channels`。是 `false` 時，這個方法會以 `NOT_SUPPORTED` 拒絕。

#### 注意

- 其他存檔點仍然有效，包括在這一個之後建立的。
- 被停止的呼叫，已經寫出的部分會扣積分。

#### 範例

```js
if (sdk.capabilities().channels) {
  sdk.channel.restore(null)
    .then(() => sdk.debug.log('新的一局'))
    .catch((error) => sdk.debug.log('被拒絕：', error.code))
}
```

#### 另見

[`sdk.channel.checkpoint`](#sdk.channel.checkpoint)、[`sdk.context.drop`](contexts.md#sdk.context.drop)、[存檔與讀檔](#save-points)

### `sdk.channel.unpin` {#sdk.channel.unpin}

#### 名稱

`sdk.channel.unpin` — 刪除一個存檔點

#### 語法

```ts
sdk.channel.unpin(token: string, options?: { source?: string }): Promise<void>
```

#### 說明

刪除一個存檔點，連同只有它到得了的事件。目前的位置不變。這是非同步呼叫。

#### 參數

- `token` (`string`)：`sdk.channel.checkpoint` 的代號。
- `options` (可省略)：哪一條事件流。
  - `source`：DLC 的 `workshopId`，代表那個 DLC 的事件流。省略時是卡片的事件流。

#### 回傳值

Promise。存檔點刪除之後完成，不帶值。

#### 錯誤

- `CONTEXT_UNAVAILABLE`：頁面還沒有對話，或 `source` 的 DLC 沒有啟用。
- `CONTEXT_UNAVAILABLE`：這段對話沒有這個代號，或它已經刪除。
- `INVALID_ARGS`：`token` 是空的或不是字串，或 `options` 有不存在的名稱。
- `NETWORK`：請求失敗，或沒有收到回應。
- `NOT_SUPPORTED`：`sdk.capabilities().channels` 是 `false`。
- `RATE_LIMITED`：短時間內呼叫太多次。這次呼叫沒有做任何事。有 `error.data.retryAfter` 時，等那麼多秒再試。

#### 版本

- 2026-12-19 起提供。

檢查 `sdk.capabilities().channels`。是 `false` 時，這個方法會以 `NOT_SUPPORTED` 拒絕。

#### 範例

```js
async function forget() {
  const { token } = await sdk.channel.checkpoint()
  await sdk.channel.unpin(token)
}

if (sdk.capabilities().channels) forget().catch((error) => sdk.debug.log('被拒絕：', error.code))
```

#### 另見

[`sdk.channel.checkpoint`](#sdk.channel.checkpoint)、[事件保留多久](#lifetime)

## 型別 {#types}

```ts
interface ChannelEvent {
  kind: string
  audience: string[]
  speaker?: string
  text: string
  meta?: Record<string, unknown>
}
```
