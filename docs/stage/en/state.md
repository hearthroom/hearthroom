# Card values

Read the values the story keeps exact, such as money or affection, with `sdk.state`, show them, and change them from your script.

Card values are data that the card declares and the AI in the chat keeps up to date: money, affection, an inventory, the current place. The AI reads the current values on every turn and records what the story changed. Each change belongs to a message, so going back in the chat also takes the values back.

Use card values for what the story must know. Use [saves](saves.md) for what belongs to the player across conversations.

## Declare the values {#declare}

Put `variables.json` in the card folder:

```json
{
  "convention": "plain",
  "data": { "money": 120, "place": "port", "lina": { "affection": 50 } }
}
```

`data` holds the values at the start of a conversation: up to 16 KiB as JSON, 8 levels deep, 400 keys, and 2 KiB for one text. An optional `variables.md` tells the AI what each value means and what changes it.

## Show the values {#show}

```js
const money = document.createElement('p')
sdk.stage.el().append(money)
sdk.stage.open('content')

function show(now) {
  money.textContent = now ? `Money: ${now.data.money}` : ''
}

show(sdk.state.get())
sdk.on('state:change', show)
```

Draw once from `sdk.state.get()`. A conversation that has only the values at the start sends no event when the page opens.

## Change a value from the script {#change}

```js
let values = { money: 0 }
const read = () => { values = sdk.state.get()?.data ?? { money: 0 } }
read()
sdk.on('state:change', (state) => { values = state.data })
sdk.on('conversation:switch', read)

let last = Promise.resolve()
function spend(cost) {
  const job = last.then(async () => {
    if (values.money < cost) return false
    const result = await sdk.state.set({ money: values.money - cost })
    values = result.data
    return true
  })
  last = job.then(() => {}, () => {})
  return job
}

Promise.all([spend(20), spend(5)])
  .then(() => sdk.debug.log('Money left:', values.money))
  .catch((error) => sdk.debug.log('Refused:', error.code))
```

`spend` waits for the purchase before it, so two quick taps are both charged. It answers `false` when the player cannot pay.

The AI in the chat reads the new values on its next turn. The page does not: `sdk.state.get()` keeps the old values until a later reply changes a value, or until the page loads the conversation again, and no `state:change` follows. The example therefore keeps the `data` that `set` returns and calculates the next purchase from it. With `sdk.state.get()` in its place, the second purchase would undo the first. `state:change` brings the new values after a reply, and `conversation:switch` reads those of the other conversation.

## Common mistakes {#mistakes}

- **Reading `sdk.state.get()` after `set`.** It still returns the old values. Use the `data` that `set` returns.
- **Changing values during a reply.** The AI is changing them too, so `set` gives `BUSY`. Tell the player to try again when the reply has ended, or wait for `generation:phase` to become `idle`.
- **Starting two changes at once.** Both are calculated from the same values, so the later one undoes the other. Send one, wait for it, then calculate the next.
- **Adding a key that was not declared.** The shape is fixed by `variables.json`. Declare an empty object `{}` for a list that grows, such as an inventory.
- **Reading `data` without a check.** `sdk.state.get()` is `null` on a card without values.

## Reference {#reference}

### `sdk.state.get` {#sdk.state.get}

#### Name

`sdk.state.get` - read the current card values

#### Synopsis

```ts
sdk.state.get(): CardStatePayload | null
```

#### Description

Returns the values that are in effect now: those of the latest message that recorded any, or the values at the start of the conversation. The call is synchronous and sends no request. Each call returns a new copy.

#### Return value

The current values, or `null` when the card has none.

- `messageId`: The message that recorded the values. `null` for the values at the start.
- `data`: The values, in the shape of `data` in `variables.json`.
- `changes`: What this message changed. Each entry has `op` and `path`, and when known `key`, `old`, `new` and `reason`.

#### Errors

None.

#### Versions

- Available since 2026-11-09.

Every page that runs card scripts has it.

#### Notes

- Values that `sdk.state.set` wrote appear here only after a later reply changes a value, or after the page loads the conversation again.

#### Examples

```js
const now = sdk.state.get()
sdk.debug.log(now ? now.data : 'This card has no values')
```

#### See also

[`sdk.state.of`](#sdk.state.of), [`sdk.state.set`](#sdk.state.set), [`state:change`](#state:change)

### `sdk.state.of` {#sdk.state.of}

#### Name

`sdk.state.of` - read the values as they were at a message

#### Synopsis

```ts
sdk.state.of(messageId: string): CardStatePayload | null
```

#### Description

Returns the values that were in effect at one message: those it recorded, or the latest before it. The call is synchronous and sends no request.

#### Parameters

- `messageId` (`string`): The `id` or the `serverId` of a message on the page.

#### Return value

The values, in the form that `sdk.state.get` returns, or `null` when the page has no such message or the card has no values.

- The fields are those of `sdk.state.get`.

#### Errors

None.

#### Versions

- Available since 2026-11-09.

Every page that runs card scripts has it.

#### Notes

- A message that the page has not loaded yet gives `null`. Older messages are loaded when the player scrolls up.

#### Examples

```js
sdk.on('message:done', ({ id }) => {
  const then = sdk.state.of(id)
  if (then) sdk.debug.log(then.changes)
})
```

#### See also

[`sdk.state.get`](#sdk.state.get), [`state:change`](#state:change)

### `sdk.state.set` {#sdk.state.set}

#### Name

`sdk.state.set` - change card values

#### Synopsis

```ts
sdk.state.set(patch: Record<string, unknown>): Promise<{ data: unknown; changes: unknown[]; seq: number }>
```

#### Description

Replaces the values at the given paths, at the latest message of the player. The call is asynchronous, uses no AI and is free. Either every path is changed or none.

#### Parameters

- `patch` (`Record<string, unknown>`): A plain object from path to new value. A path is a key, or keys joined with `.`, and `[0]` for a place in a list: `money`, `lina.affection`, `quests[0]`.

#### Return value

A Promise that fulfils when the platform has saved the values.

- `data`: All values after the change.
- `changes`: What changed in this turn, including earlier changes of the same turn.
- `seq`: The position in the chat to which the values belong.

#### Errors

- `BUSY`: The AI in the chat is answering.
- `CONTEXT_UNAVAILABLE`: The page has no conversation yet.
- `INVALID_ARGS`: `patch` is empty, is not a plain object, or is larger than 16 KiB as JSON.
- `INVALID_ARGS`: A path does not exist, a value has another type than before, or a fixed object would gain or lose a key.
- `INVALID_ARGS`: The values would be larger than the limits of `variables.json`.
- `INVALID_ARGS`: The card has no values.
- `NETWORK`: The request failed or its answer did not arrive. Setting the same values again is safe.
- `NOT_SUPPORTED`: The page has no contexts, or the platform has switched them off.
- `RATE_LIMITED`: Too many calls in a short time. Nothing was done. When `error.data.retryAfter` is there, wait that many seconds.

#### Limits

- `patch`: 16 KiB as JSON.

#### Versions

- Available since 2026-11-17.

Check `sdk.capabilities().contexts`. When it is `false`, the method rejects with `NOT_SUPPORTED`.

#### Notes

- The page is not told about the change: no `state:change` follows, and `sdk.state.get()` returns the old values until a later reply changes a value or the page loads the conversation again. The card must calculate the next change from the returned `data`.
- `set` writes a value, it does not add to one. The card must wait for one call before it calculates the next.
- The preview of the command line tool sends `state:change` after `sdk.state.set`. The chat page does not.

#### Examples

```js
async function buyTwice() {
  const now = sdk.state.get()
  if (!now) return
  const first = await sdk.state.set({ place: 'market', money: now.data.money - 20 })
  const second = await sdk.state.set({ money: first.data.money - 5 })
  sdk.debug.log(second.data.money)
}

buyTwice().catch((error) => sdk.debug.log('Refused:', error.code))
```

#### See also

[`sdk.state.get`](#sdk.state.get), [Change a value from the script](#change)

### `state:change` {#state:change}

#### Name

`state:change` - the card values changed

#### Synopsis

```ts
sdk.on('state:change', (data: CardStatePayload) => void)
```

#### Description

Sent when the page receives values that a message recorded, once for each such message and in order. A handler that is registered after that receives the last event at once.

When an earlier message is rewritten or removed, the event is sent again for every message that still has values, the current ones last. When the player changes to another conversation, it is sent once with the values at the start, if the card has any.

#### Parameters

- `data` (`CardStatePayload`): The values.
  - `messageId`: The message that recorded them. `null` for the values at the start.
  - `data`: The values, in the shape of `data` in `variables.json`.
  - `changes`: What this message changed, as in `sdk.state.get`. Empty for the values at the start.

#### Versions

- Available since 2026-11-09.

Every page that runs card scripts has it.

#### Notes

- When the page opens and no message has recorded values yet, nothing is sent. The card must read `sdk.state.get()` once.
- Loading older messages sends nothing.
- `sdk.state.set` does not send this event.

#### Examples

```js
sdk.on('state:change', ({ data, changes }) => {
  for (const change of changes) sdk.debug.log(change.path, change.old, change.new)
  sdk.debug.log(data)
})
```

#### See also

[`sdk.state.get`](#sdk.state.get), [`sdk.state.set`](#sdk.state.set)

## Types {#types}

```ts
interface CardStateChange {
  op: string
  path: string
  key?: string
  old?: unknown
  new?: unknown
  reason?: string
}
```

```ts
interface CardStatePayload {
  messageId: string | null
  data: unknown
  changes: CardStateChange[]
}
```
