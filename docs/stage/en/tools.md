# Card tools

Let the AI answer with checked data, such as a move or a score, that your script can act on.

A card tool is a form the AI fills in. You declare its fields, send a message that asks for it, and receive an object that already fits your declaration. The platform checks the answer but does nothing with it: the script decides what it means.

## Declare a tool {#declare}

Tools are in `card.json`, which the [Hearthroom command line](https://cli.hearthroom.club) uploads:

```json
{
  "tools": [
    {
      "name": "report_turn",
      "description": "Report how this turn of the fight ended.",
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

| Field | Meaning |
|---|---|
| `name` | 1 to 64 letters, digits or `_`, starting with a letter. `submit_reply`, `write_draft`, `finish_preparation` and `record_format_notes` are reserved. |
| `description` | Tells the AI when and how to fill it in. At most 2 KiB. Players cannot read it. |
| `schema` | JSON Schema 2020-12 for the answer. The outermost type is `object`. At most 32 KiB. References to other files are refused. |

A card declares at most 16 tools, 128 KiB in all. One answer has at most 64 KiB.

## Ask for an answer {#ask}

```js
let waiting = false
const attack = document.createElement('button')
attack.textContent = 'Attack'
sdk.stage.el().append(attack)
sdk.stage.open('content')

function toolOption() {
  const { tools, forcedTools } = sdk.model.get().capabilities
  const ready = sdk.message.capabilities().tools && tools === 'supported' && forcedTools === 'supported'
  return ready ? { tool: 'report_turn' } : undefined
}

attack.onclick = () => {
  waiting = true
  sdk.message.send('I attack the wolf.', toolOption()).catch((error) => {
    waiting = false
    sdk.debug.log('Refused:', error.code)
  })
}

sdk.on('message:done', ({ role, toolCall, content }) => {
  if (role !== 'ai' || !waiting) return
  waiting = false
  if (toolCall && toolCall.valid) sdk.debug.log('Damage:', toolCall.args.damage)
  else sdk.debug.log('Text only:', content)
})
```

One message asks for one tool. The model the player has chosen must support it; the card must also work with an answer in plain text. The answer costs what any answer costs, with or without a result.

`waiting` is needed because `message:done` arrives again for old replies, with their results, each time the page opens.

## Read the result {#read}

`message:done` has the result in `toolCall`:

| `toolCall` | Meaning |
|---|---|
| `{ name, args, valid: true }` | `args` is an object that fits the schema. |
| `{ name, args, valid: false, error }` | The AI answered, but the answer does not fit. `args` is its raw text. |
| `null` | There is no result. `reason` tells why. |
| missing | The message was sent without a tool. |

| `error` | Meaning |
|---|---|
| `invalid_json` | The answer is not JSON. |
| `invalid_schema` | The answer does not fit the schema. |
| `unknown_tool` | The AI used a name that is not declared. |
| `arguments_limit` | The answer is larger than 64 KiB. `args` is empty. |

| `reason` | Meaning |
|---|---|
| `unsupported` | The model does not support tools. The AI answered in plain text. |
| `missing` | The AI did not fill in the tool. |
| `multiple_calls` | The AI filled in more than one. None is used. |
| `interrupted` | The reply was stopped or cut off. |

`reasonCode` is `service_unavailable` when the model could not be reached, and `output_limit` when the reply ran out of space.

The AI can write a normal text next to the result. It is in `content` and can be empty.

## Tools in a context {#context}

A [context](contexts.md#declare) names the tools it may use in `tools`. `sdk.context.run` then returns the result in the same fields.

## Common mistakes {#mistakes}

- **Applying a result twice.** Old results arrive again when the page opens. Act only on a reply you are waiting for, and save the new state.
- **Trusting the content.** The shape is checked, the meaning is not. Check in the script whether the move is allowed.
- **Showing `args` as HTML.** It is text from the AI. Use `textContent`.
- **Expecting the AI to know the outcome.** The platform does not report back. Put the outcome into the next message or into the [card values](state.md).

## Reference {#reference}

### `sdk.message.capabilities` {#sdk.message.capabilities}

#### Name

`sdk.message.capabilities` - ask whether the page has card tools

#### Synopsis

```ts
sdk.message.capabilities(): { tools: boolean }
```

#### Description

Tells what the page can do when a message is sent. The call is synchronous.

#### Return value

A new object.

- `tools`: `true` when `sdk.message.send` accepts `tool`.

#### Errors

None.

#### Versions

- Available since 2026-11-16.

Check `typeof sdk.message.capabilities === 'function'`. Without it the page has no card tools.

#### Notes

- It says nothing about the player's model. That is in `sdk.model.get().capabilities`.

#### Examples

```js
sdk.debug.log('Card tools:', sdk.message.capabilities().tools)
```

#### See also

[`sdk.message.send`](messages.md#sdk.message.send), [`message:done`](messages.md#message:done), [Ask for an answer](#ask)
