# Conversation history

Read all messages of the conversation, also those that are not on the page, and notice every change.

The page draws only the messages near the visible part. A card that calculates something from the whole story, such as a diary or a score, reads the messages with `sdk.history`.

## Read everything {#read-all}

```js
async function readAll() {
  for (;;) {
    try {
      const messages = []
      let page = await sdk.history.list({ content: true })
      messages.push(...page.items)
      while (!page.complete) {
        page = await sdk.history.list({ content: true, cursor: page.cursor, revision: page.revision })
        messages.push(...page.items)
      }
      return messages
    } catch (error) {
      if (error.code !== 'HISTORY_STALE') throw error
    }
  }
}

if (sdk.history.capabilities().available) {
  readAll()
    .then((messages) => sdk.debug.log(messages.length, 'messages'))
    .catch((error) => sdk.debug.log('Refused:', error.code))
}
```

Use the result only when the last page has `complete: true`. When the conversation changes during the read, the next page is refused with `HISTORY_STALE`, and the read begins again.

## Keep a result up to date {#follow}

A change can come from this page or from another device. Mark the result as old when `onChange` reports something, and read again. Only one read runs at a time. When something changes during the read, it begins again, at most three times:

```js
let old = true
let reading = false
const total = document.createElement('p')
sdk.stage.el().append(total)
sdk.stage.open('content')

async function count() {
  if (reading || !sdk.history.capabilities().available) return
  reading = true
  try {
    for (let tries = 0; old && tries < 3; tries += 1) {
      old = false
      try {
        let page = await sdk.history.list()
        let n = page.items.length
        while (!page.complete) {
          page = await sdk.history.list({ cursor: page.cursor, revision: page.revision })
          n += page.items.length
        }
        total.textContent = `${n} messages so far`
      } catch (error) {
        old = true
        if (error.code !== 'HISTORY_STALE') throw error
      }
    }
  } finally {
    reading = false
  }
}

const stop = sdk.history.onChange(({ final }) => {
  old = true
  if (final) count().catch((error) => sdk.debug.log('Refused:', error.code))
})
sdk.on('dispose', stop)
```

## Which reply belongs to which message {#reply-to}

`replyTo` of an AI message is the `id` of the message of the player that led to it. It is `null` when the platform cannot tell, for example in older conversations. Do not take the message before it instead.

When a reply is written again, both messages get a new `id`. When the player edits a reply, its `id` stays.

## Common mistakes {#mistakes}

- **Taking an error for an empty conversation.** After an error nothing is known. Keep the last result or show none.
- **Comparing `id` with `serverId` of the message events.** They are different names. Do not mix them.
- **Reading everything after each piece of text.** Text that is still arriving is not in the history. Wait for `onChange`.

## Reference {#reference}

### `sdk.history.capabilities` {#sdk.history.capabilities}

#### Name

`sdk.history.capabilities` - tell whether the history can be read

#### Synopsis

```ts
sdk.history.capabilities(): HistoryCapabilities
```

#### Description

The call is synchronous. The value can change while the page is open.

#### Return value

an object.

- `version`: `1`.
- `available`: `true` when `sdk.history.list` can be used now.
- `reason`: why it is not available, for debugging. Its values are not guaranteed.

#### Errors

None.

#### Versions

- Available since 2026-10-25.

Every page that runs card scripts has it.

#### Examples

```js
sdk.debug.log(sdk.history.capabilities().available)
```

#### See also

[`sdk.history.list`](#sdk.history.list)

### `sdk.history.list` {#sdk.history.list}

#### Name

`sdk.history.list` - read one page of messages

#### Synopsis

```ts
sdk.history.list(options?: HistoryOptions): Promise<HistoryPage>
```

#### Description

Returns messages from the oldest to the newest.

#### Parameters

- `options` (`HistoryOptions`, optional): what to read.
  - `cursor`: `cursor` of the page before. Without it, the read begins with the first page.
  - `revision`: `revision` of the first page. A later page needs it, so that all pages belong to the same state.
  - `limit`: the number of messages in a page, from 1 to 200.
  - `content`: `true` to get the texts. Without it, `content`, `toolCall`, `reason` and `reasonCode` are missing.

#### Return value

a Promise of a page.

- `conversationKey`: a name for the conversation. It is not the `id` of `sdk.archive`.
- `revision`: the state of the conversation, as a text of digits.
- `items`: the messages.
- `items.id`: the name of the message in the history.
- `items.order`: the place in the conversation, as a text.
- `items.role`: `user` or `ai`.
- `items.kind`: `opening` for the opening, otherwise `message`.
- `items.state`: `complete`, `partial` for a reply that was cut off, `failed`, or `streaming`.
- `items.complete`: `true` when the text is whole.
- `items.contentVersion`: changes when the text changes.
- `items.replyTo`: see [which reply belongs to which message](#reply-to).
- `items.content`: the text as it was written, before the display rules.
- `items.toolCall`: the result of a [card tool](tools.md).
- `items.reason`: why a tool gave no result.
- `items.reasonCode`: `output_limit` when the reply was cut off at its greatest length.
- `complete`: `true` on the last page.
- `cursor`: the value for the next page, or `null` on the last page.

#### Errors

- `HISTORY_CURSOR_INVALID`: An option has a wrong form, or the cursor does not fit.
- `HISTORY_LIMIT`: `limit` is out of range, or too many reads run at the same time.
- `HISTORY_STALE`: The conversation changed since the first page. Begin again without `cursor` and `revision`.
- `HISTORY_UNAVAILABLE`: The history cannot be read, or the conversation changed to another one during the call.
- `HOST_DENIED`: This page does not offer the history.
- `NETWORK`: The request failed.

#### Limits

- A page has at most 200 messages. With `content: true` it has at most 512 KiB of text, so it can be shorter than `limit`.
- 2 reads at the same time.

#### Versions

- Available since 2026-10-25.

`sdk.history.capabilities().available` is `true`.

#### Examples

```js
if (sdk.history.capabilities().available) {
  sdk.history.list({ limit: 20, content: true })
    .then(({ items }) => { if (items[0]) sdk.debug.log(items[0].content) })
    .catch((error) => sdk.debug.log('Refused:', error.code))
}
```

#### See also

[Read everything](#read-all), [`sdk.history.onChange`](#sdk.history.onChange)

### `sdk.history.onChange` {#sdk.history.onChange}

#### Name

`sdk.history.onChange` - notice changes of the conversation

#### Synopsis

```ts
sdk.history.onChange(callback: (event: HistoryChange) => void): () => void
```

#### Description

Calls the function after each stored change, also for messages that are not on the page. Changes from other devices are noticed within 15 seconds while the page is visible, and when the player comes back to it.

#### Parameters

- `callback` (`(event: HistoryChange) => void`): the function. It gets one event.

#### Return value

a function that ends the calls.

#### Errors

- `HISTORY_CURSOR_INVALID`: `callback` is not a function.
- `HISTORY_LIMIT`: More than 64 functions are registered.

#### Limits

- 64 functions at the same time.

#### Versions

- Available since 2026-10-25.

`sdk.history.capabilities().available` is `true`. Where it is not, the function is called once with `kind: 'unavailable'`.

#### Notes

- `kind` is `append`, `update`, `remove`, `truncate`, `replace`, `reset` or `unavailable`. `reset` means that everything has to be read again. It also comes once at the beginning.
- One change can come in several parts. The last one has `final: true`.
- `changes` has at most 200 entries with `op` (`add`, `update`, `remove`), `id` and `replyTo`.

#### Examples

```js
const stop = sdk.history.onChange(({ kind, changes }) => sdk.debug.log(kind, changes.length))
sdk.on('dispose', stop)
```

#### See also

[Keep a result up to date](#follow), [`sdk.history.list`](#sdk.history.list)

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
interface HistoryCapabilities {
  version: 1
  available: boolean
  reason: string
}
```

```ts
interface HistoryChange {
  conversationKey: string | null
  previousRevision: string | null
  revision: string | null
  kind: 'append' | 'update' | 'remove' | 'truncate' | 'replace' | 'reset' | 'unavailable'
  changes: HistoryChangeItem[]
  part: number
  final: boolean
}
```

```ts
interface HistoryChangeItem {
  op: 'add' | 'update' | 'remove'
  id: string
  replyTo: string | null
  replacementId?: string
}
```

```ts
interface HistoryItem extends CardToolOutput {
  id: string
  order: string
  role: 'user' | 'ai'
  kind: 'opening' | 'message'
  state: 'streaming' | 'complete' | 'partial' | 'failed'
  complete: boolean
  contentVersion: string
  replyTo: string | null
  content?: string
  reasonCode?: 'output_limit'
}
```

```ts
interface HistoryOptions {
  cursor?: string
  revision?: string
  limit?: number
  content?: boolean
}
```

```ts
interface HistoryPage {
  conversationKey: string
  revision: string
  items: HistoryItem[]
  complete: boolean
  cursor: string | null
}
```
