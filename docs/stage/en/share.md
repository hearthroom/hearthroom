# Share links

Make a link that tells the card what a friend has chosen, draw a QR code for it, and collect the friends' answers.

A share link opens the card with a short code in it. The card of the friend reads the code and can go on from there: "Your friend chose the wolf. And you?"

## Send a code {#context}

```js
const from = sdk.share.context
const line = document.createElement('p')
const names = { wolf: 'the wolf', fox: 'the fox' }
line.textContent = names[from] ? `Your friend chose ${names[from]}. And you?` : 'Which animal are you?'
sdk.stage.el().append(line)

for (const code of Object.keys(names)) {
  const button = document.createElement('button')
  button.textContent = `Share ${names[code]}`
  button.onclick = async () => {
    const url = sdk.share.link(code)
    try {
      if (navigator.share) await navigator.share({ url })
      else await navigator.clipboard.writeText(url)
    } catch (error) {
      line.textContent = url
    }
  }
  sdk.stage.el().append(button)
}
sdk.stage.open('content')
```

- A code has 1 to 64 letters, digits, `.`, `_` or `-`. The first is a letter or a digit.
- Anyone can write a code into the address. Accept only the codes your card knows, as `names[from]` does here.
- The AI does not see the code. Send a message when it has to know.
- The link contains the invitation of the player who shares it. The card has to do nothing for that.

To try it, open the draft with Play draft and add `share=wolf` to the address of the page.

## Collect answers {#answers}

A friend can also answer a question, and the player who shared sees how many chose what. The question is a poll in [`sharedState`](shared.md#declare) with `"share": true`.

```js
const stage = sdk.stage.el()
const poll = sdk.share.poll
if (poll) {
  for (const option of poll.options) {
    const button = document.createElement('button')
    button.textContent = option
    button.onclick = () => sdk.share.respond(option)
      .then(() => { stage.textContent = 'Thank you!' })
      .catch((error) => { stage.textContent = error.code === 'UNAUTHORIZED' ? 'Sign in to answer.' : 'That did not work.' })
    stage.append(button)
  }
} else {
  sdk.share.results().then((results) => {
    stage.textContent = results.map(({ context, total }) => `${context}: ${total} answers`).join(', ') || 'No link shared yet.'
  }).catch((error) => { stage.textContent = 'No results here.'; sdk.debug.log('Not read:', error.code) })
}
sdk.stage.open('content')
```

The card cannot find out who shared or who answered. `counts` appears when 3 friends have answered, and changes once a day.

## Common mistakes {#mistakes}

- **Making the link after the click and an `await`.** The browser then refuses to share. Make a link of `sdk.share.tallyLink` before the click.
- **Putting the code on the page with `innerHTML`, or trusting it.** Compare it with your own list.
- **Sharing a private card.** Friends cannot open it. Read `sdk.share.audience`.

## Reference {#reference}

### `sdk.share.enabled` {#sdk.share.enabled}

#### Name

`sdk.share.enabled` - tell whether codes work

#### Synopsis

```ts
sdk.share.enabled: boolean
```

#### Description

`true` when links can carry a code. When it is `false`, `sdk.share.link` still gives a link, without the code.

#### Errors

None.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Examples

```js
sdk.debug.log(sdk.share.enabled)
```

#### See also

[`sdk.share.link`](#sdk.share.link)

### `sdk.share.context` {#sdk.share.context}

#### Name

`sdk.share.context` - the code with which the card was opened

#### Synopsis

```ts
sdk.share.context: string | null
```

#### Description

A text, or `null` when the page was not opened by a link with a valid code. It is also `null` when the page was opened to read an old conversation.

#### Errors

None.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Notes

- The value stays while the page is open, also after a change of conversation.

#### Examples

```js
sdk.debug.log(sdk.share.context)
```

#### See also

[`sdk.share.link`](#sdk.share.link), [Send a code](#context)

### `sdk.share.audience` {#sdk.share.audience}

#### Name

`sdk.share.audience` - who can open a link to this card

#### Synopsis

```ts
sdk.share.audience: ShareAudience | null
```

#### Description

`author` when only the author can open the card, `link` when everyone with the link can, `public` when it is on the site. `null` when the page does not know.

#### Errors

None.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Examples

```js
if (sdk.share.audience === 'author') sdk.debug.log('Friends cannot open this card yet')
```

#### See also

[`sdk.share.link`](#sdk.share.link)

### `sdk.share.poll` {#sdk.share.poll}

#### Name

`sdk.share.poll` - the question a friend can answer

#### Synopsis

```ts
sdk.share.poll: SharePoll | null
```

#### Description

An object with `key` and `options` when the page was opened by a link of `sdk.share.tallyLink`, otherwise `null`. It is also `null` when the page was opened to read an old conversation. A question has at most 12 options.

#### Errors

None.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Examples

```js
sdk.debug.log(sdk.share.poll?.options)
```

#### See also

[`sdk.share.respond`](#sdk.share.respond), [Collect answers](#answers)

### `sdk.share.link` {#sdk.share.link}

#### Name

`sdk.share.link` - make a share link

#### Synopsis

```ts
sdk.share.link(context?: string): string
```

#### Description

The call is synchronous, so the link can go directly into `navigator.share` in a click.

#### Parameters

- `context` (`string`, optional): the code. Without it, the link opens the card in the ordinary way.

#### Return value

the address of the card, with the invitation of the player.

#### Errors

- `HOST_DENIED`: This page has no address for the card.
- `SHARE_CONTEXT_INVALID`: The code does not follow the rules.

#### Versions

- Available since 2026-10-25.

Every page that runs card scripts has it.

#### Notes

- The invitation can arrive a moment after the start of the page. `share:change` tells when a link has to be made again.

#### Examples

```js
try {
  sdk.debug.log(sdk.share.link('wolf'))
} catch (error) {
  sdk.debug.log('No link:', error.code)
}
```

#### See also

[`share:change`](#share:change), [`sdk.share.qr`](#sdk.share.qr), [`sdk.share.tallyLink`](#sdk.share.tallyLink)

### `sdk.share.qr` {#sdk.share.qr}

#### Name

`sdk.share.qr` - draw a QR code

#### Synopsis

```ts
sdk.share.qr(text: string): Promise<ShareQr>
```

#### Description

Gives the drawing as a path for SVG.

#### Parameters

- `text` (`string`): the text of the QR code, from 1 to 1024 characters.

#### Return value

a Promise of an object.

- `size`: the number of squares on each side.
- `path`: the path of the dark squares, for an SVG with the `viewBox` `0 0 size size`.

#### Errors

- `HOST_DENIED`: This page cannot draw one.
- `INVALID_ARGS`: `text` is not a text, empty or too long.
- `NETWORK`: The drawing failed.

#### Versions

- Available since 2026-10-25.

Every page that runs card scripts has it.

#### Notes

- The path has no margin. Leave four squares of white around it, so that phones can read it.

#### Examples

```js
async function draw() {
  const { size, path } = await sdk.share.qr(sdk.share.link('wolf'))
  sdk.stage.el().innerHTML = `<svg viewBox="-4 -4 ${size + 8} ${size + 8}" width="200"><rect x="-4" y="-4" width="100%" height="100%" fill="#fff"/><path d="${path}" fill="#000"/></svg>`
  sdk.stage.open('content')
}
draw().catch((error) => sdk.debug.log('No QR code:', error.code))
```

#### See also

[`sdk.share.link`](#sdk.share.link)

### `sdk.share.tallyLink` {#sdk.share.tallyLink}

#### Name

`sdk.share.tallyLink` - make a share link that collects answers

#### Synopsis

```ts
sdk.share.tallyLink(context: string, pollKey: string): Promise<string>
```

#### Description

The same code and question give the same link again. A link collects answers for 90 days.

#### Parameters

- `context` (`string`): the code the card of the friend reads in `sdk.share.context`.
- `pollKey` (`string`): the name of a poll in `sharedState` with `"share": true`.

#### Return value

a Promise of the address.

#### Errors

- `HOST_DENIED`: This page cannot make one: the card was never submitted, the player looks at an old conversation, or the page does not offer it.
- `LIMIT_REACHED`: The player has made 20 links for this card within 24 hours.
- `NETWORK`: The request failed.
- `NOT_DECLARED`: The card has no such poll, or the poll does not have `"share": true`.
- `NOT_ELIGIBLE`: The player has not played this card yet.
- `RATE_LIMITED`: Too many requests in a short time.
- `SHARED_DISABLED`: The author or the platform has paused shared data.
- `SHARE_CONTEXT_INVALID`: The code does not follow the rules.
- `UNAUTHORIZED`: The player is not signed in.

#### Limits

- 20 new links for each player and card in 24 hours.
- 30 writes a minute for each player. Votes, counters, new share links and answers of all cards count together.

#### Versions

- Available since 2026-10-25.

Every page that runs card scripts has it.

#### Examples

```js
let url = ''
sdk.share.tallyLink('chapter-1', 'p1-4')
  .then((made) => { url = made; sdk.debug.log(url) })
  .catch((error) => sdk.debug.log('No link:', error.code))
```

#### See also

[`sdk.share.results`](#sdk.share.results), [`sdk.share.poll`](#sdk.share.poll), [Collect answers](#answers)

### `sdk.share.respond` {#sdk.share.respond}

#### Name

`sdk.share.respond` - answer the question of the link

#### Synopsis

```ts
sdk.share.respond(option: string): Promise<{ ok: true }>
```

#### Description

Stores the answer of the friend. A later call changes it. The answers of a link are not counted in [`sdk.shared.vote`](shared.md#sdk.shared.vote).

#### Parameters

- `option` (`string`): one of `sdk.share.poll.options`.

#### Return value

a Promise of an object.

- `ok`: `true`.

#### Errors

- `HOST_DENIED`: The page was not opened by a link with a question, or the player looks at an old conversation.
- `INVALID_ARGS`: `option` is not a text.
- `LIMIT_REACHED`: The friend has changed the answer 10 times today.
- `NETWORK`: The request failed.
- `NOT_DECLARED`: The card no longer has this question.
- `NOT_ELIGIBLE`: The player answers their own link, or has not played this card yet.
- `OPTION_INVALID`: The question does not have this option.
- `RATE_LIMITED`: Too many requests in a short time.
- `SHARED_DISABLED`: The author or the platform has paused shared data.
- `UNAUTHORIZED`: The player is not signed in.

#### Limits

- 10 changes a day for each link.
- 30 writes a minute for each player. Votes, counters, new share links and answers of all cards count together.

#### Versions

- Available since 2026-10-25.

Every page that runs card scripts has it.

#### Examples

```js
if (sdk.share.poll) {
  sdk.share.respond(sdk.share.poll.options[0]).catch((error) => sdk.debug.log('Not stored:', error.code))
}
```

#### See also

[`sdk.share.poll`](#sdk.share.poll), [`sdk.share.results`](#sdk.share.results)

### `sdk.share.results` {#sdk.share.results}

#### Name

`sdk.share.results` - read the answers to the player's own links

#### Synopsis

```ts
sdk.share.results(): Promise<ShareResult[]>
```

#### Description

Gives the newest 50 links the player has made for this card, the newest first.

#### Return value

a Promise of a list.

- `context`: the code of the link.
- `pollKey`: the name of the question.
- `total`: the number of friends who answered. It is always up to date.
- `counts`: how many chose each option. `null` as long as fewer than 3 have answered.
- `updatedAt`: the day to which `counts` belongs, or `null`.

#### Errors

- `HOST_DENIED`: This page does not offer it.
- `NETWORK`: The request failed.
- `RATE_LIMITED`: Too many requests in a short time.
- `SHARED_DISABLED`: The author or the platform has paused shared data.
- `UNAUTHORIZED`: The player is not signed in.

#### Versions

- Available since 2026-10-25.

Every page that runs card scripts has it.

#### Examples

```js
sdk.share.results()
  .then((results) => sdk.debug.log(results.length, 'links'))
  .catch((error) => sdk.debug.log('Not read:', error.code))
```

#### See also

[`sdk.share.tallyLink`](#sdk.share.tallyLink)

### `share:change` {#share:change}

#### Name

`share:change` - the values of sdk.share changed

#### Synopsis

```ts
sdk.on('share:change', () => void)
```

#### Description

Fires when the invitation of the player arrives after the start of the page. Links made before do not contain it.

#### Versions

- Available since 2026-10-25.

Every page that runs card scripts has it.

#### Notes

- `sdk.share.context` does not change.

#### Examples

```js
let url = ''
const make = () => { try { url = sdk.share.link('wolf') } catch (error) { url = '' } }
make()
sdk.on('share:change', make)
```

#### See also

[`sdk.share.link`](#sdk.share.link)

## Types {#types}

```ts
type ShareAudience = 'author' | 'link' | 'public'
```

```ts
interface SharePoll {
  key: string
  options: string[]
}
```

```ts
interface ShareQr {
  size: number
  path: string
}
```

```ts
interface ShareResult {
  context: string
  pollKey: string
  total: number
  counts: Record<string, number> | null
  updatedAt: string | null
}
```
