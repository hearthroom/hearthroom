# Conversation saves

List, open, copy and start conversations with this card, for example from a load screen of its own.

A player can have several conversations with one card. The page calls them saves. `sdk.archive` lets a card show them on its own screen. The values a card keeps for itself are something else; they are in [`sdk.save`](saves.md).

## A load screen {#load-screen}

```js
const screen = sdk.stage.el()
const failed = (error) => {
  screen.textContent = error.code === 'LIMIT_REACHED' ? 'All places are used. Delete a story first.' : 'That did not work.'
}
const draw = async () => {
  const { items, count, limit } = await sdk.archive.list()
  screen.replaceChildren(`Stories: ${count} of ${limit}`)
  for (const item of items) {
    const button = document.createElement('button')
    button.textContent = (item.title || item.lastMessage || 'Untitled') + (item.isCurrent ? ' (now)' : '')
    button.disabled = item.isCurrent
    button.onclick = () => sdk.archive.open(item.id).catch(failed)
    screen.append(button)
  }
  const fresh = document.createElement('button')
  fresh.textContent = 'New story'
  fresh.onclick = () => sdk.archive.start(0).catch(failed)
  screen.append(fresh)
}
draw().catch(failed)
sdk.stage.open('content')
```

After a change of conversation the page does not load again. See [what happens then](lifecycle.md#order).

## Who confirms {#confirm}

A call made in a click of the player is carried out at once. The card asks the player with its own words where that is needed, above all before `sdk.archive.remove`. In every other call the page asks the player first.

## Common mistakes {#mistakes}

- **Calling after an `await`.** Read the list first, then call the changing method directly in the click.
- **Deleting without a question.** A deleted conversation cannot be brought back.
- **Taking `sdk.archive.save` for `sdk.save.set`.** The first copies the conversation. The second keeps a value.

## Reference {#reference}

### `sdk.archive.list` {#sdk.archive.list}

#### Name

`sdk.archive.list` - list the conversations with this card

#### Synopsis

```ts
sdk.archive.list(): Promise<{ items: ArchiveItem[]; count: number; limit: number }>
```

#### Description

The conversation that is open is included. No click is needed.

#### Return value

a Promise of an object.

- `items`: the conversations.
- `items.id`: the name of the conversation for the other calls.
- `items.title`: the title the player gave, or empty.
- `items.isCurrent`: `true` for the conversation that is open.
- `items.messageCount`: the number of messages.
- `items.lastMessage`: the beginning of the last message.
- `items.createTime`: the time when it was started, as a text.
- `items.lastUpdateTime`: the time of the last message, as a text.
- `count`: the number of conversations.
- `limit`: the greatest number: 20 for each card, with the present conversation.

#### Errors

- `BUSY`: The player changed the conversation during the call.
- `HOST_DENIED`: This page has no saves.
- `INVALID_ARGS`: The platform refused the request.
- `NETWORK`: The request failed.

#### Versions

- Available since 2026-10-08.

Every page that runs card scripts has it.

#### Examples

```js
sdk.archive.list()
  .then(({ count, limit }) => sdk.debug.log(count, 'of', limit))
  .catch((error) => sdk.debug.log('Refused:', error.code))
```

#### See also

[`sdk.archive.open`](#sdk.archive.open), [A load screen](#load-screen)

### `sdk.archive.open` {#sdk.archive.open}

#### Name

`sdk.archive.open` - open another conversation

#### Synopsis

```ts
sdk.archive.open(id: string): Promise<void>
```

#### Description

The present conversation stays in the list. When `id` is the present conversation, nothing changes.

#### Parameters

- `id` (`string`): the `id` from `sdk.archive.list()`.

#### Return value

a Promise. It is fulfilled when the page has changed to the conversation. The messages can still be loading.

#### Errors

- `BUSY`: A reply is on its way, or another change of the saves is not finished.
- `HOST_DENIED`: This page has no saves.
- `INVALID_ARGS`: `id` is empty or not a text, or this conversation does not exist.
- `NETWORK`: The request failed.
- `RATE_LIMITED`: Too many changes in a short time.
- `UNAUTHORIZED`: The call was not made in a click, and the player did not allow it.

#### Limits

- 10 changes in 60 seconds, for all changing methods of `sdk.archive` together. A change that the platform refuses counts too.

#### Versions

- Available since 2026-10-08.

Every page that runs card scripts has it.

#### Examples

```js
sdk.archive.list().then(({ items }) => {
  const other = items.find((item) => !item.isCurrent)
  if (!other) return
  const button = document.createElement('button')
  button.textContent = 'Go to the other story'
  button.onclick = () => sdk.archive.open(other.id).catch((error) => sdk.debug.log('Refused:', error.code))
  sdk.stage.el().append(button)
  sdk.stage.open('content')
}).catch((error) => sdk.debug.log('Refused:', error.code))
```

#### See also

[`conversation:switch`](lifecycle.md#conversation:switch), [`sdk.archive.list`](#sdk.archive.list)

### `sdk.archive.save` {#sdk.archive.save}

#### Name

`sdk.archive.save` - keep a copy of the conversation as it is now

#### Synopsis

```ts
sdk.archive.save(title?: string): Promise<{ id: string; current: string }>
```

#### Description

The conversation so far stays in the list with the title. The player goes on in a copy of it.

#### Parameters

- `title` (`string`, optional): the title of the conversation that is kept, at most 100 characters. Without it, the title does not change.

#### Return value

a Promise of an object.

- `id`: the conversation that is kept.
- `current`: the copy in which the player goes on.

#### Errors

- `BUSY`: A reply is on its way, or another change of the saves is not finished.
- `HOST_DENIED`: This page has no saves, or no conversation has begun.
- `INVALID_ARGS`: `title` is not a text or longer than 100 characters, or the platform refused the request.
- `LIMIT_REACHED`: The list is full. `error.data` has `count` and `limit`.
- `NETWORK`: The request failed.
- `RATE_LIMITED`: Too many changes in a short time.
- `UNAUTHORIZED`: The call was not made in a click, and the player did not allow it.

#### Limits

- 10 changes in 60 seconds, for all changing methods of `sdk.archive` together. A change that the platform refuses counts too.

#### Versions

- Available since 2026-10-08.

Every page that runs card scripts has it.

#### Notes

- `conversation:switch` fires, because the player is now in the copy.
- When only the title cannot be written, the call still succeeds.

#### Examples

```js
const button = document.createElement('button')
button.textContent = 'Save before the duel'
button.onclick = () => sdk.archive.save('Before the duel').catch((error) => sdk.debug.log('Refused:', error.code))
sdk.stage.el().append(button)
sdk.stage.open('content')
```

#### See also

[`sdk.archive.fork`](#sdk.archive.fork), [`sdk.archive.rename`](#sdk.archive.rename)

### `sdk.archive.fork` {#sdk.archive.fork}

#### Name

`sdk.archive.fork` - start a copy that ends at an earlier message

#### Synopsis

```ts
sdk.archive.fork(messageId: string): Promise<{ id: string }>
```

#### Description

The player goes on in the copy. The conversation so far stays as it is.

#### Parameters

- `messageId` (`string`): the `serverId` of the last message of the copy.

#### Return value

a Promise of an object.

- `id`: the copy.

#### Errors

- `BUSY`: A reply is on its way, or another change of the saves is not finished.
- `HOST_DENIED`: This page has no saves, or no conversation has begun.
- `INVALID_ARGS`: `messageId` is empty or not a text, or this message is not on the page or not stored.
- `LIMIT_REACHED`: The list is full. `error.data` has `count` and `limit`.
- `NETWORK`: The request failed.
- `RATE_LIMITED`: Too many changes in a short time.
- `UNAUTHORIZED`: The call was not made in a click, and the player did not allow it.

#### Limits

- 10 changes in 60 seconds, for all changing methods of `sdk.archive` together. A change that the platform refuses counts too.

#### Versions

- Available since 2026-10-08.

Every page that runs card scripts has it.

#### Examples

```js
sdk.on('message:mount', ({ role, serverId }) => {
  const body = document.querySelector('[data-chat="message-body"]')
  if (role !== 'ai' || !serverId || !body) return
  const button = document.createElement('button')
  button.textContent = 'Go on from here'
  button.onclick = () => sdk.archive.fork(serverId).catch((error) => sdk.debug.log('Refused:', error.code))
  body.append(button)
})
```

#### See also

[`sdk.archive.save`](#sdk.archive.save), [`message:mount`](messages.md#message:mount)

### `sdk.archive.start` {#sdk.archive.start}

#### Name

`sdk.archive.start` - begin a new conversation

#### Synopsis

```ts
sdk.archive.start(opening?: number): Promise<{ id: string }>
```

#### Description

The present conversation stays in the list. No message is sent, and the call costs no credits.

#### Parameters

- `opening` (`number`, optional): the number of the opening: `0` is the main one, `1` and higher are the others. Without it, the platform takes the main opening; before the first conversation it takes the opening the player has chosen.

#### Return value

a Promise of an object.

- `id`: the new conversation.

#### Errors

- `BUSY`: A reply is on its way, or another change of the saves is not finished.
- `HOST_DENIED`: This page has no saves.
- `INVALID_ARGS`: `opening` is not a whole number from 0, or the platform refused the request.
- `LIMIT_REACHED`: The list is full. `error.data` has `count` and `limit`.
- `NETWORK`: The request failed.
- `NOT_SUPPORTED`: The player looks at an old conversation in which nothing can be sent.
- `RATE_LIMITED`: Too many changes in a short time.
- `UNAUTHORIZED`: The call was not made in a click, and the player did not allow it.

#### Limits

- 10 changes in 60 seconds, for all changing methods of `sdk.archive` together. A change that the platform refuses counts too.

#### Versions

- Available since 2026-10-08.

Every page that runs card scripts has it.

#### Examples

```js
const button = document.createElement('button')
button.textContent = 'New story'
button.onclick = () => sdk.archive.start(0).catch((error) => sdk.debug.log('Refused:', error.code))
sdk.stage.el().append(button)
sdk.stage.open('content')
```

#### See also

[`conversation:switch`](lifecycle.md#conversation:switch), [Opening page and opening choices](opening.md)

### `sdk.archive.rename` {#sdk.archive.rename}

#### Name

`sdk.archive.rename` - change the title of a conversation

#### Synopsis

```ts
sdk.archive.rename(id: string, title: string): Promise<void>
```

#### Description

The conversation stays where it is, and the page does not change.

#### Parameters

- `id` (`string`): the `id` from `sdk.archive.list()`.
- `title` (`string`): the new title, at most 100 characters.

#### Return value

a Promise. It is fulfilled when the title is stored.

#### Errors

- `BUSY`: A reply is on its way.
- `HOST_DENIED`: This page has no saves.
- `INVALID_ARGS`: An argument is not a text, `id` is empty, `title` is longer than 100 characters, or this conversation does not exist.
- `NETWORK`: The request failed.
- `RATE_LIMITED`: Too many changes in a short time.
- `UNAUTHORIZED`: The call was not made in a click, and the player did not allow it.

#### Limits

- 10 changes in 60 seconds, for all changing methods of `sdk.archive` together. A change that the platform refuses counts too.

#### Versions

- Available since 2026-10-08.

Every page that runs card scripts has it.

#### Examples

```js
sdk.archive.list().then(({ items }) => {
  const button = document.createElement('button')
  button.textContent = 'Name this story'
  button.onclick = () => sdk.archive.rename(items[0].id, 'The long winter').catch((error) => sdk.debug.log('Refused:', error.code))
  sdk.stage.el().append(button)
  sdk.stage.open('content')
}).catch((error) => sdk.debug.log('Refused:', error.code))
```

#### See also

[`sdk.archive.list`](#sdk.archive.list)

### `sdk.archive.remove` {#sdk.archive.remove}

#### Name

`sdk.archive.remove` - delete a conversation

#### Synopsis

```ts
sdk.archive.remove(id: string): Promise<void>
```

#### Description

Deletes the conversation with all its messages. It cannot be brought back. When it is the present conversation, the page changes to another one.

#### Parameters

- `id` (`string`): the `id` from `sdk.archive.list()`.

#### Return value

a Promise. It is fulfilled when the conversation is deleted.

#### Errors

- `BUSY`: A reply is on its way, another change of the saves is not finished, or the platform still works on this conversation.
- `HOST_DENIED`: This page has no saves.
- `INVALID_ARGS`: `id` is empty or not a text, or this conversation does not exist.
- `NETWORK`: The request failed.
- `RATE_LIMITED`: Too many changes in a short time.
- `UNAUTHORIZED`: The call was not made in a click, and the player did not allow it.

#### Limits

- 10 changes in 60 seconds, for all changing methods of `sdk.archive` together. A change that the platform refuses counts too.

#### Versions

- Available since 2026-10-08.

Every page that runs card scripts has it.

#### Notes

- Values in `sdk.save` are not deleted.

#### Examples

```js
sdk.archive.list().then(({ items }) => {
  const old = items.find((item) => !item.isCurrent)
  if (!old) return
  const button = document.createElement('button')
  button.textContent = 'Delete the other story'
  button.onclick = () => {
    button.textContent = 'Really delete it?'
    button.onclick = () => sdk.archive.remove(old.id).catch((error) => sdk.debug.log('Refused:', error.code))
  }
  sdk.stage.el().append(button)
  sdk.stage.open('content')
}).catch((error) => sdk.debug.log('Refused:', error.code))
```

#### See also

[`sdk.archive.list`](#sdk.archive.list), [Who confirms](#confirm)

## Types {#types}

```ts
interface ArchiveItem {
  id: string
  title: string
  isCurrent: boolean
  messageCount: number
  lastMessage: string
  createTime: string
  lastUpdateTime: string
}
```
