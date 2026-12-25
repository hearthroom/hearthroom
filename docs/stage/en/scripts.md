# Scripts

Where the JavaScript of a card is written, when it runs, and what it can reach.

A script gives a card behaviour: buttons that act, values that are kept, a screen that is drawn. It uses the object [`sdk`](messages.md) to work with the chat page.

## Where a script is written {#where}

A script stands in `<script>` in the field `replace` of a [display rule](rules.md). A rule that holds only a script looks like this:

```json
{
  "rules": [
    {
      "name": "script",
      "find": "[card-script]",
      "replace": "<script>\nsdk.on('ready', () => sdk.debug.log('Card started'))\n</script>"
    }
  ]
}
```

The text `[card-script]` does not have to appear anywhere. The script runs when the page opens, whether the rule finds something or not.

## When it runs {#when}

1. The page draws the function bar.
2. The scripts run once, in the order of the rules.
3. The page draws the messages.
4. The `ready` event fires.

So a script does not find messages at its start. It uses events:

```js
sdk.on('ready', () => {
  sdk.input.set('Hello')
})
sdk.on('message:mount', ({ role }) => {
  const body = document.querySelector('[data-chat="message-body"]')
  if (body && role === 'ai') body.style.borderLeft = '3px solid var(--chat-accent)'
})
```

Inside a message event, `document.querySelector` searches the bubble of that message first. After an `await` or in a timer it searches the whole page. See [Add to a message bubble](messages.md#bubble).

- The same script in two rules runs once.
- Names declared at the top of a script are visible to all later scripts of the card.
- An error stops only the script it happens in.
- The preview in the editor runs the scripts again after each change. A script must not build its controls twice.

### Scripts that belong to a message {#message-scripts}

A script runs later, together with a message, when both are true:

- its rule also contains HTML elements;
- it does not use `sdk`, or only `sdk.input`.

It then runs in every message in which the rule applies, after the reply is complete, and finds the elements of that message:

```json
{
  "rules": [
    {
      "name": "dice",
      "find": "[dice]",
      "replace": "<button class=\"dice\">Roll</button><script>\ndocument.querySelector('.dice').onclick = (event) => {\n  event.target.textContent = 1 + Math.floor(Math.random() * 6)\n}\n</script>"
    }
  ]
}
```

A script that has to run only once belongs in a rule of its own.

## Files from other places {#external}

In a card folder, a long script can stay in a file of its own: write `<script src="assets/shop.js"></script>` in the rule. The command line tool uploads the file and puts in its address.

`<script src>` loads a file with an address that begins with `https://`. The files run in the order of the rules, but later scripts in the card do not wait for them.

```js
import('https://cdn.jsdelivr.net/npm/canvas-confetti@1.9.3/+esm')
  .then(({ default: confetti }) => {
    sdk.stage.el().innerHTML = '<button id="party">Celebrate</button>'
    sdk.stage.el().querySelector('#party').onclick = () => confetti()
    sdk.stage.open('content')
  })
  .catch(() => sdk.debug.log('The file did not load'))
```

A script with `type="module"` runs as a module, after the other scripts of the card.

Files in the media library of the card load more reliably than files of other sites. A file of another site can change or disappear.

## Sound, sharing and copying {#media}

These are functions of the browser, not of `sdk`. Call them directly in the click of the player, before any `await`. The browser can refuse, so handle the error.

```js
const song = new Audio('https://interactive-examples.mdn.mozilla.net/media/cc0-audio/t-rex-roar.mp3')
const play = document.createElement('button')
play.textContent = 'Music on or off'
play.onclick = () => {
  if (!song.paused) return song.pause()
  song.play().catch(() => sdk.debug.log('The browser did not play the sound'))
}
const copy = document.createElement('button')
copy.textContent = 'Copy the rules'
copy.onclick = () => navigator.clipboard.writeText('Two players, three rounds.')
  .catch(() => sdk.debug.log('The browser did not copy the text'))
sdk.stage.el().append(play, copy)
sdk.stage.open('content')
```

- The sound in the example is a public demonstration file. A published card must use an address in your media library.
- `navigator.share` opens the share menu of the device. Check `navigator.canShare({ files: [file] })` before you share a picture, and offer a download when it is missing.
- When the player closes the share menu, the Promise rejects with an error whose `name` is `AbortError`. The card must not open the menu again by itself.
- To copy a picture, use `navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])`.
- A card can write to the clipboard and cannot read it.

## What a script can reach {#limits}

| Task | Allowed |
|---|---|
| Change the whole chat page | Yes |
| Load scripts, styles, pictures and fonts from `https` addresses | Yes |
| `fetch` files of the media library | Yes |
| `fetch` and `WebSocket` to other sites | No |
| Play sound and video from `https` addresses | Yes, after a click of the player |
| Show another site in an `<iframe>` | No |
| Send a `<form>` to an address | No. A `submit` handler runs, and must call `event.preventDefault()`. |
| Read the account or the sign-in of the player | No |
| `localStorage`, `indexedDB` | Yes, for this card on this device. Use [`sdk.save`](saves.md) for what must not be lost. |
| Open a link | Yes. The page opens it in a new tab. |

Some calls need a click of the player. A click made by a script does not count. The entry of each call says so.

## Find a mistake {#debug}

Open the draft with Play draft and add `sdkDebug=1` to the address of the page. Only the author can do this. A panel shows the errors of the scripts, the rules that were skipped, and what `sdk.debug.log` writes.

## Common mistakes {#mistakes}

- **Looking for a message at the start of the script.** It is not drawn yet. Use `message:mount`.
- **Writing the script into the function bar or the opening.** Put it in a rule.
- **Asking another server for data.** The page refuses it. Put the data in the card or in its media library.
- **Writing `</script>` or `<style>` into a text in the script.** `</script>` ends the script there, and `<style>…</style>` is taken out. Write `<\/script>`, and put styles in the [card styles](styles.md#card-css).
- **Building the same button again.** Look for it by its `id` first, and only build it when it is missing.
