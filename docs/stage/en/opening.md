# Opening page and opening choices

What the player sees before the first message, and how a page of your own can start the chat.

A new chat can show three things before the player has said anything:

| Part | Where it is written | Read by the AI |
|---|---|---|
| Opening message | `welcome.md`, or the opening message in the editor | Yes, as its first message |
| Opening page | `opening.html`, or the page content in the editor | No |
| Opening choices | `prologue` in `card.json`, or the opening choices in the editor | Only the one that is sent |

The opening page stands above the messages. It disappears when the first message of the player is sent, and it returns in every new conversation.

## Write an opening page {#page}

```html
<style>
  body { font-family: system-ui, sans-serif; text-align: center; }
  button { min-height: 44px; padding: 0 20px; }
</style>
<h1>The lighthouse</h1>
<p>{{char}} is waiting for {{user}}.</p>
<button onclick="hearthroom.send('I climb the stairs.')">Climb the stairs</button>
<button onclick="hearthroom.fill('I call out: ')">Call out</button>
```

The file is a page of its own, with its own `body`, styles and scripts. The platform adds the document type, the character set and the viewport settings.

| Property | Behaviour |
|---|---|
| Colours | The page starts with a white background and dark text, also when the site is dark. The page can set its own. |
| Width | The full width of the chat. |
| Height | The height of the content, up to the height of the chat. Longer content scrolls inside the page. `100vh` is the height of the page's frame. |
| `{{user}}`, `{{char}}` | Replaced in text and in the attributes `title`, `alt`, `placeholder`, `aria-label` and the `value` of an `input`. They stay as written in scripts and styles. |
| `<a href="#part">` | Scrolls to the element with that `id`. |
| Size | At most 100 MB. An opening page in an extension: at most 512 KiB. |

## Start the chat from the page {#start}

The page has an object `hearthroom` with two functions. Both return nothing and cut the text after 8000 characters. An empty text is ignored.

| Function | Effect |
|---|---|
| `hearthroom.fill(text)` | Replaces the text in the input box. Nothing is sent. |
| `hearthroom.send(text)` | Sends the text as the message of the player. |

`send` needs a click in the page just before the call. Without one it does the same as `fill`. It also only fills the box while a message cannot be sent. When the box already has other text of the player, `send` changes nothing.

Text that the page copies to the clipboard is put into the input box as well.

```html
<label>Your name <input id="name" value="Theo"></label>
<label>Your trade
  <select id="trade"><option>Sailor</option><option>Doctor</option></select>
</label>
<button id="start">Begin</button>
<script>
  document.getElementById('start').onclick = () => {
    const name = document.getElementById('name').value
    const trade = document.getElementById('trade').value
    hearthroom.send(`My name is ${name}. I am a ${trade.toLowerCase()}.`)
  }
</script>
```

## What the page cannot do {#limits}

The opening page is separate from the chat and from the scripts of the card.

- `sdk` does not exist in it. It cannot read or write saves, card values or messages.
- `localStorage`, `sessionStorage`, cookies and `indexedDB` throw an error.
- `alert`, `confirm`, `prompt` and new windows do not open. A link with `target="_blank"` does nothing.
- A link to another site replaces the page with an error page. The page must not have such links.
- `fetch` to other sites is refused. Whether it can read the media library is not guaranteed, so data belongs in the page itself.
- In a page that is too large to be stored inside the card, relative addresses and `location.reload()` do not work. Images, fonts and scripts need a full `https://` address.

A screen that needs `sdk` belongs in the [author stage](layout.md#stage).

## Opening choices {#choices}

Opening choices are first lines for the player. Up to 20 are shown, until the first message of the player is sent.

`openingMode` in `rules.json`, or the opening style in the editor, says what a tap does:

| `openingMode` | Card without an opening page | Card with an opening page |
|---|---|---|
| `greeting` | The choice is put into the input box. | The choice is put into the input box. |
| `page` | The choice is sent. | The choice is put into the input box. |

Without `openingMode`, a card of the format `fengyue` behaves like `page`, all others like `greeting`. With an opening page, the choices are behind a button to the left of the shortcuts instead of below the messages.

With `page` the opening message can be empty: the player speaks first.

The list below the messages can be styled with `.prologue-scope[data-lt="prologue"]` for the whole list and `.prologue-content` for one choice.

## Common mistakes {#mistakes}

- **Calling `hearthroom.send` when the page loads.** There was no click, so the text only goes into the input box.
- **Calling it after an `await` or a timer.** The click no longer counts once a few seconds have passed. Prepare the text first.
- **Using `sdk` in the opening page.** It is not there. Use the author stage.
- **Embedding pictures as `data:` addresses.** They make the page large and slow to open. Upload them and use their address.
