# Messages

Send a message for the player, follow what the AI writes, add to a message bubble, and change a reply.

The chat is one list of messages from the player and the AI. A card can send a message in the player's name, read every message as it appears, and rewrite the AI's latest reply.

## Send a message {#send}

```js
const look = document.createElement('button')
look.textContent = 'Look around'
sdk.stage.el().append(look)
sdk.stage.open('content')

look.onclick = () => {
  sdk.message.send('I look around the room.')
    .catch((error) => sdk.debug.log('Refused:', error.code))
}
```

A message sent from a click goes out at once. At any other time the page first asks the player, because every message costs credits. The call must run in the click handler itself: after an `await` or a timer, it no longer counts as a click.

The AI's answer does not come back from `send`. Read it from the events.

## Read what the AI writes {#read}

```js
let story = ''

sdk.on('message:stream', ({ role, content }) => {
  if (role === 'ai') sdk.debug.log('So far:', content.length)
})

sdk.on('message:done', ({ role, content }) => {
  if (role !== 'ai') return
  story = content
  sdk.debug.log('The AI wrote:', story)
})
```

`content` is the text as the AI wrote it, before display rules. These events arrive in this order:

| What happens | Events |
|---|---|
| The page opens, or the player changes to another conversation | For each loaded message `message:new`, `message:mount`, `message:done`. A message far above the visible part gets no `message:mount` until the player scrolls to it. |
| The player sends a message | `message:new`, `message:mount` |
| The AI answers | `message:new`, `message:mount`, any number of `message:stream`, `message:done`, `message:mount` |
| Older messages are loaded | `message:new`, and `message:done` for the AI's replies |
| A finished message is rewritten, continued or generated again | `message:unmount`, then the events of a new message, with a new `id` |
| A message is removed | `message:unmount` |

`message:done` therefore also arrives for old messages. A card that acts on a reply, for example by paying a reward, must check that it is waiting for one:

```js
let waiting = false
const fight = document.createElement('button')
fight.textContent = 'Attack'
sdk.stage.el().append(fight)
sdk.stage.open('content')

fight.onclick = () => {
  waiting = true
  sdk.message.send('I attack the wolf.').catch((error) => {
    waiting = false
    sdk.debug.log('Refused:', error.code)
  })
}

sdk.on('message:done', ({ role, content }) => {
  if (role !== 'ai' || !waiting) return
  waiting = false
  if (content.includes('Victory')) sdk.debug.log('Reward the player')
})
```

### Show the latest reply on a screen of your own {#latest}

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

Older replies can arrive after newer ones, so the script asks the page which reply is the last. `document.body` is used because in a message event `document.querySelectorAll` does not search the bubbles of other messages. No event says that all messages have been loaded.

`content` is plain text. `sdk` has no function that applies the display rules or Markdown to it.

### When a turn fails {#failed}

A turn that fails sends no event for the notice the player sees. `generation:outcome` reports it.

## Add to a message bubble {#bubble}

```js
sdk.on('message:mount', ({ role }) => {
  const body = document.querySelector('[data-chat="message-body"]')
  if (role !== 'ai' || !body || body.querySelector('.more')) return
  const more = document.createElement('button')
  more.className = 'more'
  more.textContent = 'Tell me more'
  more.onclick = () => {
    sdk.message.send('Tell me more.').catch((error) => sdk.debug.log('Refused:', error.code))
  }
  body.append(more)
})
```

Inside a message event, `document.querySelector`, `document.querySelectorAll` and `document.getElementById` search the bubble of that message first, then the parts of the page outside the messages. They never return the content of another message. The same holds in a click handler of an element in the bubble.

The bubble is drawn again when the reply is finished and when the player scrolls back to it, so the card must add its parts in `message:mount`, every time.

The display rules of a long card can finish after `message:mount` and `message:done`. The page then replaces what the rules drew, without another event:

- An element that the card appended to `message-body` stays.
- A change that the card made to an element drawn by a rule is lost, and so is a handler on it. The card must handle clicks on `document`, or watch `message-body` with a `MutationObserver` and make the change again.

### Add the same part only once {#once}

[A script that belongs to a message](scripts.md#message-scripts) is not guaranteed to run only once. The same script runs again when the player changes to another conversation or scrolls back to a message that was taken off the page. A mark on `window` that says it has already run may have been cleared, while a `MutationObserver` it created earlier still works.

Before it adds a part, the script must therefore check whether the page already has it. A variable alone must not be used to remember this. This script adds one line to each `<div class="choices"></div>`, and there is still only one line when it runs again:

```html
<script>
(() => {
  const addHint = () => {
    for (const box of document.querySelectorAll('.choices')) {
      if (box.querySelector('.choices-hint')) continue
      const hint = document.createElement('p')
      hint.className = 'choices-hint'
      hint.textContent = 'Choose one to begin'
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

Stopping the earlier `MutationObserver` first does not replace this check: on the classic page, it can add the part before the script runs again.

## Change the latest reply {#edit}

```js
let reply = null
sdk.on('message:done', ({ role, serverId, content }) => {
  if (role === 'ai') reply = serverId ? { serverId, content } : null
})

const rename = document.createElement('button')
rename.textContent = 'Call her Mia'
sdk.stage.el().append(rename)
sdk.stage.open('content')

rename.onclick = () => {
  if (!reply) return
  sdk.message.edit(reply.serverId, reply.content.replaceAll('Lina', 'Mia'))
    .catch((error) => sdk.debug.log('Refused:', error.code))
}
```

Only the last message can be changed, and only when the AI wrote it. This uses no AI and is free.

## Common mistakes {#mistakes}

- **Waiting for `send` to get the answer.** The Promise only says that the message was taken. Use `message:done`.
- **Sending after an `await`.** The page then asks the player every time. Send first, do the rest later.
- **Sending again after `UNAUTHORIZED`.** The player said no. Wait for the next click.
- **Acting on old replies.** `message:done` arrives again for every loaded message each time the page opens.
- **Storing `id`.** It changes when the page is loaded again. Store `serverId`.

## Reference {#reference}

### `sdk.message.send` {#sdk.message.send}

#### Name

`sdk.message.send` - send a message in the player's name

#### Synopsis

```ts
sdk.message.send(text?: string, options?: MessageSendOptions): Promise<void>
```

#### Description

Sends `text` to the chat as a message from the player. The AI answers it, and the player pays for the answer.

The call is asynchronous. Inside a click, a tap or a key press other than Escape, the message goes out at once. Otherwise the page shows a dialog and waits for the player. In the dialog a signed-in player can choose not to be asked again for this card; the page then asks again after 10 messages in a row without a click or tap.

What the Promise reports depends on `options`. With one of the options below, it settles when the platform has accepted or refused the message. Without them, it fulfils when the page has taken the message over, and a later refusal, for example for missing credits, appears only in the chat and in `generation:outcome`.

#### Parameters

- `text` (`string`, optional): The message. Left out: the text in the input box.
- `options` (`MessageSendOptions`, optional): How the message is sent. An object with none of these fields, or a value that is not an object, is ignored.
  - `tool`: The name of a [card tool](tools.md) the AI must answer with. Next to `tool`, any other unknown field is refused.
  - `as`: `'card'` marks the message as sent by the card. The AI reads it as a player message all the same.
  - `from`: The context whose result this is, shown with the message. It needs `as: 'card'`. `context` is its `id`, `instance` and `source` are those of `sdk.context.run`.
  - `batch`: A `batchId` from `sdk.batch.open`. The answer is paid from that budget.
  - `messages`: What the AI reads in place of the chat history, for a card with `"assembly": "client"`. The rules are those of `messages` in `sdk.context.run`.

#### Return value

A Promise without a value.

#### Errors

- `BATCH_CLOSED`: The batch is closed, has expired or does not exist.
- `BUSY`: The AI in the chat is answering, or a DLC is being switched on or off.
- `CONTEXT_UNAVAILABLE`: The context in `from` does not exist, has never been used, or is hidden from the player.
- `HOST_DENIED`: The player is not signed in. The page asks them to sign in and keeps the text.
- `HOST_DENIED`: The conversation cannot take a message at the moment, or the player did not accept a change of model. The card cannot tell this from a missing sign-in.
- `INSUFFICIENT`: The player or the batch has too few credits. Only with one of the options.
- `INVALID_ARGS`: `text` is not a string, or the message is empty.
- `INVALID_ARGS`: An option does not follow the rules, `from` is used without `as: 'card'`, or `options` has a field `tools` or `schema`.
- `INVALID_ARGS`: `messages` is missing on a card with `"assembly": "client"`, or used on another card.
- `NETWORK`: The platform refused the message for a reason that has no code of its own. This includes a `tool` that the card does not declare, and a `tool` in Agent mode or on a card with several characters.
- `NOT_SUPPORTED`: The page cannot send, for example while the player reads an old conversation.
- `NOT_SUPPORTED`: The page does not have card tools, or it has no contexts and `as`, `from`, `batch` or `messages` was used.
- `RATE_LIMITED`: More than 3 messages from clicks, or more than 3 without a click, within 60 seconds.
- `UNAUTHORIZED`: The player refused in the dialog.

#### Limits

- 3 messages from clicks and 3 others within 60 seconds.

#### Versions

- Available since 2026-10-06.

`tool` needs `sdk.message.capabilities().tools`. `as`, `from`, `batch` and `messages` need `sdk.capabilities().contexts`. The method itself is on every page that runs card scripts.

#### Notes

- Text that the player has typed but not sent is lost when the card's message goes out.
- When the platform does not answer within 45 seconds, the Promise fulfils.

#### Examples

```js
const wait = document.createElement('button')
wait.textContent = 'Wait an hour'
sdk.stage.el().append(wait)
sdk.stage.open('content')

wait.onclick = () => {
  sdk.message.send('I wait for an hour.')
    .then(() => sdk.debug.log('Sent'))
    .catch((error) => sdk.debug.log('Refused:', error.code))
}
```

#### See also

[`sdk.message.edit`](#sdk.message.edit), [`message:done`](#message:done), [Send a message](#send)

### `sdk.message.edit` {#sdk.message.edit}

#### Name

`sdk.message.edit` - rewrite the AI's latest reply

#### Synopsis

```ts
sdk.message.edit(id: string, text: string): Promise<void>
```

#### Description

Replaces the text of the last message in the conversation, which must be a finished reply of the AI. The AI reads the new text on its next turn. No AI is used and nothing is charged.

The call is asynchronous. Inside a click or a tap it runs at once; otherwise the page asks the player first, as for `sdk.message.send`. The Promise fulfils when the page has taken the change over, before the platform has saved it. When it is saved, the old bubble is removed and the message appears again: `message:unmount`, `message:new`, `message:mount`, `message:done`, with a new `id`.

#### Parameters

- `id` (`string`): The `serverId` of the message, from a message event.
- `text` (`string`): The new text.

#### Return value

A Promise without a value.

#### Errors

- `HOST_DENIED`: The page cannot change messages, for example while the player reads an old conversation.
- `INVALID_ARGS`: `id` or `text` is not a string or is empty.
- `INVALID_ARGS`: The loaded part of the conversation has no message with this `id`.
- `RATE_LIMITED`: More than 10 calls within 60 seconds.
- `UNAUTHORIZED`: The player refused in the dialog.

#### Limits

- 10 calls within 60 seconds.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Notes

- The Promise also fulfils when nothing is changed: while the AI is answering, and when `id` is an earlier reply. The player then sees a short notice.
- The opening message and the player's messages have no `serverId` and cannot be changed.
- The result of a [card tool](tools.md) is removed from a message that is rewritten.

#### Examples

```js
let latest = null
sdk.on('message:done', ({ role, serverId }) => { if (role === 'ai') latest = serverId })

const quiet = document.createElement('button')
quiet.textContent = 'Skip this scene'
sdk.stage.el().append(quiet)
sdk.stage.open('content')

quiet.onclick = () => {
  if (!latest) return
  sdk.message.edit(latest, 'The night passes without a sound.')
    .catch((error) => sdk.debug.log('Refused:', error.code))
}
```

#### See also

[`sdk.message.send`](#sdk.message.send), [`message:done`](#message:done), [Change the latest reply](#edit)

### `message:new` {#message:new}

#### Name

`message:new` - a message was added to the list

#### Synopsis

```ts
sdk.on('message:new', (data: MessageEvent) => void)
```

#### Description

Sent once when a message is added: for every loaded message when the page opens or the conversation changes, for older messages when they are loaded, and for each new message. It comes before the bubble is drawn. A reply of the AI starts with empty `content`.

#### Parameters

- `data` (`MessageEvent`): The message.
  - `id`: The name of the message on this page. It is not the same after the page is loaded again.
  - `role`: `user` for the player, `ai` for the AI.
  - `content`: The text so far, before display rules.
  - `serverId`: The name of a finished AI reply on the platform. It stays the same after the page is loaded again. `null` for the player's messages, for the opening message and for a reply that is not finished.
  - `toolCall`: The result of a card tool, as in `message:done`. Only on a finished reply that asked for one.
  - `reason`: Why there is no result, as in `message:done`.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Notes

- A handler that is registered later does not receive earlier events.
- Notices in the chat, for example about missing credits, are not messages and send no event.

#### Examples

```js
sdk.on('message:new', ({ id, role }) => sdk.debug.log(role, id))
```

#### See also

[`message:mount`](#message:mount), [`message:done`](#message:done), [Read what the AI writes](#read)

### `message:mount` {#message:mount}

#### Name

`message:mount` - the bubble of a message was drawn

#### Synopsis

```ts
sdk.on('message:mount', (data: MessageEvent) => void)
```

#### Description

Sent each time the bubble of a message is in the page and ready: when it is first drawn, again when an AI reply is finished, and again when the player scrolls back to a bubble that was taken out. A handler that is registered later receives the last event of every bubble that is in the page.

#### Parameters

- `data` (`MessageEvent`): The message, with the fields of `message:new`.
  - See `message:new`.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Notes

- While the handler runs, `document.querySelector`, `document.querySelectorAll` and `document.getElementById` search this bubble first and never return the content of another message. After an `await` or in a timer they search the whole page.
- Anything the card added to an earlier bubble of the message is gone.
- The order of these events is not the order of the story: older messages come when the player scrolls up.

#### Examples

```js
sdk.on('message:mount', ({ role }) => {
  const body = document.querySelector('[data-chat="message-body"]')
  if (body) body.classList.toggle('from-player', role === 'user')
})
```

#### See also

[`message:unmount`](#message:unmount), [`message:new`](#message:new), [Add to a message bubble](#bubble)

### `message:stream` {#message:stream}

#### Name

`message:stream` - the AI has written more

#### Synopsis

```ts
sdk.on('message:stream', (data: { id: string; role: 'user' | 'ai'; content: string }) => void)
```

#### Description

Sent while the AI writes, each time the page receives more text. The number of events and the size of the steps are not guaranteed.

#### Parameters

- `data`: The message so far.
  - `id`: The name of the message on this page, as in `message:new`.
  - `role`: `ai`.
  - `content`: The whole text so far, not only the new part.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Notes

- When the player has turned streaming off, or the answer arrives in one piece, there is no `message:stream`, only `message:done`.
- The text may stop in the middle of a tag or of JSON. The card must read structured text in `message:done`.

#### Examples

```js
sdk.on('message:stream', ({ content }) => sdk.debug.log(content.slice(-20)))
```

#### See also

[`message:done`](#message:done), [Read what the AI writes](#read)

### `message:done` {#message:done}

#### Name

`message:done` - a message is finished

#### Synopsis

```ts
sdk.on('message:done', (data: MessageDoneEvent) => void)
```

#### Description

Sent once for each finished message on this page. For a reply of the AI it comes when the text is complete, or when the player stopped it or it was cut off. For the messages of the player it comes only when they are loaded with the page, not when they are sent. A handler that is registered later receives the event of every finished message that is still in the list.

#### Parameters

- `data` (`MessageDoneEvent`): The message, with the final text.
  - `id`: The name of the message on this page, as in `message:new`.
  - `role`: `user` for the player, `ai` for the AI.
  - `content`: The final text, before display rules. It can be empty.
  - `serverId`: The name of the message on the platform, as in `message:new`.
  - `toolCall`: The result of the [card tool](tools.md#read) the message was sent with. `null` when the AI gave none. Without a tool the field is missing.
  - `reason`: Why `toolCall` is `null`: `unsupported`, `missing`, `multiple_calls` or `interrupted`.
  - `reasonCode`: More about `reason`: `service_unavailable` when the model could not be reached, `output_limit` when the reply ran out of space.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Notes

- The event also arrives for old messages each time the page opens. The card must not count or reward by it alone.
- The bubble of a message far above the visible part is not in the page. The card must change bubbles in `message:mount`, not here.

#### Examples

```js
sdk.on('message:done', ({ role, content }) => {
  if (role === 'ai') sdk.debug.log(content)
})
```

#### See also

[`message:stream`](#message:stream), [`message:mount`](#message:mount), [`sdk.message.send`](#sdk.message.send), [Read what the AI writes](#read)

### `message:unmount` {#message:unmount}

#### Name

`message:unmount` - the bubble of a message was taken out

#### Synopsis

```ts
sdk.on('message:unmount', (data: MessageEvent) => void)
```

#### Description

Sent before a bubble leaves the page: when the message is removed or replaced, when the conversation changes, and when the player scrolls about two screens away from it. A bubble that was scrolled away is drawn again on the way back, with a new `message:mount`. The last two messages and a reply that is being written are never taken out by scrolling.

#### Parameters

- `data` (`MessageEvent`): The message, with the fields of `message:new`.
  - See `message:new`.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Notes

- The card must stop timers and animations that belong to this bubble here.

#### Examples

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

#### See also

[`message:mount`](#message:mount), [Add to a message bubble](#bubble)

## Types {#types}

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
