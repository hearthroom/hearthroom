# 多人房間

用 sdk.room 讓兩位玩家開房、加入和傳訊，再加入私密資料、主控交接與房間 AI。

在沙箱卡的腳本中先讀 `sdk.capabilities().rooms`。只有呼叫 `create` 或 `join` 才會連線，每個頁面一次只能加入一間房。以下用 `room` 代表 `sdk.room`。

**目前限制**　網站上的試玩卡不能開房，CLI 本機多人預覽仍可模擬開房。房間不支援存檔或串流顯示 AI 回覆。舊版頁面不支援房間時，操作會回 `NOT_SUPPORTED`。

## 先讓兩個人打招呼 {#example}

還沒有沙箱遊戲卡時，先用 [Hearthroom CLI](https://cli.hearthroom.club) 執行 `hearthroom game init my-game --engine dom`。在卡片的 `rules.json` 找到 `game-launch`，用下方程式替換 `replace` 中的腳本內容，保留 `<script type="module">` 標籤並按 JSON 格式跳脫換行與引號。在卡片目錄執行 `hearthroom game preview . --players 2`，開啟並排預覽。這個範例只用訊息，不會呼叫 AI。只貼腳本無法在網站開房，還需要[房間宣告](#funding)。

1. 第一位按 **Create**，把畫面上的十碼房號告訴第二位。
2. 第二位輸入房號，按 **Join**。兩邊都會顯示 `2/2`。若已有邀請或可重連的房間，這個範例會優先加入它，忽略輸入的房號。
3. 第二位按 **Wave**，第一位就會看到對方的名字和 `Hello!`。

```js
const caps = sdk.capabilities()
const root = sdk.stage.el()
const statusLine = document.createElement('p')
root.append(statusLine)
sdk.stage.open('full')
if (!('rooms' in caps && caps.rooms)) {
  statusLine.textContent = 'Rooms unavailable'
} else {
  const room = sdk.room
  const code = document.createElement('input')
  code.placeholder = 'Room code'
  const last = document.createElement('p')
  root.append(code, last)
  function button(label, action) {
    const b = document.createElement('button')
    b.textContent = label
    b.onclick = async () => {
      b.disabled = true
      try { await action() }
      catch (e) { last.textContent = e.code || 'Try again' }
      finally { b.disabled = false }
    }
    root.append(b)
    return b
  }
  const create = button('Create', () => room.create({ capacity: 2 }))
  const join = button('Join', () => room.pending()
    ? room.join() : room.join({ code: code.value.trim().toUpperCase() }))
  const wave = button('Wave', () => room.send({ text: 'Hello!' }))
  function show() {
    const info = room.info()
    create.hidden = join.hidden = code.hidden = !!info
    wave.hidden = !info || room.connection() !== 'online'
    statusLine.textContent = info
      ? info.code + ' · ' + room.members().length + '/2'
      : 'Create or join'
  }
  sdk.on('room:change', show)
  sdk.on('room:end', show)
  sdk.on('room:message', msg => {
    if (msg.text) last.textContent = msg.name + ' · ' + msg.text
  })
  show()
}
```

## 現成組件與示範卡 {#components}

組件上架後，在卡片目錄執行需要的安裝指令。

- [multiplayer-seats](https://github.com/hearthroom/components-community/tree/main/components/multiplayer-seats) 分配座位，讓玩家切換入座與旁觀。
  ```sh
  hearthroom component add community/multiplayer-seats
  ```

- [multiplayer-turns](https://github.com/hearthroom/components-community/tree/main/components/multiplayer-turns) 安排輪流或同時作答，處理倒數和逾時。
  ```sh
  hearthroom component add community/multiplayer-turns
  ```

- [multiplayer-chat](https://github.com/hearthroom/components-community/tree/main/components/multiplayer-chat) 整理聊天紀錄，重連後補回漏掉的訊息。
  ```sh
  hearthroom component add community/multiplayer-chat
  ```

- [multiplayer-lobby](https://github.com/hearthroom/components-community/tree/main/components/multiplayer-lobby) 顯示等待室、連線狀態和再來一局的操作。
  ```sh
  hearthroom component add community/multiplayer-lobby
  ```

- [〈多一副碗筷〉](https://github.com/hearthroom/components-community/tree/main/cards/extra-bowl) 示範如何讓大家和共同 AI 一起聊天。
- [《狼人殺大亂鬥》](https://github.com/hearthroom/components-community/tree/main/cards/wolf6) 示範座位、回合和玩家私下向軍師提問。連線版即將上架。

## 開房、邀請與成員 {#members}

在玩家點擊時直接呼叫 `room.create({ capacity: 6 })`、`room.join({ code })` 或 `room.open('invite')`。從邀請連結進來或重新整理時，若 `room.pending()` 有值，直接呼叫 `room.join()`。進房時可能重新載入，請先註冊事件，並從目前狀態重畫。

房主管理成員。主控者負責推進玩法，兩者可以是不同玩家。房號只含大寫英文字母與數字 2 到 9，不含 I、O。成員代號只在這間房使用。

| 名稱 | 說明 |
|---|---|
| `room.create` | `create({ capacity, spectators, lead })` 開房並回傳房間資訊。只需指定玩家人數上限 `capacity`，旁觀名額預設為 0。 |
| `room.join` | `join({ code, spectator: true })` 以旁觀者加入。省略 `spectator` 即為玩家。回傳房間資訊。 |
| `room.pending` | `pending()` 回傳 `invite`、`rejoin` 或 `null`。 |
| `room.info` | `info()` 回傳房號 `code`、自己的代號 `self`、房主代號 `host` 等。未進房時為 `null`。 |
| `room.connection` | `connection()` 回傳 `online`、`reconnecting`、`replaced` 或 `closed`。只在 `online` 時送出操作。 |
| `room.members` | `members()` 讀取成員的 `id`、`name`、`spectator` 等。無權查看在線狀態時 `presence` 是 `null`。 |
| `room.link` | `link()` 取得邀請網址。 |
| `room.open` | `open('members')` 開成員清單，`open('member', id)` 開啟可檢舉該成員的面板。另有 `invite` 和 `payment`。都要由點擊觸發。 |
| `room.spectate` | `spectate(true)` 改為旁觀，`false` 改回玩家，須有空位。 |
| `room.update` | 房主用 `update({ locked: true })` 鎖房，也可調整名額。只有主控者能改 `presence` 為 `lead` 或 `everyone`。 |
| `room.remove` | 房主用 `remove(id)` 移出成員。 |
| `room.leave` | `leave()` 只讓自己離房。 |
| `room.end` | 房主用 `end()` 結束房間。 |
| `room.next` | 房主先用 `next()` 開下一間，其他人再用 `next()` 跟進。回傳新房資訊。 |
| `room.now` | `now()` 回傳校正後的毫秒時間，適合倒數。 |
| `room:change` | 收到 `{ info, members, connection }` 後更新畫面。 |
| `room:end` | `reason` 是 `ended`、`left`、`removed`、`expired`、`next` 或 `withdrawn`。若有 `next` 欄位，值是下一間的房號。 |

## 傳訊與補讀 {#messages}

玩家輸入的文字放在 `text`，由平台檢查。玩法指令放在 `data`，例如 `await room.send({ data: { ready: true }, to: 'lead' })`。`to` 預設為 `'everyone'`，也可指定 `'lead'` 或成員代號陣列。旁觀者只能傳給主控者。

| 名稱 | 說明 |
|---|---|
| `room.send` | `send({ text: 'Hi' })` 回傳 `{ seq }`。設 `keep: false` 的訊息不保留，`seq` 為 `null`。 |
| `room:message` | 從 `msg.from`、`msg.name`、`msg.text`、`msg.data` 讀取寄件人與內容。以非空的 `seq` 去重。 |
| `room.messages` | `messages({ after, limit: 200 })` 依序回傳自己能讀的 `items`。`more` 為真時，以最後的 `seq` 當下一頁的 `after`。 |
| `room.forward` | 主控者用 `forward(seq, to)` 原樣轉寄送給主控者的訊息，保留原寄件人。 |

## 同步資料與私密讀取 {#data}

預設由主控者寫入，全員可讀。只給某人看的值，第一次寫入就要指定 `readers: [id]`。`'lead'` 代表目前的主控者，交接後新主控者會讀到那份資料。收回讀權不能抹掉對方先前看過的內容。

主控者可用一次 `write` 同時更新公開進度和個人提示。`id` 要取自 `room.members()`。

```js
const options = sdk.capabilities()
if ('rooms' in options && options.rooms && sdk.room.info() && sdk.room.lead.get().self) {
  const { data, members, info } = sdk.room
  const other = members().find(m => m.id !== info().self && !m.spectator)
  if (other) {
    data.write([
      { key: 'round', value: 1, ifVersion: data.version('round') },
      { key: 'hint', value: 'Blue', readers: [other.id] }
    ]).catch(e => sdk.debug.log(e.code))
  }
}
```

| 名稱 | 說明 |
|---|---|
| `room.data.get` | `get(key)` 讀本機同步的值，無法讀取時為 `undefined`。 |
| `room.data.keys` | `keys()` 列出自己能讀的鍵。 |
| `room.data.version` | `version(key)` 回傳版本字串或 `null`，只能比對是否相同。 |
| `room.data.set` | `set(key, value, options)` 回傳 `{ version }`。`readers` 和 `writers` 可設為 `'everyone'`、`'lead'` 或代號陣列。 |
| `room.data.remove` | `remove(key, { ifVersion })` 刪除指定版本的值。 |
| `room.data.write` | `write(changes)` 全部成功才寫入。版本不符會回 `OUTDATED`，請重讀最新值再決定如何修改。 |
| `room:data` | 收到 `{ key, version, value, removed }`。刪除或失去讀權時依 `removed` 移除畫面內容。 |

## 主控交接 {#lead}

開房時 `lead: 'auto'` 會自動交接。主控者離線或切到背景超過 `leadSeconds`（預設 10 秒）就可能換人。新主控者先重讀資料和訊息，再繼續遊戲。

| 名稱 | 說明 |
|---|---|
| `room.lead.get` | `get()` 回傳 `{ id, self, term }`。`self` 為真時才執行主控邏輯，`term` 用來識別這一任。 |
| `room.lead.pass` | 主控者用 `pass(id)` 交給另一位玩家。 |
| `room.lead.release` | `release()` 主動放下主控權。 |
| `room.lead.claim` | 手動模式 `lead: 'manual'` 下，符合接手條件的玩家可在前景呼叫 `claim()`。若回 `CONFLICT`，重讀 `get()`。 |
| `room:lead` | 交接時收到 `{ id, self, term }`。失去主控權就停止推進玩法。 |

## 宣告付款方式與 AI {#funding}

網站以卡片宣告判斷能否開房。請在 `card.json` 加入非空的 `roomFunding.modes`，或宣告個人提問用的 AI。`capacity` 在呼叫 `create` 時指定。以下是合併到既有檔案的欄位。

**只傳訊息**　開頭的範例在本機不需要宣告。若要在網站開房，可在 `card.json` 加入 `"roomFunding": { "modes": ["split"] }`。這只宣告可用的付款方式，傳送打招呼的訊息不會呼叫 AI 或扣點。

**共同 AI**　將這段加入 `card.json`，再把 `"room": { "role": "shared" }` 加入共同 AI 的設定檔，例如 `contexts/table_chat.json`。

```json
{
  "roomFunding": {
    "modes": ["host", "split"],
    "spendingShown": "after_room",
    "freeFallback": "custom"
  }
}
```

- `host` 由一人全付，`split` 由參與分攤的人平均支付。宣告兩種就能讓玩家選擇。房主、主控者和付款人可以是不同人。玩家點擊時用 `room.open('payment')` 開啟付款面板。
- `after_room` 在結束後才顯示明細。若逐則花費不會透露遊戲資訊，可用 `each_call`。有座位安排時可設 `seated: true`。`freeFallback: "custom"` 表示由卡片處理沒有共同 AI 的玩法。

**本人提問**　例如在 `contexts/advisor.json` 加入下列欄位，省略 `include`。只有提問者支付並收到答案。

```json
{
  "room": { "role": "personal", "optional": true },
  "history": "none"
}
```

## 呼叫 AI 與重試 {#ai}

進房和收到 `room:ai` 時分別檢查 `sdk.capabilities().roomAi` 和 `sdk.capabilities().roomAsk`。即使沒有人全付或分攤，仍可能開放本人提問。直接讀取 `roomAsk`，未開放時為 `false`，不會列在鍵名中。同一間房裡每人的資格可能不同。

| 名稱 | 說明 |
|---|---|
| `room.ai.status` | `status()` 為 `ready` 時可呼叫共同 AI。其餘狀態為 `needs_payer`、`payer_short`、`card_unavailable`、`off`。 |
| `room.ai.run` | 只有主控者能呼叫，例如 `await room.ai.run('table_chat', {}, { step: 'round1:opening', to: 'everyone' })`。主控者及 `to` 的收件人能讀回覆。完成後收到的訊息有 `ai` 欄位，`from` 為 `null`。 |
| `room.ai.paying` | `paying()` 只表示自己目前是否為共同 AI 付款。 |
| `room.ai.running` | `running()` 列出自己能看的進行中共同呼叫，不含本人提問。 |
| `room.ai.ask` | 由本人在點擊時呼叫 `await room.ai.ask('advisor', {}, { step: 'day1:hint1' })`，不傳 `to`。答案不進房間訊息。每人同時只能問一題。 |
| `room:ai` | 重新讀取能力、`status()`、`paying()` 和 `running()`。 |

**同一題用同一個 `step`**。把局次與步驟寫進去。重連或換主控後，以原本的 AI、`instance`、`source`、`step` 和 `retry` 取回同一次結果，不重扣。改了變數仍可能拿到原答，此時 `sameInput` 為 `false`。新問題用新的 `step`。

先看回傳的 `status` 和 `text`。`failed` 不扣點，用原參數再試。`needsRetry` 為真時，若玩家想要另一個答案，請在新的點擊中傳新的 `retry` 字串。共同 AI 也能用 `room.send({ redo: { context, step } })` 請求重答，由主控者以該訊息的 `seq` 作為 `retry`。

## 上限與錯誤 {#limits}

| 名稱 | 說明 |
|---|---|
| `room.limits` | `limits()` 讀取目前上限。文字頻率、重複次數和外部連結限制會更新，收到 `room:change` 後重讀。 |

| 項目 | 上限 |
|---|---|
| 玩家、旁觀者 | 玩家 1–32，另有 0–32 位旁觀者 |
| 每則訊息 | 文字 2000 字元，文字與資料合計 16 KiB |
| 訊息紀錄 | 2000 則或 2 MiB，先到者為準。每次讀取 1–200 則 |
| 資料 | 256 個鍵，每值 256 KiB，合計 1 MiB，巢狀 64 層。每次寫 64 個變更 |
| 鍵名 | 1–64 個英數字、點、底線或連字號，以英數字開頭 |
| 每秒操作額度 | 一般成員 20，突發 60。主控者 60，突發 180 |
| AI 識別字串 | `step` 1–128 字元，`retry` 1–64 字元 |

用 `catch` 讀 `error.code`。`UNAUTHORIZED` 時請讓玩家重新點擊，`RATE_LIMITED` 時依 `error.data.retryAfterMs` 等待。

| 名稱 | 說明 |
|---|---|
| `ROOM_UNAVAILABLE` | 房間已結束或無法進入。若有 `error.data.next`，可加入下一間。 |
| `ROOM_FULL` | 所選身分沒有空位。 |
| `VERSION_MISMATCH` | 頁面與房間版本不同，請從邀請連結重新進入。 |
| `NOT_IN_ROOM` | 尚未進房或已離開。 |
| `NOT_ALLOWED` | 目前的身分或讀寫權限不允許這次操作。 |
| `CONTENT_BLOCKED` | 文字沒有送給其他人。保留輸入讓玩家修改。 |
| `AI_UNAVAILABLE` | 查看 `error.data.status`。本人提問遇到 `payer_short` 時，提問者積分不足。 |
