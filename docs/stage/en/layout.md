# Page layout and the author stage

The parts of the chat page a card can find, the places where it can put its own controls, and the stage for a screen of its own.

The chat page has fixed parts. A script or a style finds them by the attributes `data-chat` and `data-slot`. These names do not change.

```text
root
├─ header          character name and page buttons
│  └─ slot header-extra
├─ context-tabs    only while records of a context are shown
├─ slot statusbar  the function bar
├─ messages
│  └─ message
│     └─ message-body
├─ slot left, slot right
├─ author-stage    the screen of the card
└─ composer
   ├─ input
   └─ send
```

Other elements, class names and the levels between these parts are not guaranteed.

## Parts of the page {#nodes}

Find a part with `[data-chat="name"]`.

| Name | Meaning |
|---|---|
| `root` | The whole chat page. |
| `header` | The bar at the top. |
| `context-tabs` | The tabs that show records of a [context](contexts.md). The platform fills it. |
| `messages` | The area between the bar at the top and the input area. |
| `message` | One message. |
| `message-body` | The content of a message, after the display rules. |
| `message-avatar` | The avatar of a message. It is empty when the message shows none. |
| `author-stage` | The [author stage](#stage). |
| `composer` | The input area. |
| `input` | The input box. Use [`sdk.input`](input.md) to read and write it. |
| `send` | The send button. It exists twice, for the collapsed and expanded input box; one of them is hidden. |

The attributes tell the state of the page. A card reads them and must not change them.

| Part | Attribute | Values |
|---|---|---|
| `root` | `data-theme` | `dark`, `light` |
| `root` | `data-composer` | `visible`, `hidden` |
| `root` | `data-busy` | `1` while the AI answers |
| `root` | `data-context-view` | Present while a tab of a context covers the chat |
| `message` | `data-from` | `ai`, `user`, `system`. `system` is a notice of the platform. |
| `message` | `data-state` | `pending` before the first word, `streaming`, `done` |
| `message` | `data-msg-id` | The `serverId` of the message, when it has one |
| `message-body` | `data-generating` | `1` while the body shows a waiting animation instead of a reply |
| `author-stage` | `data-stage` | `closed`, `content`, `full` |

Four parts inside `header` also have names that do not change. A style can use them, and a script can read them.

| Part | Selector |
|---|---|
| Back button | `[data-lt="back"]` |
| Avatar | `[data-lt="avatar"]` |
| Character name | `[data-lt="title"]` |
| Page buttons | `[data-lt="header-actions"]` |

## Places for your own controls {#slots}

Find a place with `[data-slot="name"]`.

| Name | Meaning |
|---|---|
| `header-extra` | In the bar at the top, between the character name and the page buttons. It takes no room while it is empty. On a narrow page, content that does not fit can be scrolled sideways. |
| `statusbar` | The [function bar](rules.md#function-bar), below the bar at the top. It exists only when the function bar has content. |
| `left` | At the left edge of the messages. |
| `right` | At the right edge of the messages. |

```js
const right = document.querySelector('[data-slot="right"]')
const map = document.createElement('button')
map.textContent = 'Map'
map.style.cssText = 'position: absolute; right: 0; top: 30%; width: 44px; height: 44px'
map.onclick = () => {
  sdk.stage.el().textContent = 'You are at the harbour.'
  sdk.stage.open('content')
}
right.append(map)
```

- A control in `header-extra` has a height of up to 52 pixels. A menu that opens from it needs `position: fixed`, because the slot clips overflow.
- The function bar takes at most 30% of the height of the page. Longer content scrolls inside it.
- The places `left` and `right` have no width of their own, so their content needs `position: absolute`.

## Keep the messages free {#dock}

When a control at the left or right edge covers messages, the page makes the messages narrower. It does this for content of `left` and `right`, and for elements with `position: fixed`.

An element counts when it touches the edge and is at most 48 pixels wide. When the outer element has the CSS variable `--lt-dock`, only that variable decides:

| `--lt-dock` | Effect |
|---|---|
| `left`, `right` | The page makes room on that side, for up to 30% of the width of the messages. |
| `none` | The page makes no room for this element. |

No room is made when the messages would keep less than 75% of their width or less than 240 pixels. The room is written to `--lt-canvas-dock-left` and `--lt-canvas-dock-right` on the `html` element.

## A screen of your own {#stage}

The author stage is an empty element for a screen of the card: a map, a shop, a game. It is closed when the page opens.

```js
const stage = sdk.stage.el()
stage.innerHTML = `
  <h2>Shop</h2>
  <button id="buy">Buy a lantern</button>
  <button id="leave">Leave</button>
`
stage.querySelector('#buy').onclick = () => {
  sdk.message.send('I buy a lantern.').catch((error) => sdk.debug.log('Refused:', error.code))
  sdk.stage.close()
}
stage.querySelector('#leave').onclick = () => sdk.stage.close()
sdk.stage.open('full')
```

| Mode | Covers |
|---|---|
| `content` | The messages. The bar at the top, the function bar and the input area stay usable. |
| `full` | The whole page. The screen needs a way out of its own. |

The stage has no padding, and an element in it with `height: 100%` fills it. Buttons and fields look the way the browser draws them until the card gives them [styles](styles.md#chat-vars).

The content of the stage stays when it is closed. The Back arrow at the top of the page closes the stage in the mode `content`. In the mode `full`, Back of the browser or the phone closes it. In the mode `content`, Back of the browser or the phone leaves the page.

## Layers {#layers}

| `z-index` | Used by |
|---|---|
| no value | Parts of the page |
| 2000 | Stage in the mode `content` |
| 3000 | Stage in the mode `full` |
| 3500 to 7999 | Free for dialogs and menus of the card |
| 9000 | Dialogs of the platform |

## Common mistakes {#mistakes}

- **Finding elements by class name or position.** They change. Use the names on this page.
- **Drawing into the stage without opening it.** Nothing is visible until `sdk.stage.open`.
- **Opening the mode `full` without a button that closes it.** Phones without a Back button leave the player stuck.
- **Changing a message through a stored element.** The bubble is drawn again. Look for it in `message:mount`.

## Reference {#reference}

### `sdk.stage.open` {#sdk.stage.open}

#### Name

`sdk.stage.open` - show the author stage

#### Synopsis

```ts
sdk.stage.open(mode?: 'content' | 'full'): void
```

#### Description

Shows the stage in the given mode. When it is open in the other mode, the mode changes. The call is synchronous. The content of the stage does not change.

#### Parameters

- `mode` (`'content' | 'full'`, optional): `content` covers the messages, `full` covers the whole page. Any other value counts as `content`. Without it, the mode is `content`.

#### Errors

None.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Notes

- The stage scrolls when its content is taller than the stage.

#### Examples

```js
sdk.stage.el().textContent = 'Chapter two'
sdk.stage.open('full')
setTimeout(() => sdk.stage.close(), 2000)
```

#### See also

[`sdk.stage.close`](#sdk.stage.close), [`sdk.stage.el`](#sdk.stage.el), [`stage:close`](#stage:close), [A screen of your own](#stage)

### `sdk.stage.close` {#sdk.stage.close}

#### Name

`sdk.stage.close` - hide the author stage

#### Synopsis

```ts
sdk.stage.close(): void
```

#### Description

Hides the stage. Its content and the running timers of the card stay. The call is synchronous. Nothing happens when the stage is already closed.

#### Errors

None.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Notes

- This call does not fire `stage:close`.

#### Examples

```js
sdk.stage.close()
```

#### See also

[`sdk.stage.open`](#sdk.stage.open), [`sdk.stage.visible`](#sdk.stage.visible), [`stage:close`](#stage:close)

### `sdk.stage.el` {#sdk.stage.el}

#### Name

`sdk.stage.el` - get the element of the author stage

#### Synopsis

```ts
sdk.stage.el(): HTMLElement
```

#### Description

Returns the element that holds the screen of the card. It is the same element for as long as the page is open. The call is synchronous.

#### Return value

the element.

#### Errors

None.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Notes

- The background of the element is the variable `--chat-bg`. The card can give it its own styles.

#### Examples

```js
const stage = sdk.stage.el()
stage.style.padding = '16px'
stage.textContent = 'The map is empty.'
sdk.stage.open('content')
```

#### See also

[`sdk.stage.open`](#sdk.stage.open), [A screen of your own](#stage)

### `sdk.stage.visible` {#sdk.stage.visible}

#### Name

`sdk.stage.visible` - tell whether the author stage is shown

#### Synopsis

```ts
sdk.stage.visible(): boolean
```

#### Description

The call is synchronous.

#### Return value

`true` when the stage is open in one of the two modes.

#### Errors

None.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Examples

```js
if (!sdk.stage.visible()) sdk.debug.log('The stage is closed')
```

#### See also

[`sdk.stage.open`](#sdk.stage.open), [`sdk.stage.close`](#sdk.stage.close)

### `stage:close` {#stage:close}

#### Name

`stage:close` - the platform closed the author stage

#### Synopsis

```ts
sdk.on('stage:close', () => void)
```

#### Description

Fires when the player closes the stage with a Back button, and when the player changes to another conversation while the stage is open. The stage is already closed when the handler runs.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Notes

- `sdk.stage.close()` does not fire it.
- When a card without a handler for this event is closed from the mode `full`, the page can show a button that opens the stage again. A card with a handler has to give its own way back.
- When the card has added its own step with `history.pushState` before it opens the stage as `full`, Back fires `popstate` for that step and does not close the stage. The card must close it itself.

#### Examples

```js
sdk.on('stage:close', () => sdk.debug.log('Pause the game'))
```

#### See also

[`sdk.stage.open`](#sdk.stage.open), [`back`](#back)

### `back` {#back}

#### Name

`back` - the player pressed the Back arrow of the page

#### Synopsis

```ts
sdk.on('back', () => void)
```

#### Description

Fires when the player presses the Back arrow at the top of the page while the stage is closed. After it, the player leaves the page.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Notes

- The card cannot keep the player on the page. Progress has to be saved before, not in this handler.
- Back of the browser or the phone leaves the page without this event.

#### Examples

```js
sdk.on('back', () => sdk.debug.log('The player leaves'))
```

#### See also

[`stage:close`](#stage:close), [Saves and cache](saves.md)
