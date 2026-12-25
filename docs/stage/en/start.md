# First steps

What a card can add to the chat page, a first card with a screen and a saved value, and where to read on.

The stage is the page on which a player talks with a card. A card can change it: its colours, how a reply looks, its buttons, and whole screens of its own. The card does this with HTML, CSS and JavaScript.

## What belongs where {#parts}

| Part | File | In the editor | Read |
|---|---|---|---|
| Colours and shapes | `card.css` | Card styles | [Styles and colours](styles.md) |
| Text of the AI turned into panels and buttons | `rules.json` | Display rules | [Display rules](rules.md) |
| Behaviour | `<script>` in a display rule | Display rules | [Scripts](scripts.md) |
| Buttons that are always visible | `mountTrigger` in `rules.json` | Function bar | [Function bar](rules.md#function-bar) |
| Page before the first message | `opening.html` | Opening page | [Opening page](opening.md) |

The files are those of a card folder, which the [command line tool](https://cli.hearthroom.club) reads and writes. The editor on the web changes the same content.

## A first card {#first-card}

This card has a button in the bar at the top. It opens a screen where the player collects coins. The coins are still there after a reload and on another device.

1. Create a card and write its persona and opening.
2. Add a display rule with `[coins-script]` to look for, and this content:

```html
<script>
sdk.on('ready', () => {
  let coins
  try {
    coins = sdk.save.get('coins') ?? 0
  } catch (error) {
    return sdk.debug.log('No saves on this page:', error.code)
  }

  document.getElementById('open-coins')?.remove()
  const open = document.createElement('button')
  open.id = 'open-coins'
  open.textContent = 'Coins'
  open.onclick = () => { draw(); sdk.stage.open('content') }
  document.querySelector('[data-slot="header-extra"]').append(open)

  const draw = () => {
    sdk.stage.el().innerHTML = `
      <h2>${coins} coins</h2>
      <button id="collect">Collect one</button>
      <button id="tell">Tell the character</button>
      <button id="close">Close</button>
    `
    document.getElementById('collect').onclick = async () => {
      coins += 1
      draw()
      try {
        await sdk.save.set('coins', coins)
      } catch (error) {
        coins -= 1
        draw()
        sdk.debug.log('Not saved:', error.code)
      }
    }
    document.getElementById('tell').onclick = () => {
      sdk.stage.close()
      sdk.message.send(`I show my ${coins} coins.`).catch((error) => sdk.debug.log('Not sent:', error.code))
    }
    document.getElementById('close').onclick = () => sdk.stage.close()
  }
})
</script>
```

3. Save the card and open it with Play draft.

In a card folder, the same rule stands in `rules.json`. `replace` holds the content as one JSON text, with `\n` for each new line:

```json
{
  "pageMode": "sandbox",
  "rules": [
    {
      "name": "coins",
      "find": "[coins-script]",
      "replace": "<script>\nsdk.on('ready', () => sdk.debug.log('Card started'))\n</script>"
    }
  ]
}
```

Styles go into `card.css`, next to `rules.json`. The [guide to the card folder](https://cli.hearthroom.club/guides/card-folder/) describes the persona and the other files.

The script finds the page by [fixed names](layout.md#nodes), draws on the [author stage](layout.md#stage), keeps a value with [`sdk.save`](saves.md) and speaks for the player with [`sdk.message.send`](messages.md).

## Find the right page {#tasks}

| Task | Page |
|---|---|
| Keep progress | [Saves and cache](saves.md) |
| Let the AI change money, places or feelings | [Card values](state.md) |
| Get an answer from the AI in fixed fields | [Card tools](tools.md) |
| Let several characters think for themselves | [Several AIs in one card](contexts.md) |
| Show a screen of your own | [Author stage](layout.md#stage) |
| Read what was said before | [Conversation history](history.md) |
| Show what the AI is doing, or why a reply failed | [Model and reply state](generation.md) |
| Let the player keep several stories | [Conversation saves](archives.md) |
| Let friends answer, vote or compete | [Share links](share.md), [Votes, counters and rankings](shared.md) |

## Two kinds of chat page {#page-kinds}

A card made in the editor uses the sandbox page. In a `rules.json` you write yourself, set `"pageMode": "sandbox"`. This field, "Chat page" in the editor, says which page a card uses:

| `pageMode` | Page |
|---|---|
| `sandbox` | The page this documentation describes. |
| `classic`, or no value | The older page. `sdk` and the `data-chat` names of this documentation do not exist there. |
| `immersive` | An older value. New cards do not use it. |

Scripts on the classic page can use these functions, which are the same as those of `sdk`:

| Classic page | Described in |
|---|---|
| `window.stage.share`, `window.stage.shared` | [Share links](share.md), [Votes, counters and rankings](shared.md) |
| `window.stage.history` | [Conversation history](history.md) |
| `window.stage.workshop` | [Extensions](workshop.md) |
| `window.stage.state.get`, `window.stage.state.of` | [Card values](state.md) |
| `window.stage.archive.start` | [Conversation saves](archives.md) |

`window.stage.share.link` returns `null` where `sdk.share.link` throws an error.

## Common mistakes {#mistakes}

- **`sdk is not defined`.** The card uses the classic page, or the script stands in the [opening page](opening.md).
- **Trusting the preview for saves and AI calls.** The preview in the editor does not offer every function. Test with Play draft.
- **Building everything at once.** Start with the example above, change one thing, and look at the [debug panel](scripts.md#debug).
