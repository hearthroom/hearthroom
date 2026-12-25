# The input box

Read and fill the box the player types in, or hide it and use your own.

The input area is at the bottom of the page: the box the player types in, the send and stop buttons and the name of the model. A card can write into the box, follow what is typed, or hide the whole area.

## Fill the box for the player {#fill}

```js
const lines = ['I open the door.', 'I listen first.']

for (const line of lines) {
  const button = document.createElement('button')
  button.textContent = line
  button.onclick = () => {
    sdk.input.set(line)
    sdk.input.focus()
  }
  sdk.stage.el().append(button)
}
sdk.stage.open('content')
```

Nothing is sent. The player can change the text and sends it themselves. To send it at once, use [`sdk.message.send`](messages.md#send).

## Use your own box {#own}

```js
const box = document.createElement('input')
const go = document.createElement('button')
go.textContent = 'Say it'
sdk.stage.el().append(box, go)
sdk.stage.open('content')
sdk.composer.hide()

go.onclick = () => {
  const text = box.value.trim()
  if (!text) return
  sdk.message.send(text)
    .then(() => { box.value = '' })
    .catch((error) => sdk.debug.log('Refused:', error.code))
}
```

The text stays in the box when the message is refused. While the input area is hidden, the player has no stop button. `sdk` has no function that stops a reply. So the card must show the area again when its own screen closes.

The player cannot see the model either. A card can show its name with [`sdk.model.get`](generation.md#sdk.model.get), and open the model list with a click on the model button of the page, which also works while the area is hidden:

```js
const model = document.createElement('button')
model.textContent = sdk.model.get().name || 'Model'
model.onclick = () => document.querySelector('[data-chat="model-chip"]')?.click()
sdk.stage.el().append(model)
sdk.stage.open('content')
```

## Common mistakes {#mistakes}

- **Writing at the start of the script.** The box is not ready yet, and the call throws an error. Write in `ready` or after a click.
- **Filling the box every time the page opens.** `set` and `clear` remove the text the player left unsent last time. `add` adds the same text again at every visit, because the box keeps it. Write only after a click.
- **Writing while the player types.** It replaces their words, also in the middle of a word. Write only after a click.
- **Waiting for an event before a message is sent.** There is none. To change what the AI reads without changing the message, use [`sdk.main.onCompose`](contexts.md#main).
- **Hiding the input area for good.** The player can then neither type nor stop a reply. Call `sdk.composer.show()` when your screen closes.
- **Looking for the box in the page.** Its place in the page changes. Use `sdk.input`.

## Reference {#reference}

### `sdk.input.get` {#sdk.input.get}

#### Name

`sdk.input.get` - read the text in the input box

#### Synopsis

```ts
sdk.input.get(): string
```

#### Description

Returns what is in the input box at this moment. The call is synchronous.

#### Return value

A string, empty when the box is empty.

#### Errors

None.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Notes

- It also works while the input area is hidden.

#### Examples

```js
sdk.debug.log('Typed so far:', sdk.input.get())
```

#### See also

[`sdk.input.set`](#sdk.input.set), [`input:change`](#input:change)

### `sdk.input.set` {#sdk.input.set}

#### Name

`sdk.input.set` - replace the text in the input box

#### Synopsis

```ts
sdk.input.set(text: string): void
```

#### Description

Replaces the whole text. The call is synchronous. Nothing is sent. When the text is different from before, `input:change` follows.

#### Parameters

- `text` (`string`): The new text.

#### Errors

- `INVALID_ARGS`: `text` is not a string.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Notes

- The card must call it after `ready`, for example in the `ready` event or in a click. At the start of the script it throws an error without a `code`.
- The text the player left unsent last time can arrive after `ready`. It then replaces what the card wrote in `ready`. Whether it is already in the box at `ready` is not guaranteed.
- The call is not refused while the player types. The card must not change the box at that time.
- The place of the cursor afterwards is not guaranteed. Set it with `sdk.input.setCursor`.

#### Examples

```js
sdk.on('ready', () => {
  sdk.input.set('I open the door.')
})
```

#### See also

[`sdk.input.add`](#sdk.input.add), [`sdk.input.insert`](#sdk.input.insert), [`sdk.input.clear`](#sdk.input.clear), [Fill the box for the player](#fill)

### `sdk.input.add` {#sdk.input.add}

#### Name

`sdk.input.add` - add text at the end of the input box

#### Synopsis

```ts
sdk.input.add(text: string): void
```

#### Description

Adds `text` after what is already there, without a space in between. Otherwise it works like `sdk.input.set`.

#### Parameters

- `text` (`string`): The text to add.

#### Errors

- `INVALID_ARGS`: `text` is not a string.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Notes

- The notes of `sdk.input.set` apply.
- The box keeps the text as a draft of the player. A card that calls this every time the page opens adds the text again at every visit.

#### Examples

```js
sdk.on('ready', () => {
  if (sdk.input.get().includes('Then I wait.')) return
  sdk.input.add(' Then I wait.')
})
```

#### See also

[`sdk.input.set`](#sdk.input.set), [`sdk.input.insert`](#sdk.input.insert)

### `sdk.input.insert` {#sdk.input.insert}

#### Name

`sdk.input.insert` - add text at the cursor

#### Synopsis

```ts
sdk.input.insert(text: string): void
```

#### Description

Adds `text` at the position that `sdk.input.getCursor` returns. Selected text is kept and stands after the new text. Otherwise it works like `sdk.input.set`.

#### Parameters

- `text` (`string`): The text to insert.

#### Errors

- `INVALID_ARGS`: `text` is not a string.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Notes

- The notes of `sdk.input.set` apply.

#### Examples

```js
sdk.on('ready', () => {
  sdk.input.insert('[quietly] ')
})
```

#### See also

[`sdk.input.getCursor`](#sdk.input.getCursor), [`sdk.input.setCursor`](#sdk.input.setCursor), [`sdk.input.add`](#sdk.input.add)

### `sdk.input.clear` {#sdk.input.clear}

#### Name

`sdk.input.clear` - empty the input box

#### Synopsis

```ts
sdk.input.clear(): void
```

#### Description

Removes the whole text, like `sdk.input.set('')`.

#### Errors

None.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Notes

- What the player typed cannot be brought back.
- The notes of `sdk.input.set` apply.

#### Examples

```js
sdk.on('ready', () => {
  sdk.input.clear()
})
```

#### See also

[`sdk.input.set`](#sdk.input.set)

### `sdk.input.focus` {#sdk.input.focus}

#### Name

`sdk.input.focus` - put the cursor into the input box

#### Synopsis

```ts
sdk.input.focus(): void
```

#### Description

Gives the input box the focus, so that the player can type at once. The call is synchronous.

#### Errors

None.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Notes

- Whether a phone shows its keyboard is not guaranteed when the call does not come from a tap.
- Nothing happens while the input area is hidden.

#### Examples

```js
sdk.input.focus()
```

#### See also

[`sdk.input.blur`](#sdk.input.blur), [`sdk.input.setCursor`](#sdk.input.setCursor)

### `sdk.input.blur` {#sdk.input.blur}

#### Name

`sdk.input.blur` - take the cursor out of the input box

#### Synopsis

```ts
sdk.input.blur(): void
```

#### Description

Removes the focus from the input box. A phone closes its keyboard. The text stays. The call is synchronous.

#### Errors

None.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Examples

```js
sdk.input.blur()
```

#### See also

[`sdk.input.focus`](#sdk.input.focus)

### `sdk.input.getCursor` {#sdk.input.getCursor}

#### Name

`sdk.input.getCursor` - read the position of the cursor

#### Synopsis

```ts
sdk.input.getCursor(): number
```

#### Description

Returns where the cursor is, or where the selection starts. The call is synchronous.

#### Return value

A number from 0, which is the place before the first character, counted as `String.length` counts.

#### Errors

None.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Examples

```js
const before = sdk.input.get().slice(0, sdk.input.getCursor())
sdk.debug.log('Before the cursor:', before)
```

#### See also

[`sdk.input.setCursor`](#sdk.input.setCursor), [`sdk.input.insert`](#sdk.input.insert)

### `sdk.input.setCursor` {#sdk.input.setCursor}

#### Name

`sdk.input.setCursor` - move the cursor

#### Synopsis

```ts
sdk.input.setCursor(position: number): void
```

#### Description

Moves the cursor in the input box and removes the selection. The box does not get the focus. The call is synchronous.

#### Parameters

- `position` (`number`): The new position. It is rounded down; a number below 0 becomes 0, and one past the end becomes the end.

#### Errors

- `INVALID_ARGS`: `position` is not a finite number.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Examples

```js
sdk.input.setCursor(sdk.input.get().length)
```

#### See also

[`sdk.input.getCursor`](#sdk.input.getCursor), [`sdk.input.focus`](#sdk.input.focus)

### `sdk.composer.hide` {#sdk.composer.hide}

#### Name

`sdk.composer.hide` - hide the input area

#### Synopsis

```ts
sdk.composer.hide(): void
```

#### Description

Hides the box, the send and stop buttons and everything else in the input area, and takes the focus out of the box. The messages use the free space. The call is synchronous. The area stays hidden until `sdk.composer.show` or until the page is loaded again.

#### Errors

None.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Notes

- The text in the box is kept.
- `sdk.input` and `sdk.message.send` still work.

#### Examples

```js
sdk.composer.hide()
```

#### See also

[`sdk.composer.show`](#sdk.composer.show), [`sdk.composer.visible`](#sdk.composer.visible), [Use your own box](#own)

### `sdk.composer.show` {#sdk.composer.show}

#### Name

`sdk.composer.show` - show the input area again

#### Synopsis

```ts
sdk.composer.show(): void
```

#### Description

Shows the input area after `sdk.composer.hide`. The call is synchronous. It changes nothing when the area is already visible, and nothing while the player reads an old conversation.

#### Errors

None.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Examples

```js
sdk.composer.show()
```

#### See also

[`sdk.composer.hide`](#sdk.composer.hide), [`sdk.composer.visible`](#sdk.composer.visible)

### `sdk.composer.visible` {#sdk.composer.visible}

#### Name

`sdk.composer.visible` - ask whether the card shows the input area

#### Synopsis

```ts
sdk.composer.visible(): boolean
```

#### Description

Returns what the card chose last. The call is synchronous.

#### Return value

`true` at the start and after `sdk.composer.show`, `false` after `sdk.composer.hide`.

#### Errors

None.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Notes

- While the player reads an old conversation the area is hidden, and the value does not change.

#### Examples

```js
if (!sdk.composer.visible()) sdk.composer.show()
```

#### See also

[`sdk.composer.show`](#sdk.composer.show), [`sdk.composer.hide`](#sdk.composer.hide)

### `input:change` {#input:change}

#### Name

`input:change` - the text in the input box changed

#### Synopsis

```ts
sdk.on('input:change', (data: string) => void)
```

#### Description

Sent each time the text becomes different: when the player types, when the card writes into the box, and when the page changes it, for example after a message was sent. The event has the text itself, not an object.

#### Parameters

- `data` (`string`): The whole text after the change.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Notes

- Nothing is sent for the text that is there when the page opens. Read it with `sdk.input.get()`.
- Writing the same text again sends nothing.

#### Examples

```js
sdk.on('input:change', (text) => sdk.debug.log('Characters:', text.length))
```

#### See also

[`sdk.input.get`](#sdk.input.get), [`sdk.input.set`](#sdk.input.set)
