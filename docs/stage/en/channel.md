# One event stream for several AIs

Write what happens in a game once with `sdk.channel`, and let every AI at the table read only the part it is allowed to see.

In a game with several seats, every AI follows the same events, but not every AI sees all of them. The event stream is one ordered list for the conversation. The script writes each event once and marks who can see it. A context that reads the stream gets its part as its history, so the card does not have to repeat events for each seat.

## Declare who sees what {#declare}

A context reads the stream when its declaration has a `history` with `"from": "channel"`. The other fields are those of [every context](contexts.md#declare).

```json
{
  "id": "seat",
  "name": "Seat",
  "preset": "contexts/seat.preset.json",
  "history": {
    "from": "channel",
    "select": { "audience": ["all", "wolves"], "kinds": ["speech", "vote", "dawn"] },
    "render": "{{speaker}}: {{text}}",
    "fold": { "marker": "dawn" }
  }
}
```

| Field | Meaning |
|---|---|
| `select.audience` | 1 to 16 tags. The context sees an event when one of them is also in the event's `audience`. |
| `select.kinds` | Up to 32 kinds. Left out: every kind. |
| `render` | How one event is written for the AI, up to 512 bytes. It must contain `{{text}}` and can contain `{{speaker}}` and `{{kind}}`. |
| `fold.marker` | A kind. An event of this kind replaces the earlier events whose audience it covers, for example a summary at dawn that replaces the night. |

Tags such as `all` and `wolves` are your own words. One declaration has one `select`, so a game with two sides needs two declarations.

## Write events and let a seat answer {#write}

```js
async function wolvesTalk() {
  await sdk.channel.append([
    { kind: 'speech', audience: ['all'], speaker: 'Host', text: 'Night falls.' },
    { kind: 'speech', audience: ['wolves'], speaker: 'Lina', text: 'Not Theo.' },
  ])
  return sdk.context.run('seat', {}, { instance: 'theo', label: 'Theo' })
}

if (sdk.capabilities().channels) {
  wolvesTalk()
    .then((result) => sdk.debug.log(result.text))
    .catch((error) => sdk.debug.log('Refused:', error.code))
}
```

Each `run` adds the events written since the last call of that instance, followed by `vars`. An empty `vars` is left out. The answer goes into the history of the instance. It does not go into the stream: to let the other seats hear it, the script must write it as an event.

## Save and load a game {#save-points}

`checkpoint` keeps the current position of the stream and returns a token. Store the token with the rest of the game.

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
    .catch((error) => sdk.debug.log('Refused:', error.code))
}
```

Saves belong to the card, but a token belongs to one conversation. When the player loads the game in another conversation, `restore` gives `CONTEXT_UNAVAILABLE`. The example then continues with an empty stream and the saved game state.

## How long events are kept {#lifetime}

An event is kept while the current position or a checkpoint can still reach it. Everything else is deleted.

When the player rewrites or goes back to an earlier message in the chat, the events written after that message are removed. An event written while the AI in the chat is answering belongs to that turn. A copied conversation starts with an empty stream.

## Common mistakes {#mistakes}

- **Writing a secret with the wrong tag.** The audience is fixed when the event is written. Check it before `append`.
- **Expecting seats to hear each other.** An answer is seen by others only after the script has written it as an event.
- **Treating the stream as hidden from the player.** The script writes the events in the player's browser, and developer tools can show them.

## Reference {#reference}

### `sdk.channel.append` {#sdk.channel.append}

#### Name

`sdk.channel.append` - write events to the stream

#### Synopsis

```ts
sdk.channel.append(events: ChannelEvent | ChannelEvent[], options?: { source?: string }): Promise<{ seq: number }>
```

#### Description

Adds one event, or several in the given order, to the end of the stream. The call is asynchronous, uses no AI and is free. Either all events of a call are written or none.

A context sees the events from its next `run` on. A call that is already running does not see them.

#### Parameters

- `events` (`ChannelEvent | ChannelEvent[]`): One event, or an array of 1 to 64 events.
  - `kind`: What sort of event it is: 1 to 48 letters, digits, `_` or `-`.
  - `audience`: Who can see it: 1 to 16 tags, each 1 to 64 letters, digits, `_` or `-`.
  - `speaker`: Who speaks, up to 64 characters. Can be left out.
  - `text`: What the AI reads, up to 2,048 bytes.
  - `meta`: A plain object for the script, up to 512 bytes as JSON. The AI does not read it. Can be left out.
- `options` (optional): Which stream.
  - `source`: The `workshopId` of a DLC, for the stream of that DLC. Left out: the stream of the card.

#### Return value

A Promise that fulfils when the events are written.

- `seq`: The number of the last event written. Numbers only grow.

#### Errors

- `CONTEXT_UNAVAILABLE`: The page has no conversation yet, or the DLC in `source` is not enabled.
- `INVALID_ARGS`: An event does not follow the rules above, or `options` has a name that does not exist.
- `INVALID_ARGS`: There are no events, or more than 64.
- `LIMIT_REACHED`: The stream would have more than 20,000 events.
- `NETWORK`: The request failed or its answer did not arrive. It is not known whether the events were written, and sending them again can write them twice.
- `NOT_SUPPORTED`: `sdk.capabilities().channels` is `false`.
- `RATE_LIMITED`: Too many calls in a short time. Nothing was done. When `error.data.retryAfter` is there, wait that many seconds.

#### Limits

- 64 events for each call.
- 20,000 events in one stream.

#### Versions

- Available since 2026-12-19.

Check `sdk.capabilities().channels`. When it is `false`, the method rejects with `NOT_SUPPORTED`.

#### Notes

- A written event cannot be changed. To correct it, write another event.
- The card must wait for one `append` before the next when the order matters.

#### Examples

```js
if (sdk.capabilities().channels) {
  sdk.channel.append({ kind: 'vote', audience: ['all'], speaker: 'Theo', text: 'I vote for Lina.', meta: { target: 'lina' } })
    .then(({ seq }) => sdk.debug.log(seq))
    .catch((error) => sdk.debug.log('Refused:', error.code))
}
```

#### See also

[`sdk.context.run`](contexts.md#sdk.context.run), [`sdk.channel.checkpoint`](#sdk.channel.checkpoint), [Declare who sees what](#declare)

### `sdk.channel.checkpoint` {#sdk.channel.checkpoint}

#### Name

`sdk.channel.checkpoint` - keep the current position of the stream

#### Synopsis

```ts
sdk.channel.checkpoint(options?: { source?: string }): Promise<{ token: string }>
```

#### Description

Saves where the stream is now and returns a token for it. The stream itself does not change. The call is asynchronous, uses no AI and is free.

A stream keeps its 16 newest checkpoints. One more deletes the oldest, and the events that only the oldest could reach.

#### Parameters

- `options` (optional): Which stream.
  - `source`: The `workshopId` of a DLC, for the stream of that DLC. Left out: the stream of the card.

#### Return value

A Promise with the token.

- `token`: The value for `sdk.channel.restore`. It is valid only in this conversation.

#### Errors

- `CONTEXT_UNAVAILABLE`: The page has no conversation yet, or the DLC in `source` is not enabled.
- `INVALID_ARGS`: `options` has a name that does not exist, or `source` does not match its pattern.
- `NETWORK`: The request failed or its answer did not arrive.
- `NOT_SUPPORTED`: `sdk.capabilities().channels` is `false`.
- `RATE_LIMITED`: Too many calls in a short time. Nothing was done. When `error.data.retryAfter` is there, wait that many seconds.

#### Limits

- 16 checkpoints for each stream.

#### Versions

- Available since 2026-12-19.

Check `sdk.capabilities().channels`. When it is `false`, the method rejects with `NOT_SUPPORTED`.

#### Notes

- The checkpoint holds only events and what the contexts of this stream answered. The card must save its own game state itself.

#### Examples

```js
if (sdk.capabilities().channels) {
  sdk.channel.checkpoint()
    .then(({ token }) => sdk.save.set('checkpoint', token))
    .catch((error) => sdk.debug.log('Refused:', error.code))
}
```

#### See also

[`sdk.channel.restore`](#sdk.channel.restore), [`sdk.channel.unpin`](#sdk.channel.unpin), [`sdk.save.set`](saves.md#sdk.save.set), [Save and load a game](#save-points)

### `sdk.channel.restore` {#sdk.channel.restore}

#### Name

`sdk.channel.restore` - go back to a checkpoint, or start an empty stream

#### Synopsis

```ts
sdk.channel.restore(token: string | null, options?: { source?: string }): Promise<void>
```

#### Description

Moves the stream to a checkpoint. Later events are no longer seen, and new events follow the checkpoint. With `null` the stream starts empty.

The call is asynchronous. If the token exists, the platform first stops the running calls of all contexts of this source and waits until their charge is settled.

#### Parameters

- `token` (`string | null`): A token from `sdk.channel.checkpoint`, or `null` for an empty stream.
- `options` (optional): Which stream.
  - `source`: The `workshopId` of a DLC, for the stream of that DLC. Left out: the stream of the card.

#### Return value

A Promise that fulfils with no value once the stream has moved.

#### Errors

- `BUSY`: A running call did not end in time. The stream did not move. Try again.
- `CONTEXT_UNAVAILABLE`: The page has no conversation yet, or the DLC in `source` is not enabled.
- `CONTEXT_UNAVAILABLE`: The token does not exist in this conversation, was deleted, or was the oldest of more than 16. No call was stopped.
- `INVALID_ARGS`: `token` is not a string or `null`, or `options` has a name that does not exist.
- `NETWORK`: The request failed or its answer did not arrive.
- `NOT_SUPPORTED`: `sdk.capabilities().channels` is `false`.
- `RATE_LIMITED`: Too many calls in a short time. Nothing was done. When `error.data.retryAfter` is there, wait that many seconds.

#### Versions

- Available since 2026-12-19.

Check `sdk.capabilities().channels`. When it is `false`, the method rejects with `NOT_SUPPORTED`.

#### Notes

- Other checkpoints stay valid, also those made after this one.
- What the stopped calls had already written is charged.

#### Examples

```js
if (sdk.capabilities().channels) {
  sdk.channel.restore(null)
    .then(() => sdk.debug.log('New game'))
    .catch((error) => sdk.debug.log('Refused:', error.code))
}
```

#### See also

[`sdk.channel.checkpoint`](#sdk.channel.checkpoint), [`sdk.context.drop`](contexts.md#sdk.context.drop), [Save and load a game](#save-points)

### `sdk.channel.unpin` {#sdk.channel.unpin}

#### Name

`sdk.channel.unpin` - delete a checkpoint

#### Synopsis

```ts
sdk.channel.unpin(token: string, options?: { source?: string }): Promise<void>
```

#### Description

Deletes one checkpoint and the events that only it could reach. The current position does not change. The call is asynchronous.

#### Parameters

- `token` (`string`): A token from `sdk.channel.checkpoint`.
- `options` (optional): Which stream.
  - `source`: The `workshopId` of a DLC, for the stream of that DLC. Left out: the stream of the card.

#### Return value

A Promise that fulfils with no value once the checkpoint is deleted.

#### Errors

- `CONTEXT_UNAVAILABLE`: The page has no conversation yet, or the DLC in `source` is not enabled.
- `CONTEXT_UNAVAILABLE`: The token does not exist in this conversation, or was already deleted.
- `INVALID_ARGS`: `token` is empty or not a string, or `options` has a name that does not exist.
- `NETWORK`: The request failed or its answer did not arrive.
- `NOT_SUPPORTED`: `sdk.capabilities().channels` is `false`.
- `RATE_LIMITED`: Too many calls in a short time. Nothing was done. When `error.data.retryAfter` is there, wait that many seconds.

#### Versions

- Available since 2026-12-19.

Check `sdk.capabilities().channels`. When it is `false`, the method rejects with `NOT_SUPPORTED`.

#### Examples

```js
async function forget() {
  const { token } = await sdk.channel.checkpoint()
  await sdk.channel.unpin(token)
}

if (sdk.capabilities().channels) forget().catch((error) => sdk.debug.log('Refused:', error.code))
```

#### See also

[`sdk.channel.checkpoint`](#sdk.channel.checkpoint), [How long events are kept](#lifetime)

## Types {#types}

```ts
interface ChannelEvent {
  kind: string
  audience: string[]
  speaker?: string
  text: string
  meta?: Record<string, unknown>
}
```
