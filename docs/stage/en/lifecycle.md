# Start, events and functions

The order in which a page starts, how a script listens to events, and how it finds out what a page offers.

A script runs once when the page opens. Everything later reaches it through events.

## What happens when a page opens {#order}

1. The scripts of the card run.
2. For each message on the page: `message:new`, `message:mount`, `message:done`.
3. `ready`.

The page loads only the newest 30 messages. Older ones follow when the player scrolls up, with the same events. A card that needs the whole story reads the [conversation history](history.md). A card that works out its state from the messages must [save the result](saves.md), because the next visit starts from other messages.

When the player changes to another conversation, the page is not loaded again and the scripts do not run again:

1. `stage:close`, if the author stage was open.
2. `conversation:switch`.
3. For each message of the new conversation: `message:new`, `message:mount`, `message:done`.

`ready` fires only once. Variables of the script keep their values, so a card has to replace what belongs to the old conversation:

```js
let clues = []
const begin = () => {
  clues = []
  sdk.stage.el().textContent = 'No clues yet.'
}
sdk.on('conversation:switch', begin)
sdk.on('message:done', ({ role, content }) => {
  if (role === 'ai' && content.includes('[clue]')) clues.push(content)
  sdk.stage.el().textContent = `${clues.length} clues`
})
begin()
sdk.stage.open('content')
```

## Events {#events}

| Name | Meaning |
|---|---|
| [`back`](layout.md#back) | the player pressed the Back arrow of the page |
| [`conversation:switch`](#conversation:switch) | the player changed to another conversation |
| [`dispose`](#dispose) | the page is closing |
| [`generation:outcome`](generation.md#generation:outcome) | the failure notice appeared, changed or went away |
| [`generation:phase`](generation.md#generation:phase) | the AI entered another phase |
| [`input:change`](input.md#input:change) | the text in the input box changed |
| [`message:done`](messages.md#message:done) | a message is finished |
| [`message:mount`](messages.md#message:mount) | the bubble of a message was drawn |
| [`message:new`](messages.md#message:new) | a message was added to the list |
| [`message:stream`](messages.md#message:stream) | the AI has written more |
| [`message:unmount`](messages.md#message:unmount) | the bubble of a message was taken out |
| [`model:change`](generation.md#model:change) | the model, its cost or its abilities changed |
| [`ready`](#ready) | the messages of the page are drawn |
| [`share:change`](share.md#share:change) | the values of sdk.share changed |
| [`stage:close`](layout.md#stage:close) | the platform closed the author stage |
| [`state:change`](state.md#state:change) | the card values changed |
| [`theme:change`](styles.md#theme:change) | the page changed between light and dark |

- A handler gets one argument, `data`, or none.
- An error in a handler does not stop the other handlers.
- A handler cannot be removed. It works until the page is closed. `sdk.off` and `sdk.once` do not exist.
- A name that is not in the table is accepted, and its handler is never called.
- Notices of the platform between the messages fire no events.

A handler can be added after an event fired. It is then called with `message:mount` and `message:done` for each message on the page, and once with `state:change` for the present values. All other events are not repeated.

## Ask before you use a function {#detect}

Not every page offers every function. The preview in the editor has fewer than a real conversation, and a page that has been open for a long time can lack a newer one. The table shows how to find out:

| Function | How to find out |
|---|---|
| Several AIs, event stream, model menu | [`sdk.capabilities()`](#sdk.capabilities) |
| Card tools | `sdk.message.capabilities().tools` |
| Conversation history | `sdk.history.capabilities().available` |
| All others | Call it, and handle the errors `HOST_DENIED` and `NOT_SUPPORTED` |

```js
const can = sdk.capabilities?.() ?? {}
sdk.stage.el().textContent = can.contexts ? 'Every guest thinks for themselves.' : 'One narrator speaks for all.'
sdk.stage.open('content')
```

## Common mistakes {#mistakes}

- **Waiting for `ready` after a change of conversation.** It does not fire again. Use `conversation:switch`.
- **Adding a handler inside a handler.** Each call adds one more, and they all run. Add handlers once, at the start.
- **Saving in `dispose`.** The page is already closing, and the request may not get through. Save when a value changes.

## Reference {#reference}

### `sdk.on` {#sdk.on}

#### Name

`sdk.on` - listen to an event

#### Synopsis

```ts
sdk.on(event: string, handler: (payload?: unknown) => void): void
```

#### Description

Calls the handler each time the event fires. Several handlers for one event run in the order in which they were added.

#### Parameters

- `event` (`string`): the name of the event. See [the table](#events).
- `handler` (`(payload?: unknown) => void`): a function. It gets `data` of the event, or nothing.

#### Errors

None.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Notes

- For `message:mount`, `message:done` and `state:change`, the handler can be called at once, before `sdk.on` returns, for what has already happened.

#### Examples

```js
sdk.on('message:done', ({ role, content }) => {
  if (role === 'ai') sdk.debug.log('Length of the reply:', content.length)
})
```

#### See also

[`ready`](#ready), [`message:done`](messages.md#message:done), [Events](#events)

### `ready` {#ready}

#### Name

`ready` - the messages of the page are drawn

#### Synopsis

```ts
sdk.on('ready', () => void)
```

#### Description

Fires once, after the events of all messages that were on the page when it opened.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Notes

- A handler added later is not called. Scripts of display rules always run before this event.

#### Examples

```js
sdk.on('ready', () => {
  sdk.stage.el().textContent = 'Welcome.'
  sdk.stage.open('content')
})
```

#### See also

[`sdk.on`](#sdk.on), [`conversation:switch`](#conversation:switch), [What happens when a page opens](#order)

### `conversation:switch` {#conversation:switch}

#### Name

`conversation:switch` - the player changed to another conversation

#### Synopsis

```ts
sdk.on('conversation:switch', (data: { conversationId: string } | undefined) => void)
```

#### Description

Fires after a conversation save was opened, copied or started, and before the messages of the new conversation are drawn. The author stage is already closed.

#### Parameters

- `data`: the new conversation. It is missing when the new conversation has no `id` yet.
  - `conversationId`: the `id` of the conversation, as `sdk.archive.list()` returns it.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Notes

- Values in `sdk.save` belong to the player and the card, not to one conversation. They do not change here.

#### Examples

```js
sdk.on('conversation:switch', (data) => {
  sdk.debug.log(data ? 'Now in ' + data.conversationId : 'A new conversation')
})
```

#### See also

[`sdk.archive.open`](archives.md#sdk.archive.open), [`sdk.archive.start`](archives.md#sdk.archive.start), [Keep separate progress for each conversation](saves.md#per-conversation)

### `dispose` {#dispose}

#### Name

`dispose` - the page is closing

#### Synopsis

```ts
sdk.on('dispose', () => void)
```

#### Description

Fires when the page is closed or the card is loaded again. Requests that have not ended are given up.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Notes

- Not guaranteed when the browser or the phone ends the page by itself.

#### Examples

```js
const clock = setInterval(() => {}, 1000)
sdk.on('dispose', () => clearInterval(clock))
```

#### See also

[Save often without reaching the limit](saves.md#save-often)

### `sdk.capabilities` {#sdk.capabilities}

#### Name

`sdk.capabilities` - tell which functions this page offers

#### Synopsis

```ts
sdk.capabilities(): { contexts: boolean; channels: boolean; modelPicker: boolean; runningBubble: boolean; rooms: boolean; roomAi: boolean; roomAsk: boolean }
```

#### Description

The call is synchronous. The values can change while the page is open. Read them when they are needed.

For multiplayer cards, also check `rooms`, `roomAi` and `roomAsk` separately. See [Multiplayer rooms](rooms.md).

#### Return value

an object with one `true` or `false` for each function.

- `contexts`: the card can call the AI by itself: [`sdk.context`](contexts.md), `sdk.batch`, `sdk.main` and `sdk.state.set`.
- `channels`: the [event stream](channel.md) `sdk.channel`, and `sdk.context.drop`.
- `modelPicker`: `sdk.context.pickModel`.
- `runningBubble`: `sdk.context.showRunning`.

#### Errors

None.

#### Versions

- Available since 2026-11-17.

Every page that runs card scripts has it.

#### Notes

- Functions that are not in this list have [another way to find out](#detect).

#### Examples

```js
const { contexts, modelPicker } = sdk.capabilities()
sdk.debug.log('Several AIs:', contexts, 'Model menu:', modelPicker)
```

#### See also

[Ask before you use a function](#detect), [`sdk.message.capabilities`](tools.md#sdk.message.capabilities), [`sdk.history.capabilities`](history.md#sdk.history.capabilities)

### `sdk.version` {#sdk.version}

#### Name

`sdk.version` - version of sdk

#### Synopsis

```ts
sdk.version: string
```

#### Description

A text. Its value is `1`. New functions are added without a change of this value, so it does not tell what a page offers.

#### Errors

None.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Examples

```js
sdk.debug.log(sdk.version)
```

#### See also

[`sdk.capabilities`](#sdk.capabilities), [Ask before you use a function](#detect)

### `sdk.debug.log` {#sdk.debug.log}

#### Name

`sdk.debug.log` - write to the debug panel

#### Synopsis

```ts
sdk.debug.log(...args: unknown[]): void
```

#### Description

Adds one line to the [debug panel](scripts.md#debug). Nothing happens on pages where the panel is closed, so the calls can stay in a published card.

#### Parameters

- `args` (`unknown[]`): any number of values. Objects are written as JSON.

#### Errors

None.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Examples

```js
sdk.debug.log('Coins:', { gold: 3, silver: 12 })
```

#### See also

[Find a mistake](scripts.md#debug)
