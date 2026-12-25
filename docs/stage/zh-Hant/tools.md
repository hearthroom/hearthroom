# 卡片工具

讓 AI 用檢查過的資料作答，例如一步棋或一個分數，腳本可以直接使用。

卡片工具是一張由 AI 填寫的表單。你宣告有哪些欄位，送出訊息時要求 AI 填寫，就會收到符合宣告的物件。平台只檢查答案，不會依照它做任何事；答案代表什麼，由腳本決定。

## 宣告工具 {#declare}

工具寫在 `card.json`，由[綺夢社命令列工具](https://cli.hearthroom.club)上傳：

```json
{
  "tools": [
    {
      "name": "report_turn",
      "description": "回報這一回合戰鬥的結果。",
      "schema": {
        "type": "object",
        "properties": {
          "result": { "type": "string", "enum": ["hit", "miss", "victory"] },
          "damage": { "type": "integer", "minimum": 0, "maximum": 20 }
        },
        "required": ["result", "damage"],
        "additionalProperties": false
      }
    }
  ]
}
```

| 欄位 | 說明 |
|---|---|
| `name` | 1 到 64 個英文字母、數字或 `_`，開頭必須是字母。`submit_reply`、`write_draft`、`finish_preparation` 和 `record_format_notes` 是保留的名稱。 |
| `description` | 告訴 AI 何時填寫、如何填寫，最多 2 KiB。玩家看不到。 |
| `schema` | 答案的 JSON Schema 2020-12。最外層的型別是 `object`，最多 32 KiB。不接受指向其他檔案的引用。 |

一張卡最多宣告 16 個工具，合計 128 KiB。一次答案最多 64 KiB。

## 要求作答 {#ask}

```js
let waiting = false
const attack = document.createElement('button')
attack.textContent = '攻擊'
sdk.stage.el().append(attack)
sdk.stage.open('content')

function toolOption() {
  const { tools, forcedTools } = sdk.model.get().capabilities
  const ready = sdk.message.capabilities().tools && tools === 'supported' && forcedTools === 'supported'
  return ready ? { tool: 'report_turn' } : undefined
}

attack.onclick = () => {
  waiting = true
  sdk.message.send('我攻擊那匹狼。', toolOption()).catch((error) => {
    waiting = false
    sdk.debug.log('被拒絕：', error.code)
  })
}

sdk.on('message:done', ({ role, toolCall, content }) => {
  if (role !== 'ai' || !waiting) return
  waiting = false
  if (toolCall && toolCall.valid) sdk.debug.log('傷害：', toolCall.args.damage)
  else sdk.debug.log('只有文字：', content)
})
```

一則訊息要求一個工具。玩家選擇的模型必須支援工具；只收到一般文字時，卡片也必須能繼續。不論有沒有結果，費用都和一般回答相同。

需要 `waiting`，是因為每次打開頁面，舊的回覆都會帶著結果再發出 `message:done`。

## 讀取結果 {#read}

結果在 `message:done` 的 `toolCall`：

| `toolCall` | 說明 |
|---|---|
| `{ name, args, valid: true }` | `args` 是符合 schema 的物件。 |
| `{ name, args, valid: false, error }` | AI 有作答，但答案不符合。`args` 是答案的原文。 |
| `null` | 沒有結果，原因在 `reason`。 |
| 沒有這個欄位 | 送出訊息時沒有指定工具。 |

| `error` | 說明 |
|---|---|
| `invalid_json` | 答案不是 JSON。 |
| `invalid_schema` | 答案不符合 schema。 |
| `unknown_tool` | AI 使用了沒有宣告的名稱。 |
| `arguments_limit` | 答案超過 64 KiB。`args` 是空的。 |

| `reason` | 說明 |
|---|---|
| `unsupported` | 模型不支援工具，AI 用一般文字作答。 |
| `missing` | AI 沒有填寫工具。 |
| `multiple_calls` | AI 填寫了不只一次，全部不採用。 |
| `interrupted` | 回覆被停止或中斷。 |

連不上模型時，`reasonCode` 是 `service_unavailable`；回覆超過長度時是 `output_limit`。

AI 可以在結果之外另外寫一段文字，放在 `content`，也可能是空的。

## 在 context 裡使用工具 {#context}

[context](contexts.md#declare) 在 `tools` 列出可以使用的工具。`sdk.context.run` 會用同樣的欄位傳回結果。

## 常見錯誤 {#mistakes}

- **同一個結果用了兩次。** 打開頁面時，舊的結果會再出現。只處理正在等待的回覆，並儲存新的狀態。
- **相信答案的內容。** 平台只檢查格式，不檢查意義。這一步能不能走，要由腳本檢查。
- **把 `args` 當成 HTML 顯示。** 它是 AI 寫的文字。要使用 `textContent`。
- **以為 AI 知道結果之後發生的事。** 平台不會告訴它。要把結果寫進下一則訊息，或寫進[卡片數值](state.md)。

## 參考 {#reference}

### `sdk.message.capabilities` {#sdk.message.capabilities}

#### 名稱

`sdk.message.capabilities` — 查詢頁面有沒有卡片工具

#### 語法

```ts
sdk.message.capabilities(): { tools: boolean }
```

#### 說明

說明送出訊息時，這個頁面能做什麼。這是同步呼叫。

#### 回傳值

一個新的物件。

- `tools`：`sdk.message.send` 接受 `tool` 時是 `true`。

#### 錯誤

沒有。

#### 版本

- 2026-11-16 起提供。

檢查 `typeof sdk.message.capabilities === 'function'`。沒有這個方法的頁面沒有卡片工具。

#### 注意

- 它不代表玩家的模型支援工具。模型的能力在 `sdk.model.get().capabilities`。

#### 範例

```js
sdk.debug.log('卡片工具：', sdk.message.capabilities().tools)
```

#### 另見

[`sdk.message.send`](messages.md#sdk.message.send)、[`message:done`](messages.md#message:done)、[要求作答](#ask)
