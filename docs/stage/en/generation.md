# Model and reply state

Show which model answers, what the AI is doing, and why a reply failed.

A reply can take from a few seconds to some minutes. A card that hides the messages can show with these functions that something is happening.

## Show what the AI is doing {#progress}

```js
const words = { idle: 'Ready', preparing: 'Sending', summarizing: 'Reading back', thinking: 'Thinking', writing: 'Writing' }
const line = document.createElement('p')
sdk.stage.el().append(line)
sdk.stage.open('content')
const show = ({ phase }) => { line.textContent = words[phase] }
show(sdk.generation.get())
sdk.on('generation:phase', show)
```

| `phase` | Meaning |
|---|---|
| `idle` | No reply is on its way. |
| `preparing` | The message was sent. Nothing has come back. |
| `summarizing` | The platform sums up the story so far, before the reply begins. This can take tens of seconds. |
| `thinking` | The model thinks. The text has not begun. |
| `writing` | The text arrives. |

A reply can skip phases. The phases concern the reply in the chat, not the calls of [`sdk.context`](contexts.md).

## When a reply fails {#outcome}

The page shows a notice with buttons below the message. `outcome` contains the same words and buttons, so a card with a screen of its own can show them there:

```js
const box = document.createElement('div')
sdk.stage.el().append(box)
sdk.stage.open('content')
const show = (outcome) => {
  box.replaceChildren()
  if (!outcome) return
  box.append(outcome.label, document.createElement('br'), outcome.sub)
  for (const { action, label } of outcome.actions) {
    const button = document.createElement('button')
    button.textContent = label
    button.onclick = () => sdk.generation.act(action).catch((error) => sdk.debug.log('Refused:', error.code))
    box.append(button)
  }
}
show(sdk.generation.get().outcome)
sdk.on('generation:outcome', show)
```

| `kind` | Meaning |
|---|---|
| `model-error` | The model gave an error. |
| `network-error` | The connection failed. |
| `server-error` | The platform gave an error. |
| `rate-limit` | Too many requests. |
| `quota` | Not enough credits. |
| `filtered` | The model refused the content. |
| `length-cap` | The reply reached its greatest length. |
| `stopped` | The player stopped the reply. |
| `compact-retryable` | Summing up the story failed. |
| `outcome-unconfirmed` | The result is not known yet. It appears by itself. There are no buttons. |
| `interrupted` | The preparation stopped and can go on from there. |

`switch-model`, `switch-lane`, `model-settings`, `capacity` and `edit-message` open a window of the page, which appears above a screen of the card. The other actions start at once.

More kinds can be added. Show `label` and `sub` for a kind the card does not know.

## Common mistakes {#mistakes}

- **Pressing a button of the notice from a timer.** `sdk.generation.act` works only while the player clicks.
- **Comparing `cost` with a number.** It is a text and can be a range such as `127–251`.
- **Deciding by the name of a model.** Names change. Read `capabilities`.

## Reference {#reference}

### `sdk.model.get` {#sdk.model.get}

#### Name

`sdk.model.get` - read the model the player has chosen

#### Synopsis

```ts
sdk.model.get(): { name: string; cost: string; capabilities: ModelCapabilities }
```

#### Description

The call is synchronous.

#### Return value

an object.

- `name`: the name of the model as the page shows it. It is empty until the page knows it.
- `cost`: the estimated credits for the next reply, as a text. It can be a range. It is empty until the page knows it.
- `capabilities`: what the model can do. Each value is `supported`, `unsupported` or `unknown`.
- `capabilities.tools`: the model can use [card tools](tools.md).
- `capabilities.forcedTools`: the model can be made to use a tool. A message with `tool` needs this and `tools`.
- `capabilities.jsonSchema`: the model can answer in a given JSON form.
- `capabilities.imageInput`: the model can read pictures.

#### Errors

None.

#### Versions

- Available since 2026-10-08.

Every page that runs card scripts has it.

#### Notes

- The card cannot change the model of the chat. The player chooses it with the model button of the input area.

#### Examples

```js
const { name, cost, capabilities } = sdk.model.get()
sdk.debug.log(name, cost, capabilities.forcedTools)
```

#### See also

[`model:change`](#model:change), [Ask for an answer](tools.md#ask), [Models and cost of a context](context-models.md)

### `model:change` {#model:change}

#### Name

`model:change` - the model, its cost or its abilities changed

#### Synopsis

```ts
sdk.on('model:change', (data: { name: string; cost: string; capabilities: ModelCapabilities }) => void)
```

#### Description

Fires when the player chose another model, and when the estimate for the next reply changed.

#### Parameters

- `data`: the new values, as `sdk.model.get()` returns them.
  - `name`: the name of the model.
  - `cost`: the estimated credits for the next reply, as a text.
  - `capabilities`: what the model can do.

#### Versions

- Available since 2026-10-08.

Every page that runs card scripts has it.

#### Notes

- The estimate grows with the conversation, so this event can fire after each reply.

#### Examples

```js
sdk.on('model:change', ({ name, cost }) => sdk.debug.log(name, cost))
```

#### See also

[`sdk.model.get`](#sdk.model.get)

### `sdk.generation.get` {#sdk.generation.get}

#### Name

`sdk.generation.get` - read what the AI is doing

#### Synopsis

```ts
sdk.generation.get(): { phase: 'idle' | 'preparing' | 'summarizing' | 'thinking' | 'writing'; since: number; outcome: TurnOutcome | null }
```

#### Description

The call is synchronous.

#### Return value

an object.

- `phase`: `idle`, `preparing`, `summarizing`, `thinking` or `writing`. See [the table](#progress).
- `since`: the time when this phase began, in milliseconds as `Date.now()` counts.
- `outcome`: how the last reply failed, or `null` when it ended well or a reply is on its way.
- `outcome.kind`: the kind of failure. See [the table](#outcome).
- `outcome.label`: the title of the notice, in the language of the player.
- `outcome.sub`: the text of the notice.
- `outcome.actions`: the buttons of the notice. Each has `action` for `sdk.generation.act`, and `label`.

#### Errors

None.

#### Versions

- Available since 2026-10-08.

Every page that runs card scripts has it.

#### Examples

```js
const { phase, since } = sdk.generation.get()
sdk.debug.log(phase, Math.round((Date.now() - since) / 1000), 'seconds')
```

#### See also

[`generation:phase`](#generation:phase), [`generation:outcome`](#generation:outcome), [`sdk.generation.act`](#sdk.generation.act)

### `sdk.generation.act` {#sdk.generation.act}

#### Name

`sdk.generation.act` - press a button of the failure notice

#### Synopsis

```ts
sdk.generation.act(action: string): Promise<void>
```

#### Description

Does the same as a tap of the player on the button of the page. A new try does not send the message a second time.

#### Parameters

- `action` (`string`): one of `outcome.actions[].action`. All names: `retry`, `continue`, `switch-model`, `model-settings`, `capacity`, `refresh`, `retry-stream-off`, `edit-message`, `switch-lane`, `resend-traditional`.

#### Return value

a Promise. It is fulfilled when the page has accepted the action, not when the reply is complete.

#### Errors

- `BUSY`: A reply is on its way.
- `HOST_DENIED`: This page has no buttons for replies.
- `INVALID_ARGS`: `action` is not a text, or the present notice does not have this button.
- `NOT_SUPPORTED`: No message can be sent on this page.
- `RATE_LIMITED`: More than 3 calls in 60 seconds.
- `UNAUTHORIZED`: The call was not made in a click of the player.

#### Limits

- 3 calls in 60 seconds.

#### Versions

- Available since 2026-10-09.

Every page that runs card scripts has it.

#### Notes

- A new reply costs credits, like the button of the page.

#### Examples

```js
const again = document.createElement('button')
again.textContent = 'Try again'
again.onclick = () => {
  const can = sdk.generation.get().outcome?.actions.some(({ action }) => action === 'retry')
  if (can) sdk.generation.act('retry').catch((error) => sdk.debug.log('Refused:', error.code))
}
sdk.stage.el().append(again)
sdk.stage.open('content')
```

#### See also

[`sdk.generation.get`](#sdk.generation.get), [`generation:outcome`](#generation:outcome)

### `generation:phase` {#generation:phase}

#### Name

`generation:phase` - the AI entered another phase

#### Synopsis

```ts
sdk.on('generation:phase', (data: { phase: 'idle' | 'preparing' | 'summarizing' | 'thinking' | 'writing'; since: number }) => void)
```

#### Description

Fires once for each change.

#### Parameters

- `data`: the new phase.
  - `phase`: the name of the phase. See [the table](#progress).
  - `since`: the time when it began, in milliseconds.

#### Versions

- Available since 2026-10-08.

Every page that runs card scripts has it.

#### Notes

- A handler added later is not called for the present phase. Read `sdk.generation.get()` first.

#### Examples

```js
sdk.on('generation:phase', ({ phase }) => sdk.debug.log(phase))
```

#### See also

[`sdk.generation.get`](#sdk.generation.get), [`message:stream`](messages.md#message:stream)

### `generation:outcome` {#generation:outcome}

#### Name

`generation:outcome` - the failure notice appeared, changed or went away

#### Synopsis

```ts
sdk.on('generation:outcome', (data: TurnOutcome | null) => void)
```

#### Description

Fires with `null` when a new reply begins after a failure.

#### Parameters

- `data` (`TurnOutcome | null`): the notice, or `null` when there is none.
  - `kind`: the kind of failure. See [the table](#outcome).
  - `label`: the title of the notice.
  - `sub`: the text of the notice.
  - `actions`: the buttons of the notice.

#### Versions

- Available since 2026-10-09.

Every page that runs card scripts has it.

#### Notes

- A handler added later is not called for the present notice. Read `sdk.generation.get().outcome` first.

#### Examples

```js
sdk.on('generation:outcome', (outcome) => sdk.debug.log(outcome ? outcome.kind : 'no failure'))
```

#### See also

[`sdk.generation.get`](#sdk.generation.get), [`sdk.generation.act`](#sdk.generation.act)

## Types {#types}

```ts
type CapabilityState = 'supported' | 'unsupported' | 'unknown'
```

```ts
interface ModelCapabilities {
  tools: CapabilityState
  forcedTools: CapabilityState
  jsonSchema: CapabilityState
  imageInput: CapabilityState
}
```

```ts
interface TurnOutcome {
  kind: string
  label: string
  sub: string
  actions: Array<{
    action: string
    label: string
  }>
}
```
