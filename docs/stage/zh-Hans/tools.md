# 卡片工具

让 AI 用检查过的数据作答，例如一步棋或一个分数，脚本可以直接使用。

卡片工具是一张由 AI 填写的表单。你声明有哪些字段，发送消息时要求 AI 填写，就会收到符合声明的对象。平台只检查答案，不会依照它做任何事；答案代表什么，由脚本决定。

## 声明工具 {#declare}

工具写在 `card.json`，由[绮梦社命令行工具](https://cli.hearthroom.club)上传：

```json
{
  "tools": [
    {
      "name": "report_turn",
      "description": "报告这一回合战斗的结果。",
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

| 字段 | 说明 |
|---|---|
| `name` | 1 到 64 个英文字母、数字或 `_`，开头必须是字母。`submit_reply`、`write_draft`、`finish_preparation` 和 `record_format_notes` 是保留的名称。 |
| `description` | 告诉 AI 何时填写、如何填写，最多 2 KiB。玩家看不到。 |
| `schema` | 答案的 JSON Schema 2020-12。最外层的类型是 `object`，最多 32 KiB。不接受指向其他文件的引用。 |

一张卡最多声明 16 个工具，合计 128 KiB。一次答案最多 64 KiB。

## 要求作答 {#ask}

```js
let waiting = false
const attack = document.createElement('button')
attack.textContent = '攻击'
sdk.stage.el().append(attack)
sdk.stage.open('content')

function toolOption() {
  const { tools, forcedTools } = sdk.model.get().capabilities
  const ready = sdk.message.capabilities().tools && tools === 'supported' && forcedTools === 'supported'
  return ready ? { tool: 'report_turn' } : undefined
}

attack.onclick = () => {
  waiting = true
  sdk.message.send('我攻击那匹狼。', toolOption()).catch((error) => {
    waiting = false
    sdk.debug.log('被拒绝：', error.code)
  })
}

sdk.on('message:done', ({ role, toolCall, content }) => {
  if (role !== 'ai' || !waiting) return
  waiting = false
  if (toolCall && toolCall.valid) sdk.debug.log('伤害：', toolCall.args.damage)
  else sdk.debug.log('只有文字：', content)
})
```

一条消息要求一个工具。玩家选择的模型必须支持工具；只收到普通文字时，卡片也必须能继续。不论有没有结果，费用都和普通回答相同。

需要 `waiting`，是因为每次打开页面，旧的回复都会带着结果再发出 `message:done`。

## 读取结果 {#read}

结果在 `message:done` 的 `toolCall`：

| `toolCall` | 说明 |
|---|---|
| `{ name, args, valid: true }` | `args` 是符合 schema 的对象。 |
| `{ name, args, valid: false, error }` | AI 有作答，但答案不符合。`args` 是答案的原文。 |
| `null` | 没有结果，原因在 `reason`。 |
| 没有这个字段 | 发送消息时没有指定工具。 |

| `error` | 说明 |
|---|---|
| `invalid_json` | 答案不是 JSON。 |
| `invalid_schema` | 答案不符合 schema。 |
| `unknown_tool` | AI 使用了没有声明的名称。 |
| `arguments_limit` | 答案超过 64 KiB。`args` 是空的。 |

| `reason` | 说明 |
|---|---|
| `unsupported` | 模型不支持工具，AI 用普通文字作答。 |
| `missing` | AI 没有填写工具。 |
| `multiple_calls` | AI 填写了不只一次，全部不采用。 |
| `interrupted` | 回复被停止或中断。 |

连不上模型时，`reasonCode` 是 `service_unavailable`；回复超过长度时是 `output_limit`。

AI 可以在结果之外另外写一段文字，放在 `content`，也可能是空的。

## 在 context 里使用工具 {#context}

[context](contexts.md#declare) 在 `tools` 列出可以使用的工具。`sdk.context.run` 会用同样的字段返回结果。

## 常见错误 {#mistakes}

- **同一个结果用了两次。** 打开页面时，旧的结果会再出现。只处理正在等待的回复，并保存新的状态。
- **相信答案的内容。** 平台只检查格式，不检查意义。这一步能不能走，要由脚本检查。
- **把 `args` 当成 HTML 显示。** 它是 AI 写的文字。要使用 `textContent`。
- **以为 AI 知道结果之后发生的事。** 平台不会告诉它。要把结果写进下一条消息，或写进[卡片数值](state.md)。

## 参考 {#reference}

### `sdk.message.capabilities` {#sdk.message.capabilities}

#### 名称

`sdk.message.capabilities` — 查询页面有没有卡片工具

#### 语法

```ts
sdk.message.capabilities(): { tools: boolean }
```

#### 说明

说明发送消息时，这个页面能做什么。这是同步调用。

#### 返回值

一个新的对象。

- `tools`：`sdk.message.send` 接受 `tool` 时是 `true`。

#### 错误

没有。

#### 版本

- 2026-11-16 起提供。

检查 `typeof sdk.message.capabilities === 'function'`。没有这个方法的页面没有卡片工具。

#### 注意

- 它不代表玩家的模型支持工具。模型的能力在 `sdk.model.get().capabilities`。

#### 示例

```js
sdk.debug.log('卡片工具：', sdk.message.capabilities().tools)
```

#### 另见

[`sdk.message.send`](messages.md#sdk.message.send)、[`message:done`](messages.md#message:done)、[要求作答](#ask)
