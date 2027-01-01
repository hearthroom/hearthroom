# 訊息

替玩家送出訊息、讀取 AI 寫的內容、在訊息泡泡裡加東西，以及改寫回覆。

聊天是一份清單，依序放著玩家與 AI 的訊息。卡片可以用玩家的名義送出訊息、讀取每一則出現的訊息，並改寫 AI 最新的回覆。

## 送出訊息 {#send}

```js
const look = document.createElement('button')
look.textContent = '環顧四周'
sdk.stage.el().append(look)
sdk.stage.open('content')

look.onclick = () => {
  sdk.message.send('我環顧房間四周。')
    .catch((error) => sdk.debug.log('被拒絕：', error.code))
}
```

點擊時送出的訊息不需要玩家確認。其他時候，頁面會先詢問玩家，因為每則訊息都要扣積分。呼叫必須直接寫在點擊的處理函式裡；放在 `await` 或計時器之後，就不再算是點擊。

`send` 不會傳回 AI 的回答。要從事件讀取。

## 讀取 AI 寫的內容 {#read}

```js
let story = ''

sdk.on('message:stream', ({ role, content }) => {
  if (role === 'ai') sdk.debug.log('目前字數：', content.length)
})

sdk.on('message:done', ({ role, content }) => {
  if (role !== 'ai') return
  story = content
  sdk.debug.log('AI 寫了：', story)
})
```

`content` 是 AI 寫的原文，還沒有套用顯示規則。這些事件依照以下順序發出：

| 發生的事 | 事件 |
|---|---|
| 頁面打開，或玩家換到另一段對話 | 每一則載入的訊息依序是 `message:new`、`message:mount`、`message:done`。離可見範圍很遠的訊息，要等玩家捲動到那裡才有 `message:mount`。 |
| 玩家送出訊息 | `message:new`、`message:mount` |
| AI 回答 | `message:new`、`message:mount`、任意次數的 `message:stream`、`message:done`、`message:mount` |
| 載入較舊的訊息 | `message:new`；AI 的回覆還有 `message:done` |
| 已完成的訊息被改寫、繼續或重新生成 | `message:unmount`，接著是一則新訊息的事件，`id` 也是新的 |
| 訊息被移除 | `message:unmount` |

所以舊訊息也會有 `message:done`。會依照回覆做事的卡片，例如發放獎勵，必須確認自己正在等待回覆：

```js
let waiting = false
const fight = document.createElement('button')
fight.textContent = '攻擊'
sdk.stage.el().append(fight)
sdk.stage.open('content')

fight.onclick = () => {
  waiting = true
  sdk.message.send('我攻擊那匹狼。').catch((error) => {
    waiting = false
    sdk.debug.log('被拒絕：', error.code)
  })
}

sdk.on('message:done', ({ role, content }) => {
  if (role !== 'ai' || !waiting) return
  waiting = false
  if (content.includes('勝利')) sdk.debug.log('發放獎勵')
})
```

### 在自己的畫面顯示最新回覆 {#latest}

```js
const isLast = (serverId) => {
  const replies = document.body.querySelectorAll('[data-chat="message"][data-from="ai"]')
  return replies[replies.length - 1]?.dataset.msgId === (serverId ?? undefined)
}
sdk.on('message:done', ({ role, content, serverId }) => {
  if (role === 'ai' && isLast(serverId)) sdk.stage.el().textContent = content
})
sdk.on('conversation:switch', () => { sdk.stage.el().textContent = '' })
sdk.stage.open('content')
```

較早的回覆可能比新的回覆晚到，所以腳本要向頁面確認哪一則是最後一則。在訊息事件裡，`document.querySelectorAll` 找不到其他訊息的泡泡，因此這裡使用 `document.body`。沒有事件會告知訊息已經全部載入。

`content` 是純文字。`sdk` 沒有對它套用顯示規則或 Markdown 的功能。

### 一輪失敗時 {#failed}

一輪失敗時，玩家看到的提示不會有訊息事件，由 `generation:outcome` 告知。

## 在訊息泡泡裡加東西 {#bubble}

```js
sdk.on('message:mount', ({ role }) => {
  const body = document.querySelector('[data-chat="message-body"]')
  if (role !== 'ai' || !body || body.querySelector('.more')) return
  const more = document.createElement('button')
  more.className = 'more'
  more.textContent = '多說一點'
  more.onclick = () => {
    sdk.message.send('多說一點。').catch((error) => sdk.debug.log('被拒絕：', error.code))
  }
  body.append(more)
})
```

在訊息事件裡，`document.querySelector`、`document.querySelectorAll` 和 `document.getElementById` 會先找這則訊息的泡泡，再找頁面上訊息以外的部分，不會傳回另一則訊息的內容。泡泡裡元素的點擊處理函式也是如此。

回覆完成時，以及玩家捲動回來時，泡泡會重新畫一次。所以卡片必須在每一次 `message:mount` 重新加上自己的內容。

卡片的顯示規則很多時，可能在 `message:mount` 和 `message:done` 之後才執行完。這時頁面會換掉規則畫出來的內容，而且不會再發出事件：

- 卡片加在 `message-body` 最後的元素會保留。
- 卡片對規則畫出的元素所做的修改會消失，加在上面的處理函式也是。點擊要在 `document` 上處理；其他修改要用 `MutationObserver` 監看 `message-body`，內容改變後再做一次。

### 避免重複加上同一個內容 {#once}

[屬於訊息的腳本](scripts.md#message-scripts)不保證只執行一次。玩家換到另一段對話，或捲動回到先前拿掉的訊息時，同一支腳本會再執行，`window` 上「已經執行過」的記號可能已被清除，先前建立的 `MutationObserver` 則仍在運作。

所以加上內容之前，必須先看頁面上是不是已經有了，不得只用變數記住。以下腳本替每個 `<div class="choices"></div>` 加上一行說明，重複執行也只有一行：

```html
<script>
(() => {
  const addHint = () => {
    for (const box of document.querySelectorAll('.choices')) {
      if (box.querySelector('.choices-hint')) continue
      const hint = document.createElement('p')
      hint.className = 'choices-hint'
      hint.textContent = '選一個開始'
      box.append(hint)
    }
  }
  addHint()
  if (document.body.dataset.choicesWatched) return
  document.body.dataset.choicesWatched = 'yes'
  new MutationObserver(addHint).observe(document.body, { childList: true, subtree: true })
})()
</script>
```

先停掉上一個 `MutationObserver` 不能代替這項檢查：在傳統頁，它可能在腳本再次執行之前就已經加上一次。

## 改寫最新的回覆 {#edit}

```js
let reply = null
sdk.on('message:done', ({ role, serverId, content }) => {
  if (role === 'ai') reply = serverId ? { serverId, content } : null
})

const rename = document.createElement('button')
rename.textContent = '改叫她米雅'
sdk.stage.el().append(rename)
sdk.stage.open('content')

rename.onclick = () => {
  if (!reply) return
  sdk.message.edit(reply.serverId, reply.content.replaceAll('莉娜', '米雅'))
    .catch((error) => sdk.debug.log('被拒絕：', error.code))
}
```

只能改寫最後一則訊息，而且必須是 AI 寫的。改寫不使用 AI，也不扣積分。

## 常見錯誤 {#mistakes}

- **等 `send` 傳回回答。** Promise 只表示訊息已經收下。要使用 `message:done`。
- **在 `await` 之後才送出。** 頁面每次都會詢問玩家。先送出，其他事之後再做。
- **得到 `UNAUTHORIZED` 後再送一次。** 玩家已經拒絕。等下一次點擊。
- **依照舊回覆做事。** 每次打開頁面，每一則載入的訊息都會再發出 `message:done`。
- **儲存 `id`。** 頁面重新載入後就不同。要儲存 `serverId`。

## 參考 {#reference}

### `sdk.message.send` {#sdk.message.send}

#### 名稱

`sdk.message.send` — 用玩家的名義送出訊息

#### 語法

```ts
sdk.message.send(text?: string, options?: MessageSendOptions): Promise<void>
```

#### 說明

把 `text` 當成玩家的訊息送進聊天。AI 會回答，費用由玩家支付。

這是非同步呼叫。在點擊、觸控或按下 Escape 以外的按鍵時呼叫，訊息會直接送出。其他時候，頁面會顯示對話框並等待玩家決定。已登入的玩家可以在對話框選擇這張卡不必再詢問；之後連續 10 則都沒有點擊或觸控時，頁面會再問一次。

Promise 在哪一步完成，取決於 `options`。使用下列任一選項時，Promise 會等平台接受或拒絕這則訊息。沒有使用時，頁面收下訊息就完成；之後的拒絕，例如積分不足，只會出現在聊天裡和 `generation:outcome`。

#### 參數

- `text` (`string`, 可省略)：訊息內容。省略時使用輸入框裡的文字。
- `options` (`MessageSendOptions`, 可省略)：送出的方式。物件裡沒有以下任何欄位，或傳入的不是物件時，會被忽略。
  - `tool`：AI 必須用來作答的[卡片工具](tools.md)名稱。和 `tool` 一起傳入其他不認得的欄位時，會被拒絕。
  - `as`：`'card'` 會標明訊息由卡片送出。AI 仍把它當成玩家的訊息。
  - `from`：這是哪一個 context 的結果，會顯示在訊息上。必須同時使用 `as: 'card'`。`context` 是它的 `id`，`instance` 和 `source` 與 `sdk.context.run` 相同。
  - `batch`：`sdk.batch.open` 傳回的 `batchId`。回答由那筆預算支付。
  - `messages`：AI 讀到的內容，取代聊天歷史，用於宣告了 `"assembly": "client"` 的卡片。規則和 `sdk.context.run` 的 `messages` 相同。

#### 回傳值

Promise，沒有值。

#### 錯誤

- `BATCH_CLOSED`：批次已經關閉、過期或不存在。
- `BUSY`：聊天裡的 AI 正在回覆，或正在開關 DLC。
- `CONTEXT_UNAVAILABLE`：`from` 的 context 不存在、從來沒有使用過，或不讓玩家看到。
- `HOST_DENIED`：玩家沒有登入。頁面會請玩家登入，並保留文字。
- `HOST_DENIED`：這段對話目前不能收訊息，或玩家沒有接受更換模型。卡片無法分辨這種情形和沒有登入。
- `INSUFFICIENT`：玩家或批次的積分不足。只在使用任一選項時出現。
- `INVALID_ARGS`：`text` 不是字串，或訊息是空的。
- `INVALID_ARGS`：選項不合規則、使用 `from` 而沒有 `as: 'card'`，或 `options` 有 `tools` 或 `schema` 欄位。
- `INVALID_ARGS`：卡片宣告了 `"assembly": "client"` 卻沒有 `messages`，或其他卡片使用了 `messages`。
- `NETWORK`：平台拒絕了這則訊息，而原因沒有自己的代碼。包括 `tool` 沒有在卡片裡宣告，以及在 Agent 模式或多角色卡片使用 `tool`。
- `NOT_SUPPORTED`：頁面不能送出訊息，例如玩家正在閱讀舊的對話。
- `NOT_SUPPORTED`：頁面沒有卡片工具；或沒有 context，卻使用了 `as`、`from`、`batch` 或 `messages`。
- `RATE_LIMITED`：60 秒內，點擊送出的訊息超過 3 則，或沒有點擊的超過 3 則。
- `UNAUTHORIZED`：玩家在對話框拒絕。

#### 限制

- 60 秒內，點擊送出最多 3 則，其他時候最多 3 則。

#### 版本

- 2026-10-06 起提供。

`tool` 需要 `sdk.message.capabilities().tools`。`as`、`from`、`batch` 和 `messages` 需要 `sdk.capabilities().contexts`。方法本身在能執行卡片腳本的頁面都有。

#### 注意

- 卡片的訊息送出後，玩家已經打好但還沒送出的文字會消失。
- 平台在 45 秒內沒有回應時，Promise 會完成。

#### 範例

```js
const wait = document.createElement('button')
wait.textContent = '等一個小時'
sdk.stage.el().append(wait)
sdk.stage.open('content')

wait.onclick = () => {
  sdk.message.send('我等了一個小時。')
    .then(() => sdk.debug.log('已送出'))
    .catch((error) => sdk.debug.log('被拒絕：', error.code))
}
```

#### 另見

[`sdk.message.edit`](#sdk.message.edit)、[`message:done`](#message:done)、[送出訊息](#send)

### `sdk.message.edit` {#sdk.message.edit}

#### 名稱

`sdk.message.edit` — 改寫 AI 最新的回覆

#### 語法

```ts
sdk.message.edit(id: string, text: string): Promise<void>
```

#### 說明

替換對話最後一則訊息的文字，那則訊息必須是 AI 已完成的回覆。AI 下一輪會讀到新的文字。改寫不使用 AI，也不扣積分。

這是非同步呼叫。在點擊或觸控裡呼叫時會直接執行；其他時候，頁面會先詢問玩家，和 `sdk.message.send` 相同。頁面收下這次改寫時 Promise 就完成，這時平台還沒有儲存。儲存之後，舊的泡泡會移除，訊息重新出現：`message:unmount`、`message:new`、`message:mount`、`message:done`，`id` 是新的。

#### 參數

- `id` (`string`)：訊息的 `serverId`，來自訊息事件。
- `text` (`string`)：新的文字。

#### 回傳值

Promise，沒有值。

#### 錯誤

- `HOST_DENIED`：頁面不能改寫訊息，例如玩家正在閱讀舊的對話。
- `INVALID_ARGS`：`id` 或 `text` 不是字串，或是空的。
- `INVALID_ARGS`：對話已載入的部分沒有這個 `id` 的訊息。
- `RATE_LIMITED`：60 秒內呼叫超過 10 次。
- `UNAUTHORIZED`：玩家在對話框拒絕。

#### 限制

- 60 秒內最多 10 次。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 即使沒有改寫，Promise 也會完成：AI 正在回覆，或 `id` 是較早的回覆。這時玩家會看到簡短的提示。
- 開場白和玩家的訊息沒有 `serverId`，不能改寫。
- 訊息改寫後，[卡片工具](tools.md)的結果會從那則訊息移除。

#### 範例

```js
let latest = null
sdk.on('message:done', ({ role, serverId }) => { if (role === 'ai') latest = serverId })

const quiet = document.createElement('button')
quiet.textContent = '略過這一幕'
sdk.stage.el().append(quiet)
sdk.stage.open('content')

quiet.onclick = () => {
  if (!latest) return
  sdk.message.edit(latest, '一夜無事。')
    .catch((error) => sdk.debug.log('被拒絕：', error.code))
}
```

#### 另見

[`sdk.message.send`](#sdk.message.send)、[`message:done`](#message:done)、[改寫最新的回覆](#edit)

### `message:new` {#message:new}

#### 名稱

`message:new` — 清單加入了一則訊息

#### 語法

```ts
sdk.on('message:new', (data: MessageEvent) => void)
```

#### 說明

每加入一則訊息發出一次：頁面打開或換對話時載入的每一則、之後載入的較舊訊息，以及每一則新訊息。這時泡泡還沒有畫出來。AI 的回覆開始時，`content` 是空的。

#### 參數

- `data` (`MessageEvent`)：這則訊息。
  - `id`：訊息在這個頁面上的名稱。頁面重新載入後就不同。
  - `role`：玩家是 `user`，AI 是 `ai`。
  - `content`：目前的文字，還沒有套用顯示規則。
  - `serverId`：AI 已完成的回覆在平台上的名稱，頁面重新載入後不變。玩家的訊息、開場白和還沒完成的回覆是 `null`。
  - `toolCall`：卡片工具的結果，和 `message:done` 相同。只有要求過工具、而且已完成的回覆才有。
  - `reason`：沒有結果的原因，和 `message:done` 相同。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 較晚登記的處理函式不會收到先前的事件。
- 聊天裡的提示，例如積分不足，不是訊息，不會發出事件。

#### 範例

```js
sdk.on('message:new', ({ id, role }) => sdk.debug.log(role, id))
```

#### 另見

[`message:mount`](#message:mount)、[`message:done`](#message:done)、[讀取 AI 寫的內容](#read)

### `message:mount` {#message:mount}

#### 名稱

`message:mount` — 訊息的泡泡畫好了

#### 語法

```ts
sdk.on('message:mount', (data: MessageEvent) => void)
```

#### 說明

每次泡泡進入頁面並準備好時發出：第一次畫出來時、AI 的回覆完成時，以及玩家捲動回到先前拿掉的泡泡時。較晚登記的處理函式，會收到目前在頁面上的每一個泡泡最後一次的事件。

#### 參數

- `data` (`MessageEvent`)：這則訊息，欄位和 `message:new` 相同。
  - 見 `message:new`。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 處理函式執行期間，`document.querySelector`、`document.querySelectorAll` 和 `document.getElementById` 會先找這個泡泡，不會傳回另一則訊息的內容。在 `await` 之後或計時器裡，會找整個頁面。
- 卡片先前在這則訊息的泡泡裡加的內容已經不在。
- 這些事件的順序不是故事的順序：玩家向上捲動時才會出現較早的訊息。

#### 範例

```js
sdk.on('message:mount', ({ role }) => {
  const body = document.querySelector('[data-chat="message-body"]')
  if (body) body.classList.toggle('from-player', role === 'user')
})
```

#### 另見

[`message:unmount`](#message:unmount)、[`message:new`](#message:new)、[在訊息泡泡裡加東西](#bubble)

### `message:stream` {#message:stream}

#### 名稱

`message:stream` — AI 又寫了一些內容

#### 語法

```ts
sdk.on('message:stream', (data: { id: string; role: 'user' | 'ai'; content: string }) => void)
```

#### 說明

AI 寫作期間，頁面每次收到新的文字時發出。發出幾次、每次多少字，都未保證。

#### 參數

- `data`：目前的訊息。
  - `id`：訊息在這個頁面上的名稱，和 `message:new` 相同。
  - `role`：`ai`。
  - `content`：到目前為止的全部文字，不只是新的部分。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 玩家關閉串流，或回答一次到齊時，沒有 `message:stream`，只有 `message:done`。
- 文字可能停在標籤或 JSON 的中間。有結構的文字必須在 `message:done` 讀取。

#### 範例

```js
sdk.on('message:stream', ({ content }) => sdk.debug.log(content.slice(-20)))
```

#### 另見

[`message:done`](#message:done)、[讀取 AI 寫的內容](#read)

### `message:done` {#message:done}

#### 名稱

`message:done` — 一則訊息完成了

#### 語法

```ts
sdk.on('message:done', (data: MessageDoneEvent) => void)
```

#### 說明

這個頁面上每一則完成的訊息發出一次。AI 的回覆在文字寫完、被玩家停止或中斷時發出。玩家的訊息只在隨頁面載入時發出，送出時沒有。較晚登記的處理函式，會收到仍在清單裡的每一則完成訊息的事件。

#### 參數

- `data` (`MessageDoneEvent`)：這則訊息，文字已經確定。
  - `id`：訊息在這個頁面上的名稱，和 `message:new` 相同。
  - `role`：玩家是 `user`，AI 是 `ai`。
  - `content`：最後的文字，還沒有套用顯示規則，可能是空的。
  - `serverId`：訊息在平台上的名稱，和 `message:new` 相同。
  - `toolCall`：送出訊息時指定的[卡片工具](tools.md#read)的結果。AI 沒有給出結果時是 `null`。沒有使用工具時沒有這個欄位。
  - `reason`：`toolCall` 是 `null` 的原因：`unsupported`、`missing`、`multiple_calls` 或 `interrupted`。
  - `reasonCode`：`reason` 的補充：連不上模型是 `service_unavailable`，回覆超過長度是 `output_limit`。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 每次打開頁面，舊訊息也會發出這個事件。卡片不得只憑它計數或發放獎勵。
- 離可見範圍很遠的訊息，泡泡不在頁面上。卡片必須在 `message:mount` 改變泡泡，而不是在這裡。

#### 範例

```js
sdk.on('message:done', ({ role, content }) => {
  if (role === 'ai') sdk.debug.log(content)
})
```

#### 另見

[`message:stream`](#message:stream)、[`message:mount`](#message:mount)、[`sdk.message.send`](#sdk.message.send)、[讀取 AI 寫的內容](#read)

### `message:unmount` {#message:unmount}

#### 名稱

`message:unmount` — 訊息的泡泡被拿掉了

#### 語法

```ts
sdk.on('message:unmount', (data: MessageEvent) => void)
```

#### 說明

泡泡離開頁面之前發出：訊息被移除或替換、換到另一段對話，或玩家捲動到離它大約兩個畫面遠的地方。因為捲動而拿掉的泡泡，在玩家捲動回來時會重新畫出來，並再發出 `message:mount`。最後兩則訊息和正在寫的回覆，不會因為捲動而拿掉。

#### 參數

- `data` (`MessageEvent`)：這則訊息，欄位和 `message:new` 相同。
  - 見 `message:new`。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 屬於這個泡泡的計時器和動畫，卡片必須在這裡停止。

#### 範例

```js
const timers = new Map()

sdk.on('message:mount', ({ id }) => {
  clearInterval(timers.get(id))
  timers.set(id, setInterval(() => {}, 1000))
})

sdk.on('message:unmount', ({ id }) => {
  clearInterval(timers.get(id))
  timers.delete(id)
})
```

#### 另見

[`message:mount`](#message:mount)、[在訊息泡泡裡加東西](#bubble)

## 型別 {#types}

```ts
type CardToolCall = {
  name: string
  args: Record<string, unknown>
  valid: true
} | {
  name: string
  args: string
  valid: false
  error?: string
}
```

```ts
interface CardToolOutput {
  toolCall?: CardToolCall | null
  reason?: string
}
```

```ts
interface ClientMessage {
  role: 'user' | 'assistant'
  content: string
}
```

```ts
interface MessageDoneEvent extends MessageEvent {
  reasonCode?: 'service_unavailable' | 'output_limit'
}
```

```ts
interface MessageEvent extends CardToolOutput {
  id: string
  role: 'user' | 'ai'
  content: string
  serverId: string | null
}
```

```ts
interface MessageSendOptions {
  tool?: string
  as?: 'card'
  from?: {
    context: string
    instance?: string
    source?: string
  }
  batch?: string
  messages?: ClientMessage[]
}
```
