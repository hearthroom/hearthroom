# Several AIs in one card

Give a character, a faction or a referee its own AI conversation with `sdk.context`, run several at once, and decide what reaches the chat.

A context is an extra AI conversation that your card declares next to the chat. It has its own instructions, Lorebooks and history, and your script decides when it runs and what it is told. Use one when something must reason only from what you hand it, such as an opponent who must not see the player's cards, or when you need an answer in a fixed format.

What a context writes never enters the chat unless your script puts it there.

Every context also reads the persona and the example dialogue of the card, and the player's persona unless the declaration has `"playerPersona": "omit"`. A secret that a context must not know does not belong in the persona of the card. Put it into a [Lorebook](https://cli.hearthroom.club/guides/card-folder/) that only the right context uses, or into the values you pass.

To let the player choose the model or to show the cost, see [Models and cost of a context](context-models.md).

## Declare a context {#declare}

Contexts are part of the card folder that the [Hearthroom CLI](https://cli.hearthroom.club) uploads. Each one has a declaration and a preset. This one is an NPC that remembers what was said to it.

`contexts/npc.json`:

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

`contexts/npc.preset.json`:

```json
{
  "schemaVersion": "hearthroom.st-preset.v1",
  "st": {
    "prompts": [
      { "identifier": "main", "role": "system", "content": "You are the villager named in the message. Answer in one or two spoken sentences." },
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

The values you pass to `sdk.context.run` reach the model as JSON in place of `{{lastUserMessage}}`. They must match `input.schema`.

| Field | Meaning |
|---|---|
| `id` | 1 to 64 letters, digits, `_` or `-`, the same as the file name. `main` is reserved for the chat. |
| `name` | Shown to the player as the name of this conversation. Keep it within 16 characters. |
| `preset` | The preset file. Copy the one above and change the text of `main`. `{{user}}` and `{{char}}` in it are the names of the player and the character. |
| `history` | `append` keeps everything and summarizes when it gets long. `window` keeps recent turns. `none` starts fresh on every call. [Shared event stream](channel.md) explains the fourth kind. |
| `worldbooks` | Names of the card's Lorebooks this context may use. |
| `tools` | Names of the [card tools](tools.md) it may answer with. |
| `include` | Adds visible text from elsewhere, for example `{ "from": "main", "turns": 4 }` for the last four turns of the chat. |
| `input` | The JSON Schema of the values you pass, and `maxBytes` (16 KiB unless you raise it, up to 64 KiB). |
| `model` | `prefer` recommends 1 to 5 models or series. `family` restricts the context to one model family. Without either, the player's chat model is used. |
| `contextBudget`, `maxOutputTokens` | Space for the whole request (64,000 tokens by default) and for the answer (2,048 by default). |
| `maxChargePerCall` | Refuses a call whose estimate is higher than this many credits. |
| `thinking` | `off` skips thinking on models that allow it, for quick answers. |
| `stream` | `true` lets your script show the text while it is written. |
| `voice` | `dialogue` (default) for spoken lines, `narrative` for prose, `none` for pure data. |
| `playerPersona` | `omit` leaves out the player's persona and keeps only their name. |
| `playerLore` | `allow` lets the context use the player's own Lorebooks. `deny` (default) leaves them out. |
| `assembly` | `platform` (default): the platform builds the conversation from `preset` and the history. `client`: the script passes the whole conversation in `messages` with every call. Not possible with the history `channel`. |
| `visible` | `false` hides the contents from the player. The number of calls and the credits stay visible. |

A card can declare up to 32 contexts. The command line tool finds the files in `contexts/`; no other file has to name them.

## Run it and use the answer {#run}

```js
async function talk(who, line) {
  if (!sdk.capabilities().contexts) return 'Lina nods.'
  try {
    const result = await sdk.context.run('npc', { who, line }, { instance: 'lina', label: 'Lina' })
    if (result.text) return result.text
    sdk.debug.log('No answer:', result.status)
  } catch (error) {
    sdk.debug.log('Refused:', error.code)
  }
  return 'Lina does not answer.'
}

talk('Lina', 'Is the bridge open?').then((reply) => {
  sdk.stage.el().textContent = reply
  sdk.stage.open('content')
})
```

`run` rejects only when the call never started, and then nothing is charged. Once it has started, it always resolves, and `status` tells you how it ended:

| `status` | What happened |
|---|---|
| `complete` | The answer is finished. |
| `interrupted` | The answer was cut off. `text` holds what was written, and `reasonCode` is `output_limit` when it ran out of space. |
| `stopped` | You or the player stopped it. |
| `failed` | There is no answer. `reasonCode` is `forced_tool_missing` when the model did not use the tool it had to use. |
| `moderated` | The answer was withheld. |
| `discarded` | The conversation moved on, so the answer no longer belongs to it. |

`charged` is the number of credits this call used. While `settled` is `false`, the number may still change.

## Give each character its own memory {#instances}

One declaration can serve many characters. Pass a different `instance` for each, and each keeps its own history.

```js
const villagers = { lina: 'Lina', theo: 'Theo' }

function ask(key, line) {
  return sdk.context.run('npc', { who: villagers[key], line }, { instance: key, label: villagers[key] })
}

async function askEveryone(line) {
  const results = await Promise.allSettled(Object.keys(villagers).map((key) => ask(key, line)))
  return results.map((r) => (r.status === 'fulfilled' ? r.value.text : ''))
}

askEveryone('Who rang the bell?').then((lines) => sdk.debug.log(lines))
```

The same instance runs one call at a time. Different instances run at the same time, up to 16 in one conversation. A conversation can have 256 instances, 64 for each declaration.

`label` and `worldbooks` are fixed when the instance is first used. Passing different ones later is refused with `CONTEXT_UNAVAILABLE`.

Histories belong to the conversation. When the player rewrites or goes back to an earlier message, what the instances recorded after that message is removed too. A copied conversation starts with a copy of the histories.

## Show the text while it is written {#stream}

Set `"stream": true` in the declaration. `onDelta` then receives each new piece and the whole text so far.

```js
const line = document.createElement('p')
const stop = document.createElement('button')
stop.textContent = 'Stop'
sdk.stage.el().append(line, stop)
sdk.stage.open('content')

const control = new AbortController()
stop.onclick = () => control.abort()

sdk.context.run('npc', { who: 'Lina', line: 'Tell me about the river.' }, {
  instance: 'lina',
  signal: control.signal,
  onDelta: (piece, text) => { line.textContent = text },
}).then((result) => {
  line.textContent = result.text
  stop.remove()
}).catch((error) => {
  stop.remove()
  sdk.debug.log('Refused:', error.code)
})
```

After a stop, `run` resolves with `status: 'stopped'`, and what was already written is charged.

## Put the result into the chat {#into-chat}

Nothing is copied to the chat for you. Choose one:

- Send it as a message: `sdk.message.send(text, { as: 'card', from: { context: 'npc', instance: 'lina' } })`. The page shows that the card sent it, and the AI in the chat answers it as a player message.
- Change the card's values with [`sdk.state.set`](state.md#sdk.state.set). This uses no AI and costs nothing.
- Pass it to another context as a value.

It cannot be shown as a reply from the AI in the chat.

## Write the chat's own request {#main}

A card can also put together what the AI in the chat reads. Declare it in `card.json`:

```json
{ "main": { "assembly": "client" } }
```

Then register a handler with [`sdk.main.onCompose`](#sdk.main.onCompose). The platform still adds the preset, the Lorebooks and the tools, but it no longer adds the chat history and does not summarize. On such a card the player cannot use Continue reply or Agent mode, and Regenerate sends the same messages again.

## Try again without paying twice {#retry}

The page reconnects by itself while an answer is written. For a call that was refused, give each move its own `idempotencyKey` and send it again: if the first one had started after all, you get its answer back and pay once.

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

runOnce('turn-12-lina', 'npc', { who: 'Lina', line: 'Your move.' }, { instance: 'lina' })
  .catch((error) => sdk.debug.log('Refused:', error.code))
```

A key belongs to one set of values. Using it again with different values gives `BUSY`, so use a new key for a new move.

## Keep a secret phase secret {#secret}

The page shows a bubble with the number of calls in progress. In a game with hidden roles, its timing can give the story away.

```js
if (sdk.capabilities().runningBubble) {
  sdk.context.showRunning(false).catch((error) => sdk.debug.log('Refused:', error.code))
}
```

Do this every time the card starts, and keep your own stop button on screen for the whole phase. The player can still stop every call from the card activity records in the More menu.

Hiding is not protection. Your script can read what a context wrote, and so can anyone who opens the browser's developer tools.

## Common mistakes {#mistakes}

- **Calling without a check.** When `sdk.capabilities().contexts` is `false`, every call here gives `NOT_SUPPORTED`. Prepare a plain version of the scene.
- **Reading only `complete`.** A cut-off answer can still be worth showing. Look at `text` first, and change game state only from a finished answer or a valid tool call.
- **Asking for `models` on every turn.** Ask once and keep the answer.
- **Reading the whole history on a timer.** Keep the last `nextAfterSeq` and ask only for what came after it, when a call ends.
- **Calling before a conversation exists.** On a card without an opening message, there is no conversation until the player sends something, and calls are refused with `CONTEXT_UNAVAILABLE`.
- **Several `run` calls for one instance.** The second gives `BUSY`. Wait for the first, or use another instance.

## Reference {#reference}

### `sdk.context.run` {#sdk.context.run}

#### Name

`sdk.context.run` - run a context once and wait for its answer

#### Synopsis

```ts
sdk.context.run(id: string, vars: Record<string, unknown>, options?: ContextRunOptions): Promise<ContextRunResult>
```

#### Description

Sends `vars` to one instance of a declared context and waits until the answer has ended. The first call creates the instance.

The call is asynchronous and has two stages:

1. The platform checks the call. If it refuses, the Promise rejects, nothing is recorded and nothing is charged.
2. The AI answers. From here on the Promise always fulfils, and `status` says how the call ended. The question and the answer are added to the instance's history.

One instance runs one call at a time. Calls for different instances run at the same time and end in any order. If the connection drops during the answer, the page reconnects to the same call. A call keeps running and is charged when the page closes; its answer is then in `sdk.context.list`.

#### Parameters

- `id` (`string`): The `id` in the declaration.
- `vars` (`Record<string, unknown>`): The values for this call, as a plain object. They must match `input.schema` in the declaration.
- `options` (`ContextRunOptions`, optional): How to run the call.
  - `instance`: The key of the instance: 1 to 64 letters, digits, `_` or `-`. Left out: the default instance of this context.
  - `source`: The `workshopId` of the DLC that declares the context. Left out: the card itself.
  - `label`: The name of the instance on screen, up to 24 characters. It is fixed by the first call.
  - `worldbooks`: Names of Lorebooks, chosen from those in the declaration, up to 64. It is fixed by the first call. Left out: all of them.
  - `batch`: A `batchId` from `sdk.batch.open`. The call is paid from that budget.
  - `messages`: The whole conversation, only for a context declared with `"assembly": "client"`: 1 to 1000 messages, 1 MiB in all, the last one a `user` message that is not empty.
  - `tool`: The declared tool to answer with. Left out: the only tool, when the context declares one.
  - `idempotencyKey`: 1 to 128 letters, digits, `.`, `:`, `_` or `-`. A call with a key that was already used returns the first call instead of starting another. Left out: a new key.
  - `resume`: Plain JSON note stored with this call until the card confirms it is saved (unreleased).
  - `onDelta`: Receives each new piece of text and the whole text so far. It is called only when the declaration has `"stream": true`.
  - `signal`: An `AbortSignal`. Aborting it stops the call, as `sdk.context.stop` does.

#### Return value

A Promise that fulfils when the call has ended and its charge is settled.

- `callId`: The id of the call.
- `status`: `complete`, `interrupted`, `stopped`, `failed`, `moderated` or `discarded`. See [Run it and use the answer](#run).
- `text`: The answer, or what was written of it. Empty when there is none.
- `charged`: The credits this call used.
- `settled`: `false` when the page lost contact before the charge was final. `charged` can then still change.
- `toolCall`: The tool the AI answered with: `name`, `args` and `valid`. `null` when it had to use a tool and did not.
- `reason`: Why `toolCall` is `null`: `missing`, `multiple_calls`, `interrupted`, `unsupported` or `service_unavailable`.
- `reasonCode`: `output_limit` when the answer ran out of space, `forced_tool_missing` when the AI did not use the tool it had to use.
- `inputTokens`: The tokens the AI read, when known.
- `cachedTokens`: How many of them were read from the cache, when known.
- `blankReply`: Present when the AI finished without writing anything: `free` says whether the call was free, `remaining` how many free ones the player has left today, `resetsAt` when that count starts again.
- `effective`: The `thinking` and `maxOutputTokens` that were really used, when known.
- `warnings`: Declared settings the model did not follow: `field`, `requested`, `applied` and `reason`. `reason` is for debugging; the card does not have to react to it.
- `resumeStored`: Whether the platform stored `options.resume` with this call (unreleased).

#### Errors

- `BATCH_CLOSED`: The batch is closed or has expired.
- `BUSY`: The instance is still answering or settling.
- `BUSY`: 16 calls are already running in this conversation.
- `BUSY`: `idempotencyKey` was used before with other values.
- `BUSY`: The player is switching a DLC, until the switch and the reload have ended.
- `CHARGE_LIMIT`: The estimate is higher than `maxChargePerCall` in the declaration.
- `CONTEXT_UNAVAILABLE`: The card declares no such context, or the DLC in `source` is not enabled.
- `CONTEXT_UNAVAILABLE`: `tool` is not one of the tools in the declaration.
- `CONTEXT_UNAVAILABLE`: The instance exists with another `label` or other `worldbooks`.
- `CONTEXT_UNAVAILABLE`: The page has no conversation yet, or the player changed to another conversation before the call was accepted.
- `INSUFFICIENT`: The credits of the player do not cover the estimate of this call, or what is left in the batch does not cover its `maxCharge`. Without a batch, one of several calls can be refused while the others run.
- `INVALID_ARGS`: An argument does not match its pattern, is too large, or `options` has a name that does not exist.
- `INVALID_ARGS`: `vars` does not match `input.schema`, or is larger than `input.maxBytes`.
- `INVALID_ARGS`: `messages` is missing for a context that needs it, or given for one that does not take it.
- `INVALID_ARGS`: `signal` was already aborted.
- `LIMIT_REACHED`: The conversation has 256 instances, or this declaration has 64.
- `LIMIT_REACHED`: The instructions and this call do not fit into `contextBudget`.
- `MODEL_UNSUPPORTED`: The player's model cannot use the tool this context needs.
- `NETWORK`: The platform could not be reached after three tries, or it could not take the call. It is not known whether the call started. Send it again with the same `idempotencyKey`.
- `NOT_SUPPORTED`: The page has no contexts, or the platform has switched them off.
- `PAUSED`: The card called too often for too long. New calls in this conversation are refused for `error.data.retryAfter` seconds.
- `RATE_LIMITED`: Too many calls started in a short time. Try again after `error.data.retryAfter` seconds.

#### Limits

- `vars`: 64 KiB as JSON, and `input.maxBytes` of the declaration, which is 16 KiB when it is left out.
- 16 calls at the same time in one conversation, one for each instance.
- 256 instances in one conversation, 64 for each declaration.

#### Versions

- Available since 2026-11-17.

Check `sdk.capabilities().contexts`. When it is `false`, the page has no contexts and the method rejects with `NOT_SUPPORTED`.

#### Notes

- The answer is not added to the chat. See [Put the result into the chat](#into-chat).
- `charged` can be above 0 for every `status`. What the AI wrote before a stop or an interruption is charged.
- A rejected call never charges, except that with `NETWORK` it is not known whether the call started.
- `onDelta` receives nothing for a context without `"stream": true`. The text then arrives with the result.

#### Examples

```js
async function greet() {
  try {
    const result = await sdk.context.run('npc', { who: 'Lina', line: 'Good morning.' }, { instance: 'lina', label: 'Lina' })
    sdk.debug.log(result.status, result.text, result.charged)
  } catch (error) {
    sdk.debug.log('Refused:', error.code)
  }
}

greet()
```

#### See also

[`sdk.context.stop`](#sdk.context.stop), [`sdk.context.list`](#sdk.context.list), [`sdk.context.quote`](context-models.md#sdk.context.quote), [`sdk.batch.open`](context-models.md#sdk.batch.open), [Run it and use the answer](#run), [Try again without paying twice](#retry)

### `sdk.context.stop` {#sdk.context.stop}

#### Name

`sdk.context.stop` - stop a running call

#### Synopsis

```ts
sdk.context.stop(callId: string): Promise<void>
```

#### Description

Asks the platform to stop one call. The call is asynchronous and returns before the answer has ended: `sdk.context.run` for that call fulfils shortly after with `status: 'stopped'`. If the answer finished first, its `status` is `complete`.

Stopping a call that has already ended succeeds and changes nothing.

#### Parameters

- `callId` (`string`): The `callId` in the result of `run`, or in an entry of `sdk.context.list`.

#### Return value

A Promise that fulfils with no value once the platform has accepted the request.

#### Errors

- `CONTEXT_UNAVAILABLE`: This conversation has no such call.
- `INVALID_ARGS`: `callId` is not a string, is empty, or is not the id of a call.
- `NETWORK`: The request failed or its answer did not arrive. The card can ask again.
- `NOT_SUPPORTED`: The page has no contexts, or the platform has switched them off.
- `RATE_LIMITED`: Too many calls in a short time. Nothing was done. When `error.data.retryAfter` is there, wait that many seconds.

#### Versions

- Available since 2026-11-17.

Check `sdk.capabilities().contexts`. When it is `false`, the page has no contexts and the method rejects with `NOT_SUPPORTED`.

#### Notes

- What was written before the stop is charged. A stop before any thinking or text appears is free.
- `run` returns `callId` only when the call has ended. To stop a call this page started, the card must pass a `signal` to `run`.

#### Examples

```js
async function stopAll() {
  const { entries } = await sdk.context.list('npc', { instance: 'lina', limit: 100 })
  for (const entry of entries) if (entry.status === 'streaming') await sdk.context.stop(entry.callId)
}

stopAll().catch((error) => sdk.debug.log('Refused:', error.code))
```

#### See also

[`sdk.context.run`](#sdk.context.run), [Show the text while it is written](#stream)

### `sdk.context.list` {#sdk.context.list}

#### Name

`sdk.context.list` - read the history of an instance

#### Synopsis

```ts
sdk.context.list(id: string, options?: { instance?: string; source?: string; afterSeq?: number; limit?: number }): Promise<{ entries: ContextEntry[]; nextAfterSeq: number }>
```

#### Description

Returns the entries that one instance recorded in this conversation, oldest first. The call is asynchronous, uses no AI and is free. It also reads contexts declared with `"visible": false`.

#### Parameters

- `id` (`string`): The `id` in the declaration.
- `options` (optional): Which entries to read.
  - `instance`: The key of the instance: 1 to 64 letters, digits, `_` or `-`. Left out: the default instance of this context.
  - `source`: The `workshopId` of the DLC that declares the context. Left out: the card itself.
  - `afterSeq`: Only entries with a higher `seq`. Left out: 0, from the start.
  - `limit`: 1 to 100 entries. Left out: 50.

#### Return value

A Promise with one page of entries.

- `entries`: The entries. Empty when nothing is recorded after `afterSeq`.
- `entries.seq`: The number of the entry in this instance. It only grows, and numbers can be missing.
- `entries.role`: `user` for what the context was told, `assistant` for its answer.
- `entries.content`: The text.
- `entries.vars`: The `vars` of the call.
- `entries.status`: `streaming` while the call is running. Afterwards how it ended, as in `run`.
- `entries.callId`: The id of the call.
- `entries.anchorSeq`: The position in the chat at which the entry was written.
- `entries.charged`: The credits the call used.
- `entries.settled`: `false` while `charged` can still change.
- `entries.toolCall`: The tool the AI answered with, as in `run`, with `reason` and `reasonCode`.
- `nextAfterSeq`: The value to pass as `afterSeq` for the next page.

#### Errors

- `CONTEXT_UNAVAILABLE`: The card declares no such context, or the DLC in `source` is not enabled.
- `CONTEXT_UNAVAILABLE`: The page has no conversation yet.
- `INVALID_ARGS`: `id`, `instance` or `source` does not match its pattern, or `options` has a name that does not exist, for example `instnace`.
- `INVALID_ARGS`: `afterSeq` is not a whole number from 0, or `limit` is out of range.
- `NETWORK`: The request failed or its answer did not arrive.
- `NOT_SUPPORTED`: The page has no contexts, or the platform has switched them off.
- `RATE_LIMITED`: Too many calls in a short time. Nothing was done. When `error.data.retryAfter` is there, wait that many seconds.

#### Versions

- Available since 2026-11-17.

Check `sdk.capabilities().contexts`. When it is `false`, the page has no contexts and the method rejects with `NOT_SUPPORTED`.

#### Notes

- To follow an instance, the card must keep `nextAfterSeq` and ask again when a call has ended, not on a timer.

#### Examples

```js
let last = 0
async function readNew() {
  const { entries, nextAfterSeq } = await sdk.context.list('npc', { instance: 'lina', afterSeq: last })
  last = nextAfterSeq || last
  return entries.filter((entry) => entry.role === 'assistant').map((entry) => entry.content)
}

readNew()
  .then((lines) => sdk.debug.log(lines))
  .catch((error) => sdk.debug.log('Refused:', error.code))
```

#### See also

[`sdk.context.instances`](#sdk.context.instances), [`sdk.context.truncate`](#sdk.context.truncate)

### `sdk.context.instances` {#sdk.context.instances}

#### Name

`sdk.context.instances` - list the instances of this conversation

#### Synopsis

```ts
sdk.context.instances(): Promise<ContextInstanceSummary[]>
```

#### Description

Returns every instance that has been used in this conversation, from the card and from its DLCs. The call is asynchronous, uses no AI and is free. Contexts declared with `"visible": false` are not in the list.

#### Return value

A Promise with an array, empty when no context has run. The order is not guaranteed.

- `context`: The `id` in the declaration.
- `instance`: The key of the instance. Empty for the default instance.
- `source`: `card`, or the `workshopId` of a DLC.
- `name`: The `name` in the declaration.
- `label`: The label from the first call, when it had one.
- `active`: `true` while the instance is answering.
- `lastStatus`: How the last call ended, as in `run`.
- `callCount`: How many calls it has made.
- `charged`: The credits these calls used.

#### Errors

- `CONTEXT_UNAVAILABLE`: The page has no conversation yet.
- `NETWORK`: The request failed or its answer did not arrive.
- `NOT_SUPPORTED`: The page has no contexts, or the platform has switched them off.
- `RATE_LIMITED`: Too many calls in a short time. Nothing was done. When `error.data.retryAfter` is there, wait that many seconds.

#### Versions

- Available since 2026-11-17.

Check `sdk.capabilities().contexts`. When it is `false`, the page has no contexts and the method rejects with `NOT_SUPPORTED`.

#### Examples

```js
sdk.context.instances()
  .then((list) => sdk.debug.log(list.map((item) => `${item.label || item.instance}: ${item.charged}`)))
  .catch((error) => sdk.debug.log('Refused:', error.code))
```

#### See also

[`sdk.context.list`](#sdk.context.list), [`sdk.context.drop`](#sdk.context.drop)

### `sdk.context.truncate` {#sdk.context.truncate}

#### Name

`sdk.context.truncate` - remove the end of a history

#### Synopsis

```ts
sdk.context.truncate(id: string, afterSeq: number, options?: { instance?: string; source?: string }): Promise<{ keptSeq: number }>
```

#### Description

Keeps the entries of one instance up to `afterSeq` and removes the later ones. The next call no longer knows them. The chat and the other instances do not change.

The call is asynchronous. If the instance is answering, the platform stops that call first and waits until its charge is settled.

#### Parameters

- `id` (`string`): The `id` in the declaration.
- `afterSeq` (`number`): The `seq` of the last entry to keep. `0` removes everything.
- `options` (optional): Which instance.
  - `instance`: The key of the instance: 1 to 64 letters, digits, `_` or `-`. Left out: the default instance of this context.
  - `source`: The `workshopId` of the DLC that declares the context. Left out: the card itself.

#### Return value

A Promise that fulfils when the entries are gone.

- `keptSeq`: The `afterSeq` that was applied.

#### Errors

- `BUSY`: The running call did not end in time. Nothing was removed. Try again.
- `CONTEXT_UNAVAILABLE`: The card declares no such context, or the DLC in `source` is not enabled.
- `CONTEXT_UNAVAILABLE`: The instance has never been used, or the page has no conversation yet.
- `INVALID_ARGS`: `id`, `instance` or `source` does not match its pattern, or `options` has a name that does not exist, for example `instnace`.
- `INVALID_ARGS`: `afterSeq` is not a whole number from 0.
- `NETWORK`: The request failed or its answer did not arrive.
- `NOT_SUPPORTED`: The page has no contexts, or the platform has switched them off.
- `RATE_LIMITED`: Too many calls in a short time. Nothing was done. When `error.data.retryAfter` is there, wait that many seconds.

#### Versions

- Available since 2026-11-17.

Check `sdk.capabilities().contexts`. When it is `false`, the page has no contexts and the method rejects with `NOT_SUPPORTED`.

#### Notes

- Removed entries cannot be restored, and their charge is not returned.
- The instance keeps its `label` and `worldbooks`. To change them, use `sdk.context.drop`.

#### Examples

```js
async function takeBack() {
  const { entries } = await sdk.context.list('npc', { instance: 'lina' })
  const question = entries.filter((entry) => entry.role === 'user').at(-1)
  if (question) await sdk.context.truncate('npc', question.seq - 1, { instance: 'lina' })
}

takeBack().catch((error) => sdk.debug.log('Refused:', error.code))
```

#### See also

[`sdk.context.list`](#sdk.context.list), [`sdk.context.drop`](#sdk.context.drop)

### `sdk.context.drop` {#sdk.context.drop}

#### Name

`sdk.context.drop` - delete an instance

#### Synopsis

```ts
sdk.context.drop(id: string, options?: { instance?: string; source?: string }): Promise<void>
```

#### Description

Deletes one instance with its history, `label` and `worldbooks`. The next `run` with the same key creates a new instance. The deleted one no longer counts towards the number of instances.

The call is asynchronous. If the instance is answering, the platform stops that call first and waits until its charge is settled.

#### Parameters

- `id` (`string`): The `id` in the declaration.
- `options` (optional): Which instance.
  - `instance`: The key of the instance: 1 to 64 letters, digits, `_` or `-`. Left out: the default instance of this context.
  - `source`: The `workshopId` of the DLC that declares the context. Left out: the card itself.

#### Return value

A Promise that fulfils with no value once the instance is gone.

#### Errors

- `BUSY`: The running call did not end in time. Try again.
- `CONTEXT_UNAVAILABLE`: The card declares no such context, or the DLC in `source` is not enabled.
- `CONTEXT_UNAVAILABLE`: The instance has never been used, or the page has no conversation yet.
- `INVALID_ARGS`: `id`, `instance` or `source` does not match its pattern, or `options` has a name that does not exist, for example `instnace`.
- `NETWORK`: The request failed or its answer did not arrive.
- `NOT_SUPPORTED`: `sdk.capabilities().channels` is `false`.
- `RATE_LIMITED`: Too many calls in a short time. Nothing was done. When `error.data.retryAfter` is there, wait that many seconds.

#### Versions

- Available since 2026-12-19.

Check `sdk.capabilities().channels`. When it is `false`, `sdk.context.truncate` with `0` empties the history but keeps the instance.

#### Notes

- A deleted instance cannot be restored, and its charge is not returned.

#### Examples

```js
if (sdk.capabilities().channels) {
  sdk.context.drop('npc', { instance: 'lina' }).catch((error) => sdk.debug.log('Refused:', error.code))
}
```

#### See also

[`sdk.context.truncate`](#sdk.context.truncate), [`sdk.context.instances`](#sdk.context.instances)

### `sdk.context.showRunning` {#sdk.context.showRunning}

#### Name

`sdk.context.showRunning` - show or hide the bubble of running calls

#### Synopsis

```ts
sdk.context.showRunning(visible: boolean): Promise<void>
```

#### Description

Shows or hides the bubble with which the page tells the player how many calls are running. The calls themselves do not change. The setting lasts until the page is reloaded; then the bubble is shown again.

#### Parameters

- `visible` (`boolean`): `false` hides the bubble, `true` shows it.

#### Return value

A Promise that fulfils with no value once the page has changed.

#### Errors

- `INVALID_ARGS`: `visible` is not `true` or `false`.
- `NOT_SUPPORTED`: `sdk.capabilities().runningBubble` is `false`.

#### Versions

- Available since 2026-12-24.

Check `sdk.capabilities().runningBubble`. When it is `false`, the bubble is always shown.

#### Notes

- The bubble appears again, even when hidden, while the platform has paused the card for calling too often (`PAUSED`).
- While the bubble is hidden, the card must show its own button to stop. The player can also stop every call from the card activity records in the More menu.

#### Examples

```js
if (sdk.capabilities().runningBubble) {
  sdk.context.showRunning(false).catch((error) => sdk.debug.log('Refused:', error.code))
}
```

#### See also

[`sdk.context.stop`](#sdk.context.stop), [Keep a secret phase secret](#secret)

### `sdk.main.onCompose` {#sdk.main.onCompose}

#### Name

`sdk.main.onCompose` - set the function that writes the chat's request

#### Synopsis

```ts
sdk.main.onCompose(handler: ComposeHandler | null): void
```

#### Description

Registers `handler` for a card that declares `"main": { "assembly": "client" }`. Each time the player sends a message from the input box, the page calls `handler` with the text and sends the messages it returns to the AI in the chat.

The registration is synchronous. A later call replaces the handler, and `null` removes it. The page waits 5 seconds for the handler. If the handler throws, takes longer or returns messages that do not follow the rules, nothing is sent or charged, the text stays in the input box, and the player sees a short notice. If the player changes the text during the wait, nothing is sent either.

#### Parameters

- `handler` (`ComposeHandler | null`): A function that receives the text and returns the messages or a Promise of them, or `null`. The messages follow the rules of `messages` in `sdk.context.run`: 1 to 1000 of them, 1 MiB in all, the last one a `user` message that is not empty.

#### Errors

- `INVALID_ARGS`: `handler` is not a function or `null`.
- `NOT_SUPPORTED`: The page has no contexts, or the platform has switched them off.

#### Versions

- Available since 2026-11-17.

Check `sdk.capabilities().contexts`. When it is `false`, the method throws `NOT_SUPPORTED`.

#### Notes

- The errors are thrown, not returned as a rejected Promise.
- On a card that does not declare `"assembly": "client"`, the card must not register a handler: the platform refuses the player's messages.
- The handler is not called for `sdk.message.send`. Pass `messages` there.

#### Examples

```js
const turns = []

function compose(text) {
  return [...turns.slice(-20), { role: 'user', content: text }]
}

try {
  sdk.main.onCompose(compose)
} catch (error) {
  sdk.debug.log('Refused:', error.code)
}
```

#### See also

[`sdk.message.send`](messages.md#sdk.message.send), [`sdk.context.run`](#sdk.context.run), [Write the chat's own request](#main)

## Types {#types}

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
