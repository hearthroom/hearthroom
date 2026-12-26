# Styles and colours

Where the styles of a card are written, which one wins, and the variables that change bubbles, input box and background.

A card changes the look of the chat page with CSS. Most cards only need the eight variables below.

## Card styles {#card-css}

Card styles are written in `card.css`, or under "Card styles" in the editor. The file contains CSS only, without a `<style>` tag, and at most 512 KiB.

```css
.canvas-root {
  --lt-canvas-bg: #121b28;
  --lt-canvas-bubble-ai-bg: #243447;
  --lt-canvas-bubble-user-bg: #37465b;
  --lt-canvas-bubble-fg: #f2f2f5;
  --lt-canvas-composer-field-bg: #1e2938;
  --lt-canvas-send-bg: #355a7c;
  --lt-canvas-accent: #8fc9ff;
  --lt-canvas-font: system-ui, sans-serif;
}
```

| Variable | Changes |
|---|---|
| `--lt-canvas-bg` | Background of the chat, when no picture is shown |
| `--lt-canvas-bubble-ai-bg` | Bubble of an AI message |
| `--lt-canvas-bubble-user-bg` | Bubble of a player message |
| `--lt-canvas-bubble-fg` | Text in both bubbles |
| `--lt-canvas-composer-field-bg` | Input box |
| `--lt-canvas-send-bg` | Send button, when a message can be sent |
| `--lt-canvas-accent` | Marks and selected items |
| `--lt-canvas-font` | Font of the page |

The variables also work on the classic page. They must be written on `.canvas-root`.

## Which style wins {#order}

From weak to strong:

1. The styles of the platform
2. The card styles
3. The styles in [display rules](rules.md)

A later group wins whatever its selectors are. So a card does not need `!important`; in the card styles it is removed.

Within a group the usual rules of CSS apply.

## Change one part {#parts}

A part that has no variable is found by its [`data-chat` name](layout.md#nodes):

```css
[data-chat="message"][data-from="ai"] [data-chat="message-body"] {
  border-left: 3px solid #8fc9ff;
}
[data-chat="header"] {
  letter-spacing: 1px;
}
```

## Light and dark {#theme}

A card of the format [`tavern` or `fengyue`](card-formats.md#formats) follows the setting of the player. All others are always dark. The attribute `data-theme` of the page tells which one is shown:

```css
[data-chat="root"][data-theme="dark"] { --my-paper: #121b28; --my-ink: #f2f2f5; }
[data-chat="root"][data-theme="light"] { --my-paper: #f4efe6; --my-ink: #2b2118; }
.canvas-root {
  --lt-canvas-bg: var(--my-paper);
  --lt-canvas-bubble-ai-bg: var(--my-paper);
  --lt-canvas-bubble-user-bg: var(--my-paper);
  --lt-canvas-bubble-fg: var(--my-ink);
}
```

The variables that begin with `--my-` are names of the card. The `--lt-canvas-` variables must be written on `.canvas-root` alone: with a condition such as `[data-theme="light"]` the page keeps its own value.

A script that draws with colours of its own draws again at `theme:change`.

## Phone and desktop {#size}

`--rpx` is a length that grows with the width of the page. It is 1/750 of the width of the page, and half a pixel from 961 pixels on. `calc(750 * var(--rpx))` is the full width of a phone.

```css
.card-panel {
  width: calc(690 * var(--rpx));
  font-size: 15px;
}
@media (min-width: 961px) {
  .card-panel { width: 420px; }
}
```

The class `card-panel` stands for an element of your own. Font sizes belong in `px`, so that text stays readable on small phones.

## Colours for your own elements {#chat-vars}

These variables have a value for the dark and for the light page. An element of the card that uses them fits both:

```js
const note = document.createElement('p')
note.textContent = 'The tide is rising.'
note.style.cssText = 'padding: 12px; border-radius: 8px; background: var(--chat-surface); color: var(--chat-text); border: 1px solid var(--chat-border)'
sdk.stage.el().append(note)
sdk.stage.open('content')
```

Some of them also colour parts of the platform. Those are named in the table. The bubbles and the input area use only the `--lt-canvas-` variables above. A card changes a value on `[data-chat="root"]`.

| Name | Meaning |
|---|---|
| `--chat-bg` | Background. Also the author stage. |
| `--chat-surface` | Panels. Also the [status panel and choice buttons](rules.md#blocks). |
| `--chat-text` | Text. Also the status panel and choice buttons. |
| `--chat-text-muted` | Less important text. Also the names in the status panel. |
| `--chat-border` | Lines. Also the status panel and choice buttons. |
| `--chat-accent` | Highlights. Also the bars in the status panel and the confirm button of dialogs. |
| `--chat-bubble-user-bg` | The default is the value of `--chat-bg`. The bubbles of the platform do not use it. |
| `--chat-bubble-ai-bg` | The default is the value of `--chat-bg`. The bubbles of the platform do not use it. |
| `--chat-bubble-text` | The default is the value of `--chat-text`. The bubbles of the platform do not use it. |
| `--chat-share-pick-bg` | Selected items. |
| `--chat-composer-bg` | Background of an input area. |
| `--chat-composer-text` | Text in an input area. |
| `--chat-shortcut-bg` | Shortcut buttons. |
| `--chat-shortcut-text` | Text of shortcut buttons. |
| `--chat-input-bg` | Input boxes. |
| `--chat-input-text` | Text in input boxes. |
| `--chat-input-placeholder` | Hints in empty input boxes. |
| `--chat-input-border` | Lines around input boxes. |
| `--chat-modal-bg` | Dialogs. Also the dialogs of the platform that ask before a message is sent. |
| `--chat-modal-surface` | Panels in dialogs. Also the labels in the status panel. |
| `--chat-modal-text` | Text in dialogs, also in those of the platform. |
| `--chat-modal-muted` | Less important text in dialogs, also in those of the platform. |
| `--chat-modal-accent` | Highlights in dialogs. |
| `--chat-modal-input-bg` | Input boxes in dialogs. |
| `--chat-modal-input-text` | Text of input boxes in dialogs. |
| `--chat-modal-cancel-bg` | Cancel buttons. |
| `--chat-modal-btn-bg` | Buttons in dialogs, also in those of the platform. |
| `--chat-modal-btn-border` | Lines around buttons in dialogs, also in those of the platform. |
| `--chat-more-item-bg` | Items of a menu. The same as `--chat-modal-surface`. |
| `--chat-viewport-height` | Height of the page in `px`. The platform sets it; a card must not change it. |

## Common mistakes {#mistakes}

- **Changing `--chat-bubble-ai-bg` to colour the bubbles.** The bubbles do not use it. Change `--lt-canvas-bubble-ai-bg`.
- **Writing variables on `:root`.** The page sets its own values further inside. Use `.canvas-root` or `[data-chat="root"]`.
- **Changing only the background.** Text can become unreadable. Set the text colour together with it, and look at the light page too.
- **Styling every element with `*`.** This also changes the buttons of the platform. Name the element.

## Reference {#reference}

### `theme:change` {#theme:change}

#### Name

`theme:change` - the page changed between light and dark

#### Synopsis

```ts
sdk.on('theme:change', () => void)
```

#### Description

Fires after the player changed the setting. `data-theme` of the page already has the new value.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Notes

- Cards that are always dark never receive it.
- It does not fire when the page opens. Read `data-theme` for the first time in the script.

#### Examples

```js
const page = document.querySelector('[data-chat="root"]')
const draw = () => {
  sdk.stage.el().textContent = page.dataset.theme === 'light' ? 'Day' : 'Night'
}
draw()
sdk.stage.open('content')
sdk.on('theme:change', draw)
```

#### See also

[Light and dark](#theme), [The formats](card-formats.md#formats)
