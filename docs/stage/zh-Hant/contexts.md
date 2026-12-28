# 一張卡裡有多個 AI

用 `sdk.context` 讓角色、陣營或裁判各自擁有一段 AI 對話，同時執行，並決定哪些內容進入聊天。

context 是卡片在聊天之外另外宣告的一段 AI 對話，有自己的指示、世界書和歷史，由腳本決定何時執行、告訴它什麼。適合兩種情況：某個角色只能依照你給的內容思考，例如不能看到玩家手牌的對手；或需要固定格式的答案。

context 寫的內容不會進入聊天，除非腳本自己放進去。

每個 context 也都會讀到卡片的人設、對話範例和玩家的人設。宣告了 `"playerPersona": "omit"` 時，不會讀到玩家的人設。不能讓某個 context 知道的祕密，不得寫在卡片的人設裡。要寫在只有需要知道的 context 使用的[世界書](https://cli.hearthroom.club/guides/card-folder/)，或放進呼叫時傳入的值。

要讓玩家選擇模型，或顯示費用，見 [context 的模型與費用](context-models.md)。

## 宣告一個 context {#declare}

context 放在卡片資料夾裡，由[綺夢社命令列工具](https://cli.hearthroom.club)上傳。每個 context 有一份宣告和一份預設。下面是一個會記得對話內容的 NPC。

`contexts/npc.json`：

```json
{
  "id": "npc",
  "name": "NPC",
  "preset": "contexts/npc.preset.json",
  "history": "append",
  "input": {
    "schema": {
      "type": "object",
      "properties": {
        "who": { "type": "string" },
        "line": { "type": "string" }
      },
      "required": ["who", "line"],
      "additionalProperties": false
    }
  },
  "maxOutputTokens": 800
}
```

`contexts/npc.preset.json`：

```json
{
  "schemaVersion": "hearthroom.st-preset.v1",
  "st": {
    "prompts": [
      { "identifier": "main", "role": "system", "content": "你是訊息裡指名的村民。用一到兩句口語回答。" },
      { "identifier": "chatHistory", "marker": true },
      { "identifier": "input", "role": "user", "content": "{{lastUserMessage}}" }
    ],
    "prompt_order": [
      {
        "character_id": 0,
        "order": [
          { "identifier": "main", "enabled": true },
          { "identifier": "chatHistory", "enabled": true },
          { "identifier": "input", "enabled": true }
        ]
      }
    ]
  },
  "selection": { "profileId": 0, "excludedEntryIds": [], "acceptedAdaptationIds": [], "excludedFields": [] }
}
```

傳給 `sdk.context.run` 的值會以 JSON 放在 `{{lastUserMessage}}` 的位置，必須符合 `input.schema`。

| 欄位 | 說明 |
|---|---|
| `id` | 1 到 64 個英文字母、數字、`_` 或 `-`，和檔名相同。`main` 保留給聊天本身。 |
| `name` | 顯示給玩家看的對話名稱，以 16 個字以內為宜。 |
| `preset` | 預設檔。複製上面那一份，再改 `main` 的文字。其中的 `{{user}}` 和 `{{char}}` 是玩家和角色的名稱。 |
| `history` | `append` 全部保留，太長時會整理成摘要；`window` 只留最近幾輪；`none` 每次都從頭開始。第四種見[共用事件流](channel.md)。 |
| `worldbooks` | 這個 context 可以使用的世界書名稱。 |
| `tools` | 可以用來作答的[卡片工具](tools.md)名稱。 |
| `include` | 加入別處看得到的文字，例如 `{ "from": "main", "turns": 4 }` 是聊天的最近四輪。 |
| `input` | 傳入值的 JSON Schema，以及 `maxBytes`（預設 16 KiB，最多 64 KiB）。 |
| `model` | `prefer` 推薦 1 到 5 個模型或系列；`family` 限定一個模型家族。都不寫時使用玩家的聊天模型。 |
| `contextBudget`、`maxOutputTokens` | 整個請求的空間（預設 64,000 tokens）與回答的空間（預設 2,048）。 |
| `maxChargePerCall` | 估價超過這個積分就拒絕呼叫。 |
| `thinking` | `off` 會在允許的模型上略過思考，回答較快。 |
| `stream` | `true` 讓腳本可以邊寫邊顯示。 |
| `voice` | `dialogue`（預設）用於台詞，`narrative` 用於敘述，`none` 用於純資料。 |
| `playerPersona` | `omit` 不提供玩家的人設，只保留名字。 |
| `playerLore` | `allow` 讓 context 使用玩家自己的世界書。`deny`（預設）不使用。 |
| `assembly` | `platform`（預設）：平台用 `preset` 和歷史組成對話。`client`：腳本每次呼叫都用 `messages` 傳入整段對話。歷史是 `channel` 時不能使用。 |
| `visible` | `false` 不讓玩家看到內容；呼叫次數與積分仍會顯示。 |

一張卡最多宣告 32 個 context。命令列工具會自動找到 `contexts/` 裡的檔案，其他檔案不需要列出它們。

## 執行並使用回答 {#run}

```js
async function talk(who, line) {
  if (!sdk.capabilities().contexts) return '莉娜點點頭。'
  try {
    const result = await sdk.context.run('npc', { who, line }, { instance: 'lina', label: '莉娜' })
    if (result.text) return result.text
    sdk.debug.log('沒有回覆：', result.status)
  } catch (error) {
    sdk.debug.log('被拒絕：', error.code)
  }
  return '莉娜沒有回答。'
}

talk('莉娜', '橋通了嗎？').then((reply) => {
  sdk.stage.el().textContent = reply
  sdk.stage.open('content')
})
```

只有呼叫沒有開始時，`run` 才會拒絕，這時不扣積分。開始之後一律會完成，由 `status` 說明結果：

| `status` | 發生了什麼 |
|---|---|
| `complete` | 回答寫完了。 |
| `interrupted` | 回答中斷。`text` 是已經寫出的部分；因為空間用完時，`reasonCode` 是 `output_limit`。 |
| `stopped` | 卡片或玩家停止了它。 |
| `failed` | 沒有回答。模型沒有使用必須使用的工具時，`reasonCode` 是 `forced_tool_missing`。 |
| `moderated` | 回答沒有提供。 |
| `discarded` | 對話已經改變，這個回答不再屬於它。 |

`charged` 是這次使用的積分。`settled` 是 `false` 時，數字還可能改變。

## 讓每個角色有自己的記憶 {#instances}

一份宣告可以供很多角色使用。每個角色傳入不同的 `instance`，就會各自保留歷史。

```js
const villagers = { lina: '莉娜', theo: '西奧' }

function ask(key, line) {
  return sdk.context.run('npc', { who: villagers[key], line }, { instance: key, label: villagers[key] })
}

async function askEveryone(line) {
  const results = await Promise.allSettled(Object.keys(villagers).map((key) => ask(key, line)))
  return results.map((r) => (r.status === 'fulfilled' ? r.value.text : ''))
}

askEveryone('誰敲了鐘？').then((lines) => sdk.debug.log(lines))
```

同一個實例一次只執行一個呼叫；不同實例可以同時執行，一段對話最多 16 個。一段對話最多 256 個實例，每份宣告 64 個。

`label` 和 `worldbooks` 在實例第一次使用時就固定，之後傳入不同的值會以 `CONTEXT_UNAVAILABLE` 拒絕。

歷史屬於這段對話。玩家改寫或回到先前的訊息時，實例在那則訊息之後記下的內容也會一併移除。複製出來的對話，會帶著一份歷史的複本開始。

## 邊寫邊顯示 {#stream}

在宣告裡寫 `"stream": true`，`onDelta` 就會收到每一段新的文字，以及到目前為止的全文。

```js
const line = document.createElement('p')
const stop = document.createElement('button')
stop.textContent = '停止'
sdk.stage.el().append(line, stop)
sdk.stage.open('content')

const control = new AbortController()
stop.onclick = () => control.abort()

sdk.context.run('npc', { who: '莉娜', line: '說說那條河。' }, {
  instance: 'lina',
  signal: control.signal,
  onDelta: (piece, text) => { line.textContent = text },
}).then((result) => {
  line.textContent = result.text
  stop.remove()
}).catch((error) => {
  stop.remove()
  sdk.debug.log('被拒絕：', error.code)
})
```

停止之後，`run` 會以 `status: 'stopped'` 完成，已經寫出的部分照常扣積分。

## 把結果放進聊天 {#into-chat}

平台不會替你複製任何內容到聊天。可以選一種做法：

- 當成訊息送出：`sdk.message.send(text, { as: 'card', from: { context: 'npc', instance: 'lina' } })`。頁面會標明是卡片送出的，聊天裡的 AI 把它當成玩家訊息來回覆。
- 用 [`sdk.state.set`](state.md#sdk.state.set) 改變卡片的數值，不使用 AI，也不扣積分。
- 當成值傳給另一個 context。

不能顯示成聊天裡 AI 的回覆。

## 自己組出聊天的請求 {#main}

卡片也可以自己決定聊天裡的 AI 讀到什麼。在 `card.json` 宣告：

```json
{ "main": { "assembly": "client" } }
```

再用 [`sdk.main.onCompose`](#sdk.main.onCompose) 登記處理函式。平台仍會加上預設、世界書和工具，但不再加入聊天歷史，也不會整理成摘要。這種卡片不能使用「繼續回覆」和 Agent 模式，重新生成會送出同樣的訊息。

## 重試而不重複扣積分 {#retry}

回答途中斷線，頁面會自己接回。呼叫被拒絕時，替每一步準備自己的 `idempotencyKey` 再送一次：如果第一次其實已經開始，就會拿回那一次的回答，只扣一次。

```js
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function runOnce(key, id, vars, options) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await sdk.context.run(id, vars, { ...options, idempotencyKey: key })
    } catch (error) {
      if (attempt === 2 || !['NETWORK', 'RATE_LIMITED', 'PAUSED'].includes(error.code)) throw error
      await wait((error.data?.retryAfter ?? 2) * 1000)
    }
  }
}

runOnce('turn-12-lina', 'npc', { who: '莉娜', line: '輪到你了。' }, { instance: 'lina' })
  .catch((error) => sdk.debug.log('被拒絕：', error.code))
```

一個 key 只屬於一組值。用在不同的值會得到 `BUSY`，所以新的一步要用新的 key。

## 不洩漏祕密階段 {#secret}

頁面會用泡泡顯示目前有幾個呼叫在進行。在身分隱藏的遊戲裡，它出現的時機可能洩漏劇情。

```js
if (sdk.capabilities().runningBubble) {
  sdk.context.showRunning(false).catch((error) => sdk.debug.log('被拒絕：', error.code))
}
```

每次卡片開始時都要呼叫一次，而且整個階段都要在畫面上放自己的停止按鈕。玩家仍可以從「更多」選單的卡片操作紀錄停止全部呼叫。

隱藏不等於保護。腳本可以讀到 context 寫的內容，打開瀏覽器開發者工具的人也可以。

## 常見錯誤 {#mistakes}

- **沒有先檢查就呼叫。** `sdk.capabilities().contexts` 是 `false` 時，這裡的每個呼叫都會得到 `NOT_SUPPORTED`。要準備一個不用 AI 的版本。
- **只處理 `complete`。** 中斷的回答仍可能值得顯示。先看 `text`；只有完整的回答或有效的工具呼叫，才用來改變遊戲狀態。
- **每一回合都查 `models`。** 查一次就好，把結果留著。
- **定時重讀整段歷史。** 保留上一次的 `nextAfterSeq`，在呼叫結束時只讀之後的部分。
- **對話還不存在就呼叫。** 沒有開場白的卡片，在玩家送出第一則訊息之前沒有對話，呼叫會以 `CONTEXT_UNAVAILABLE` 拒絕。
- **對同一個實例同時呼叫幾次 `run`。** 第二次會得到 `BUSY`。等第一次結束，或改用另一個實例。

## 參考 {#reference}

### `sdk.context.run` {#sdk.context.run}

#### 名稱

`sdk.context.run` — 執行一次 context，等待回答

#### 語法

```ts
sdk.context.run(id: string, vars: Record<string, unknown>, options?: ContextRunOptions): Promise<ContextRunResult>
```

#### 說明

把 `vars` 送給一個已宣告 context 的一個實例，等到回答結束。第一次呼叫會建立這個實例。

這是非同步呼叫，分成兩個階段：

1. 平台檢查這次呼叫。拒絕時，Promise 會被拒絕，不會留下紀錄，也不扣積分。
2. AI 作答。從這裡開始，Promise 一律會完成，由 `status` 說明呼叫如何結束。問題與回答會加進這個實例的歷史。

一個實例一次只執行一個呼叫。不同實例的呼叫同時執行，結束的先後未保證。回答途中斷線時，頁面會接回同一個呼叫。頁面關閉後，呼叫仍會繼續並扣積分，回答可以用 `sdk.context.list` 讀取。

#### 參數

- `id` (`string`)：宣告裡的 `id`。
- `vars` (`Record<string, unknown>`)：這次呼叫的值，必須是一般物件，並符合宣告裡的 `input.schema`。
- `options` (`ContextRunOptions`, 可省略)：如何執行這次呼叫。
  - `instance`：實例的 key：1 到 64 個英文字母、數字、`_` 或 `-`。省略時使用這個 context 的預設實例。
  - `source`：宣告這個 context 的 DLC 的 `workshopId`。省略時是卡片本身。
  - `label`：實例在畫面上的名稱，最多 24 個字。第一次呼叫時固定。
  - `worldbooks`：世界書名稱，從宣告裡的世界書挑選，最多 64 個。第一次呼叫時固定。省略時使用全部。
  - `batch`：`sdk.batch.open` 的 `batchId`。這次呼叫由那筆預算支付。
  - `messages`：整段對話，只用於宣告了 `"assembly": "client"` 的 context：1 到 1000 則，合計最多 1 MiB，最後一則必須是有內容的 `user` 訊息。
  - `tool`：用來作答的已宣告工具。context 只宣告一個工具時可以省略。
  - `idempotencyKey`：1 到 128 個英文字母、數字、`.`、`:`、`_` 或 `-`。用過的 key 會傳回原本那次呼叫，不會再開始一次。省略時使用新的 key。
  - `resume`：隨這次呼叫保存的純 JSON 接續紀錄，直到卡片確認存檔為止（尚未開放）。
  - `onDelta`：收到每一段新的文字，以及到目前為止的全文。只有宣告裡有 `"stream": true` 時才會被呼叫。
  - `signal`：`AbortSignal`。中止時停止這次呼叫，效果和 `sdk.context.stop` 相同。

#### 回傳值

Promise。呼叫結束且積分結算後完成。

- `callId`：這次呼叫的 id。
- `status`：`complete`、`interrupted`、`stopped`、`failed`、`moderated` 或 `discarded`，見[執行並使用回答](#run)。
- `text`：回答，或已經寫出的部分。沒有時是空字串。
- `charged`：這次使用的積分。
- `settled`：頁面在積分結算前失去連線時是 `false`，這時 `charged` 還可能改變。
- `toolCall`：AI 作答用的工具：`name`、`args` 與 `valid`。必須使用工具卻沒有使用時是 `null`。
- `reason`：`toolCall` 是 `null` 的原因：`missing`、`multiple_calls`、`interrupted`、`unsupported` 或 `service_unavailable`。
- `reasonCode`：回答的空間用完時是 `output_limit`；AI 沒有使用必須使用的工具時是 `forced_tool_missing`。
- `inputTokens`：AI 讀取的 tokens 數，已知時才有。
- `cachedTokens`：其中從快取讀取的數量，已知時才有。
- `blankReply`：AI 結束卻什麼都沒寫時才有：`free` 是這次有沒有免扣積分，`remaining` 是玩家今天還剩幾次免扣積分，`resetsAt` 是次數重新計算的時間。
- `effective`：實際使用的 `thinking` 與 `maxOutputTokens`，已知時才有。
- `warnings`：模型沒有照做的宣告設定：`field`、`requested`、`applied` 與 `reason`。`reason` 只供除錯，卡片不需要處理。
- `resumeStored`：平台是否已隨這次呼叫保存 `options.resume`（尚未開放）。

#### 錯誤

- `BATCH_CLOSED`：批次已經關閉或過期。
- `BUSY`：這個實例還在作答或結算。
- `BUSY`：這段對話已經有 16 個呼叫在執行。
- `BUSY`：`idempotencyKey` 之前用在不同的值。
- `BUSY`：玩家正在切換 DLC。切換和重新載入都結束後才能呼叫。
- `CHARGE_LIMIT`：估價高於宣告裡的 `maxChargePerCall`。
- `CONTEXT_UNAVAILABLE`：卡片沒有宣告這個 context，或 `source` 的 DLC 沒有啟用。
- `CONTEXT_UNAVAILABLE`：`tool` 不在宣告的工具裡。
- `CONTEXT_UNAVAILABLE`：實例已經存在，而 `label` 或 `worldbooks` 不同。
- `CONTEXT_UNAVAILABLE`：頁面還沒有對話，或呼叫被接受之前玩家換到另一段對話。
- `INSUFFICIENT`：玩家的積分不到這次呼叫的估價，或批次剩下的積分不到這次的 `maxCharge`。沒有使用批次時，幾個呼叫裡可能有一個被拒絕，其他的照常執行。
- `INVALID_ARGS`：參數不合規則、太大，或 `options` 有不存在的名稱。
- `INVALID_ARGS`：`vars` 不符合 `input.schema`，或超過 `input.maxBytes`。
- `INVALID_ARGS`：需要 `messages` 的 context 沒有附上，或不接受的 context 附了。
- `INVALID_ARGS`：`signal` 在呼叫之前已經中止。
- `LIMIT_REACHED`：這段對話已經有 256 個實例，或這份宣告已經有 64 個。
- `LIMIT_REACHED`：指示與這次的內容放不進 `contextBudget`。
- `MODEL_UNSUPPORTED`：玩家的模型不能使用這個 context 需要的工具。
- `NETWORK`：試了三次仍連不上平台，或平台暫時無法接受呼叫。這時無法得知呼叫有沒有開始，要用同一個 `idempotencyKey` 再送一次。
- `NOT_SUPPORTED`：頁面沒有 context，或平台已經把它關閉。
- `PAUSED`：卡片長時間呼叫得太頻繁。這段對話在 `error.data.retryAfter` 秒內不接受新的呼叫。
- `RATE_LIMITED`：短時間內開始太多呼叫。過 `error.data.retryAfter` 秒再試。

#### 限制

- `vars`：寫成 JSON 最多 64 KiB，並受宣告裡的 `input.maxBytes` 限制，沒有寫時是 16 KiB。
- 一段對話最多同時執行 16 個呼叫，每個實例一個。
- 一段對話最多 256 個實例，每份宣告 64 個。

#### 版本

- 2026-11-17 起提供。

檢查 `sdk.capabilities().contexts`。是 `false` 時，這個頁面沒有 context，方法會以 `NOT_SUPPORTED` 拒絕。

#### 注意

- 回答不會加進聊天，見[把結果放進聊天](#into-chat)。
- 每一種 `status` 的 `charged` 都可能大於 0。停止或中斷之前 AI 已經寫出的部分會扣積分。
- 被拒絕的呼叫不扣積分；只有 `NETWORK` 時無法得知呼叫有沒有開始。
- 宣告裡沒有 `"stream": true` 時，`onDelta` 不會收到任何內容，文字隨結果一起到。

#### 範例

```js
async function greet() {
  try {
    const result = await sdk.context.run('npc', { who: '莉娜', line: '早安。' }, { instance: 'lina', label: '莉娜' })
    sdk.debug.log(result.status, result.text, result.charged)
  } catch (error) {
    sdk.debug.log('被拒絕：', error.code)
  }
}

greet()
```

#### 另見

[`sdk.context.stop`](#sdk.context.stop)、[`sdk.context.list`](#sdk.context.list)、[`sdk.context.quote`](context-models.md#sdk.context.quote)、[`sdk.batch.open`](context-models.md#sdk.batch.open)、[執行並使用回答](#run)、[重試而不重複扣積分](#retry)

### `sdk.context.stop` {#sdk.context.stop}

#### 名稱

`sdk.context.stop` — 停止執行中的呼叫

#### 語法

```ts
sdk.context.stop(callId: string): Promise<void>
```

#### 說明

要求平台停止一次呼叫。這是非同步呼叫，不等回答結束就完成：那次呼叫的 `sdk.context.run` 隨後以 `status: 'stopped'` 完成。回答先寫完時，`status` 是 `complete`。

停止已經結束的呼叫也算成功，不會改變任何內容。

#### 參數

- `callId` (`string`)：`run` 結果裡的 `callId`，或 `sdk.context.list` 條目裡的 `callId`。

#### 回傳值

Promise。平台接受要求之後完成，不帶值。

#### 錯誤

- `CONTEXT_UNAVAILABLE`：這段對話沒有這次呼叫。
- `INVALID_ARGS`：`callId` 不是字串、是空的，或不是呼叫的 id。
- `NETWORK`：請求失敗，或沒有收到回應。卡片可以再要求一次。
- `NOT_SUPPORTED`：頁面沒有 context，或平台已經把它關閉。
- `RATE_LIMITED`：短時間內呼叫太多次。這次呼叫沒有做任何事。有 `error.data.retryAfter` 時，等那麼多秒再試。

#### 版本

- 2026-11-17 起提供。

檢查 `sdk.capabilities().contexts`。是 `false` 時，這個頁面沒有 context，方法會以 `NOT_SUPPORTED` 拒絕。

#### 注意

- 停止之前寫出的部分會扣積分。還沒出現任何思考或文字就停止，不扣積分。
- `run` 在呼叫結束後才傳回 `callId`。要停止這個頁面自己開始的呼叫，卡片必須把 `signal` 傳給 `run`。

#### 範例

```js
async function stopAll() {
  const { entries } = await sdk.context.list('npc', { instance: 'lina', limit: 100 })
  for (const entry of entries) if (entry.status === 'streaming') await sdk.context.stop(entry.callId)
}

stopAll().catch((error) => sdk.debug.log('被拒絕：', error.code))
```

#### 另見

[`sdk.context.run`](#sdk.context.run)、[邊寫邊顯示](#stream)

### `sdk.context.list` {#sdk.context.list}

#### 名稱

`sdk.context.list` — 讀取一個實例的歷史

#### 語法

```ts
sdk.context.list(id: string, options?: { instance?: string; source?: string; afterSeq?: number; limit?: number }): Promise<{ entries: ContextEntry[]; nextAfterSeq: number }>
```

#### 說明

傳回一個實例在這段對話裡記下的條目，由舊到新。這是非同步呼叫，不使用 AI，也不扣積分。宣告了 `"visible": false` 的 context 也讀得到。

#### 參數

- `id` (`string`)：宣告裡的 `id`。
- `options` (可省略)：要讀哪些條目。
  - `instance`：實例的 key：1 到 64 個英文字母、數字、`_` 或 `-`。省略時使用這個 context 的預設實例。
  - `source`：宣告這個 context 的 DLC 的 `workshopId`。省略時是卡片本身。
  - `afterSeq`：只讀 `seq` 比它大的條目。省略時是 0，從頭開始。
  - `limit`：1 到 100 條。省略時是 50。

#### 回傳值

Promise，值是一頁條目。

- `entries`：條目。`afterSeq` 之後沒有紀錄時是空陣列。
- `entries.seq`：條目在這個實例裡的編號。只會變大，中間可能有缺號。
- `entries.role`：`user` 是告訴 context 的內容，`assistant` 是它的回答。
- `entries.content`：文字內容。
- `entries.vars`：那次呼叫的 `vars`。
- `entries.status`：執行中是 `streaming`。結束後代表呼叫如何結束，和 `run` 相同。
- `entries.callId`：那次呼叫的 id。
- `entries.anchorSeq`：寫下這一條時，聊天進行到的位置。
- `entries.charged`：那次呼叫使用的積分。
- `entries.settled`：`charged` 還可能改變時是 `false`。
- `entries.toolCall`：AI 作答用的工具，和 `run` 相同，並附 `reason` 與 `reasonCode`。
- `nextAfterSeq`：讀下一頁時傳給 `afterSeq` 的值。

#### 錯誤

- `CONTEXT_UNAVAILABLE`：卡片沒有宣告這個 context，或 `source` 的 DLC 沒有啟用。
- `CONTEXT_UNAVAILABLE`：頁面還沒有對話。
- `INVALID_ARGS`：`id`、`instance` 或 `source` 不合規則，或 `options` 有不存在的名稱，例如 `instnace`。
- `INVALID_ARGS`：`afterSeq` 不是從 0 開始的整數，或 `limit` 超出範圍。
- `NETWORK`：請求失敗，或沒有收到回應。
- `NOT_SUPPORTED`：頁面沒有 context，或平台已經把它關閉。
- `RATE_LIMITED`：短時間內呼叫太多次。這次呼叫沒有做任何事。有 `error.data.retryAfter` 時，等那麼多秒再試。

#### 版本

- 2026-11-17 起提供。

檢查 `sdk.capabilities().contexts`。是 `false` 時，這個頁面沒有 context，方法會以 `NOT_SUPPORTED` 拒絕。

#### 注意

- 要持續讀取一個實例，卡片必須保留 `nextAfterSeq`，在呼叫結束時再讀，不得定時重讀。

#### 範例

```js
let last = 0
async function readNew() {
  const { entries, nextAfterSeq } = await sdk.context.list('npc', { instance: 'lina', afterSeq: last })
  last = nextAfterSeq || last
  return entries.filter((entry) => entry.role === 'assistant').map((entry) => entry.content)
}

readNew()
  .then((lines) => sdk.debug.log(lines))
  .catch((error) => sdk.debug.log('被拒絕：', error.code))
```

#### 另見

[`sdk.context.instances`](#sdk.context.instances)、[`sdk.context.truncate`](#sdk.context.truncate)

### `sdk.context.instances` {#sdk.context.instances}

#### 名稱

`sdk.context.instances` — 列出這段對話的實例

#### 語法

```ts
sdk.context.instances(): Promise<ContextInstanceSummary[]>
```

#### 說明

傳回這段對話用過的每一個實例，包括卡片和它的 DLC 的。這是非同步呼叫，不使用 AI，也不扣積分。宣告了 `"visible": false` 的 context 不在清單裡。

#### 回傳值

Promise，值是陣列；還沒有執行過 context 時是空陣列。順序未保證。

- `context`：宣告裡的 `id`。
- `instance`：實例的 key。預設實例是空字串。
- `source`：`card`，或 DLC 的 `workshopId`。
- `name`：宣告裡的 `name`。
- `label`：第一次呼叫時的 `label`，有的話才有。
- `active`：正在作答時是 `true`。
- `lastStatus`：上一次呼叫如何結束，和 `run` 相同。
- `callCount`：呼叫過幾次。
- `charged`：這些呼叫使用的積分。

#### 錯誤

- `CONTEXT_UNAVAILABLE`：頁面還沒有對話。
- `NETWORK`：請求失敗，或沒有收到回應。
- `NOT_SUPPORTED`：頁面沒有 context，或平台已經把它關閉。
- `RATE_LIMITED`：短時間內呼叫太多次。這次呼叫沒有做任何事。有 `error.data.retryAfter` 時，等那麼多秒再試。

#### 版本

- 2026-11-17 起提供。

檢查 `sdk.capabilities().contexts`。是 `false` 時，這個頁面沒有 context，方法會以 `NOT_SUPPORTED` 拒絕。

#### 範例

```js
sdk.context.instances()
  .then((list) => sdk.debug.log(list.map((item) => `${item.label || item.instance}：${item.charged}`)))
  .catch((error) => sdk.debug.log('被拒絕：', error.code))
```

#### 另見

[`sdk.context.list`](#sdk.context.list)、[`sdk.context.drop`](#sdk.context.drop)

### `sdk.context.truncate` {#sdk.context.truncate}

#### 名稱

`sdk.context.truncate` — 移除歷史的後段

#### 語法

```ts
sdk.context.truncate(id: string, afterSeq: number, options?: { instance?: string; source?: string }): Promise<{ keptSeq: number }>
```

#### 說明

保留一個實例到 `afterSeq` 為止的條目，移除之後的。下一次呼叫不再知道這些內容。聊天和其他實例不受影響。

這是非同步呼叫。實例正在作答時，平台會先停止那次呼叫，等積分結算。

#### 參數

- `id` (`string`)：宣告裡的 `id`。
- `afterSeq` (`number`)：要保留的最後一條的 `seq`。`0` 會移除全部。
- `options` (可省略)：哪一個實例。
  - `instance`：實例的 key：1 到 64 個英文字母、數字、`_` 或 `-`。省略時使用這個 context 的預設實例。
  - `source`：宣告這個 context 的 DLC 的 `workshopId`。省略時是卡片本身。

#### 回傳值

Promise。條目移除之後完成。

- `keptSeq`：實際採用的 `afterSeq`。

#### 錯誤

- `BUSY`：執行中的呼叫沒有及時結束。沒有移除任何內容，可以再試一次。
- `CONTEXT_UNAVAILABLE`：卡片沒有宣告這個 context，或 `source` 的 DLC 沒有啟用。
- `CONTEXT_UNAVAILABLE`：這個實例從來沒有使用過，或頁面還沒有對話。
- `INVALID_ARGS`：`id`、`instance` 或 `source` 不合規則，或 `options` 有不存在的名稱，例如 `instnace`。
- `INVALID_ARGS`：`afterSeq` 不是從 0 開始的整數。
- `NETWORK`：請求失敗，或沒有收到回應。
- `NOT_SUPPORTED`：頁面沒有 context，或平台已經把它關閉。
- `RATE_LIMITED`：短時間內呼叫太多次。這次呼叫沒有做任何事。有 `error.data.retryAfter` 時，等那麼多秒再試。

#### 版本

- 2026-11-17 起提供。

檢查 `sdk.capabilities().contexts`。是 `false` 時，這個頁面沒有 context，方法會以 `NOT_SUPPORTED` 拒絕。

#### 注意

- 移除的條目無法復原，已扣的積分不會退回。
- 實例的 `label` 和 `worldbooks` 不變。要改變它們，用 `sdk.context.drop`。

#### 範例

```js
async function takeBack() {
  const { entries } = await sdk.context.list('npc', { instance: 'lina' })
  const question = entries.filter((entry) => entry.role === 'user').at(-1)
  if (question) await sdk.context.truncate('npc', question.seq - 1, { instance: 'lina' })
}

takeBack().catch((error) => sdk.debug.log('被拒絕：', error.code))
```

#### 另見

[`sdk.context.list`](#sdk.context.list)、[`sdk.context.drop`](#sdk.context.drop)

### `sdk.context.drop` {#sdk.context.drop}

#### 名稱

`sdk.context.drop` — 刪除一個實例

#### 語法

```ts
sdk.context.drop(id: string, options?: { instance?: string; source?: string }): Promise<void>
```

#### 說明

刪除一個實例，連同它的歷史、`label` 和 `worldbooks`。之後用同一個 key 呼叫 `run` 會建立新的實例。刪除的實例不再計入實例數量。

這是非同步呼叫。實例正在作答時，平台會先停止那次呼叫，等積分結算。

#### 參數

- `id` (`string`)：宣告裡的 `id`。
- `options` (可省略)：哪一個實例。
  - `instance`：實例的 key：1 到 64 個英文字母、數字、`_` 或 `-`。省略時使用這個 context 的預設實例。
  - `source`：宣告這個 context 的 DLC 的 `workshopId`。省略時是卡片本身。

#### 回傳值

Promise。實例刪除之後完成，不帶值。

#### 錯誤

- `BUSY`：執行中的呼叫沒有及時結束，可以再試一次。
- `CONTEXT_UNAVAILABLE`：卡片沒有宣告這個 context，或 `source` 的 DLC 沒有啟用。
- `CONTEXT_UNAVAILABLE`：這個實例從來沒有使用過，或頁面還沒有對話。
- `INVALID_ARGS`：`id`、`instance` 或 `source` 不合規則，或 `options` 有不存在的名稱，例如 `instnace`。
- `NETWORK`：請求失敗，或沒有收到回應。
- `NOT_SUPPORTED`：`sdk.capabilities().channels` 是 `false`。
- `RATE_LIMITED`：短時間內呼叫太多次。這次呼叫沒有做任何事。有 `error.data.retryAfter` 時，等那麼多秒再試。

#### 版本

- 2026-12-19 起提供。

檢查 `sdk.capabilities().channels`。是 `false` 時，用 `sdk.context.truncate` 傳 `0` 可以清空歷史，但實例還在。

#### 注意

- 刪除的實例無法復原，已扣的積分不會退回。

#### 範例

```js
if (sdk.capabilities().channels) {
  sdk.context.drop('npc', { instance: 'lina' }).catch((error) => sdk.debug.log('被拒絕：', error.code))
}
```

#### 另見

[`sdk.context.truncate`](#sdk.context.truncate)、[`sdk.context.instances`](#sdk.context.instances)

### `sdk.context.showRunning` {#sdk.context.showRunning}

#### 名稱

`sdk.context.showRunning` — 顯示或隱藏執行中的泡泡

#### 語法

```ts
sdk.context.showRunning(visible: boolean): Promise<void>
```

#### 說明

頁面用一個泡泡告訴玩家目前有幾個呼叫在執行，這個方法顯示或隱藏它。呼叫本身不受影響。設定維持到頁面重新整理為止，之後泡泡會再次顯示。

#### 參數

- `visible` (`boolean`)：`false` 隱藏泡泡，`true` 顯示。

#### 回傳值

Promise。頁面改變之後完成，不帶值。

#### 錯誤

- `INVALID_ARGS`：`visible` 不是 `true` 或 `false`。
- `NOT_SUPPORTED`：`sdk.capabilities().runningBubble` 是 `false`。

#### 版本

- 2026-12-24 起提供。

檢查 `sdk.capabilities().runningBubble`。是 `false` 時，泡泡一律顯示。

#### 注意

- 卡片因為呼叫太頻繁而被暫停（`PAUSED`）時，隱藏的泡泡仍會出現。
- 隱藏泡泡時，卡片必須顯示自己的停止按鈕。玩家也可以從「更多」選單的卡片操作紀錄停止全部呼叫。

#### 範例

```js
if (sdk.capabilities().runningBubble) {
  sdk.context.showRunning(false).catch((error) => sdk.debug.log('被拒絕：', error.code))
}
```

#### 另見

[`sdk.context.stop`](#sdk.context.stop)、[不洩漏祕密階段](#secret)

### `sdk.main.onCompose` {#sdk.main.onCompose}

#### 名稱

`sdk.main.onCompose` — 設定組出聊天請求的函式

#### 語法

```ts
sdk.main.onCompose(handler: ComposeHandler | null): void
```

#### 說明

為宣告了 `"main": { "assembly": "client" }` 的卡片登記 `handler`。玩家每次從輸入框送出訊息時，頁面會把文字交給 `handler`，再把它傳回的訊息送給聊天裡的 AI。

登記是同步的。再次呼叫會取代原本的函式，`null` 會移除。頁面最多等 `handler` 5 秒。函式丟出錯誤、超過時間，或傳回的訊息不合規則時，不會送出，也不扣積分；文字留在輸入框，玩家會看到簡短的提示。玩家在等待期間改了文字時，也不會送出。

#### 參數

- `handler` (`ComposeHandler | null`)：函式，收到文字，傳回訊息或訊息的 Promise；或 `null`。訊息的規則和 `sdk.context.run` 的 `messages` 相同：1 到 1000 則，合計最多 1 MiB，最後一則必須是有內容的 `user` 訊息。

#### 錯誤

- `INVALID_ARGS`：`handler` 不是函式，也不是 `null`。
- `NOT_SUPPORTED`：頁面沒有 context，或平台已經把它關閉。

#### 版本

- 2026-11-17 起提供。

檢查 `sdk.capabilities().contexts`。是 `false` 時，這個方法會丟出 `NOT_SUPPORTED`。

#### 注意

- 錯誤是直接丟出，不是被拒絕的 Promise。
- 沒有宣告 `"assembly": "client"` 的卡片不得登記函式，否則平台會拒絕玩家的訊息。
- `sdk.message.send` 不會呼叫這個函式，要在那裡傳入 `messages`。

#### 範例

```js
const turns = []

function compose(text) {
  return [...turns.slice(-20), { role: 'user', content: text }]
}

try {
  sdk.main.onCompose(compose)
} catch (error) {
  sdk.debug.log('被拒絕：', error.code)
}
```

#### 另見

[`sdk.message.send`](messages.md#sdk.message.send)、[`sdk.context.run`](#sdk.context.run)、[自己組出聊天的請求](#main)

## 型別 {#types}

```ts
interface BlankReplyReport {
  free: boolean
  remaining: number
  resetsAt: string
}
```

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
type ComposeHandler = (text: string) => ClientMessage[] | Promise<ClientMessage[]>
```

```ts
interface ContextEffectiveSettings {
  thinking: 'off' | 'on'
  maxOutputTokens: number
}
```

```ts
interface ContextEntry extends ContextToolOutput {
  seq: number
  role: string
  content: string
  vars?: unknown
  status: string
  callId: string
  anchorSeq: number
  charged: number
  settled: boolean
}
```

```ts
interface ContextInstanceSummary extends ContextScope {
  name: string
  label?: string
  active: boolean
  lastStatus: string
  callCount: number
  charged: number
}
```

```ts
interface ContextRunOptions {
  instance?: string
  source?: string
  label?: string
  worldbooks?: string[]
  batch?: string
  messages?: ClientMessage[]
  tool?: string
  idempotencyKey?: string
  resume?: unknown
  onDelta?: (delta: string, text: string) => void
  signal?: AbortSignal
}
```

```ts
interface ContextRunResult extends ContextToolOutput {
  callId: string
  status: ContextStatus
  text: string
  charged: number
  settled: boolean
  inputTokens?: number
  cachedTokens?: number
  blankReply?: BlankReplyReport
  effective?: ContextEffectiveSettings
  warnings?: ContextSettingWarning[]
  resumeStored?: boolean
}
```

```ts
interface ContextScope {
  context: string
  instance: string
  source: string
}
```

```ts
interface ContextSettingWarning {
  code: ContextSettingWarningCode
  field: 'thinking' | 'maxOutputTokens'
  requested: string | number
  applied: string | number
  reason: ContextSettingWarningReason
}
```

```ts
type ContextSettingWarningCode = 'thinking_fallback' | 'max_output_tokens_adjusted'
```

```ts
type ContextSettingWarningReason = 'unprobed_off_tools' | 'off_tools_unsupported' | 'adaptive_model' | 'no_off_mode' | 'thinking_allowance' | 'model_ceiling'
```

```ts
type ContextStatus = "complete" | "interrupted" | "stopped" | "failed" | "moderated" | "discarded"
```

```ts
interface ContextToolOutput extends CardToolOutput {
  reasonCode?: 'output_limit' | 'forced_tool_missing'
}
```
