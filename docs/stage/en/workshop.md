# Extensions

Read which extensions are active in the conversation, switch the author's own DLC, and switch groups of its Lorebook.

An extension adds a Lorebook, display rules or openings to a card. The author of the card can publish some as DLC, and players can add others from the workshop. With `sdk.workshop` a card can take them into account.

## Turn chapters of a DLC on {#packs}

The Lorebook of an author's DLC can be divided into packs, for example one for each chapter. When the DLC allows it, the card switches them as the story goes on, so the AI does not know the end at the beginning.

```js
async function openChapter(name) {
  const { version, items } = await sdk.workshop.packs.get()
  const changes = []
  for (const { workshopId, canSwitch, packs } of items) {
    if (!canSwitch) continue
    for (const pack of packs) {
      if (pack.name === name && !pack.enabled) changes.push({ workshopId, packId: pack.id, enabled: true })
    }
  }
  if (changes.length) await sdk.workshop.packs.apply(version, changes)
}

sdk.on('message:done', ({ role, content }) => {
  if (role !== 'ai' || !content.includes('[chapter 2]')) return
  openChapter('Chapter 2').catch((error) => sdk.debug.log('Refused:', error.code))
})
```

A change takes effect with the next message and only in this conversation. A card has to stay playable when the call is refused.

## A list of the DLC {#dlc-list}

The page shows nothing about these switches, so the card tells the player what changes.

```js
const screen = sdk.stage.el()
const words = { gesture: 'Tap the button again.', login: 'Sign in first.', adult: 'This needs a confirmation of your age.', reply: 'Wait for the reply.' }
const failed = (error) => { screen.textContent = words[error.data?.reason] ?? 'That did not work.' }

const draw = async () => {
  const { items, canChange } = await sdk.workshop.dlc.list()
  screen.replaceChildren()
  for (const item of items) {
    const on = item.enabled ?? item.enabledForNew
    const button = document.createElement('button')
    button.textContent = `${item.name || 'Extension'}: ${on ? 'on' : 'off'}`
    button.disabled = !canChange
    button.onclick = () => sdk.workshop.dlc.set(item.workshopId, !on, { beforeReload: () => sdk.save.set('screen', 'dlc') })
      .then(draw)
      .catch(failed)
    screen.append(button)
  }
}
draw().catch(failed)
sdk.stage.open('content')
```

A DLC with display rules can only be added or taken away by loading the card again. The page does that by itself after the switch. `beforeReload` is the moment to save what the player sees.

## Common mistakes {#mistakes}

- **Leaving out `beforeReload`.** A DLC with display rules is then not switched.
- **Using an old `version`.** After `CONFLICT`, read the packs again and decide again.
- **Showing `name` without a check.** It is empty as long as the player has to confirm their age.

## Reference {#reference}

### `sdk.workshop.list` {#sdk.workshop.list}

#### Name

`sdk.workshop.list` - list the active extensions

#### Synopsis

```ts
sdk.workshop.list(): Promise<WorkshopMetadata>
```

#### Description

Gives the DLC of the author and the extensions of players that are shown on the workshop. Private extensions of the player are left out. Before the conversation begins, `items` is empty and `openingSource` is `null`.

#### Return value

a Promise of an object.

- `items`: the active extensions.
- `items.workshopId`: the name of the extension.
- `items.version`: the version in use.
- `items.kind`: `dlc` for a DLC of the author, `lorebook` for an extension of a player.
- `items.order`: the order of the player, from 0. Numbers can be missing.
- `openingSource`: where the opening of this conversation came from: `kind` `base` with `index`, the number of the opening of the card, or `workshop` with `workshopId` and `openingId`. `null` when it is not known.

#### Errors

- `HOST_DENIED`: This page does not offer it.
- `NETWORK`: The request failed.

#### Versions

- Available since 2026-11-16.

Every page that runs card scripts has it.

#### Notes

- When the player changes the conversation during the call, read again.

#### Examples

```js
sdk.workshop.list()
  .then(({ items }) => sdk.debug.log(items.length, 'extensions'))
  .catch((error) => sdk.debug.log('Refused:', error.code))
```

#### See also

[Several AIs in one card](contexts.md), [`sdk.workshop.dlc.list`](#sdk.workshop.dlc.list)

### `sdk.workshop.dlc.list` {#sdk.workshop.dlc.list}

#### Name

`sdk.workshop.dlc.list` - list the author's DLC for this card

#### Synopsis

```ts
sdk.workshop.dlc.list(): Promise<WorkshopDlcList>
```

#### Description

Gives all published DLC of the author, active or not. Extensions of players are not in the list.

#### Return value

a Promise of an object.

- `canChange`: `true` when the player can switch them. It is `false` when the player is not signed in.
- `items`: the DLC.
- `items.workshopId`: the name of the DLC.
- `items.name`: the title. Empty while `needsConfirmation` is `true`.
- `items.summary`: the short description. Empty while `needsConfirmation` is `true`.
- `items.coverUrl`: the address of the picture. Empty while `needsConfirmation` is `true`.
- `items.rating`: the age rating. Empty while `needsConfirmation` is `true`.
- `items.version`: the version.
- `items.kinds`: what it contains: `lore`, `display`, `opening`.
- `items.residentChars`: the number of characters that are always sent to the AI.
- `items.enabled`: `true` when it is active in this conversation, `null` before the conversation begins.
- `items.enabledForNew`: `true` when new conversations begin with it.
- `items.loaded`: `true` when its display rules are on this page, or when it has none.
- `items.defaultAttached`: `true` when the card brings it by default.
- `items.needsConfirmation`: `true` when the player has to confirm their age first.

#### Errors

- `HOST_DENIED`: This page does not offer it.
- `NETWORK`: The request failed.
- `UNAUTHORIZED`: The player is no longer signed in.

#### Versions

- Available since 2026-12-24.

Every page that runs card scripts has it.

#### Examples

```js
sdk.workshop.dlc.list()
  .then(({ items }) => sdk.debug.log(items.filter((item) => item.enabled).length, 'active'))
  .catch((error) => sdk.debug.log('Refused:', error.code))
```

#### See also

[`sdk.workshop.dlc.set`](#sdk.workshop.dlc.set), [A list of the DLC](#dlc-list)

### `sdk.workshop.dlc.set` {#sdk.workshop.dlc.set}

#### Name

`sdk.workshop.dlc.set` - switch a DLC of the author

#### Synopsis

```ts
sdk.workshop.dlc.set(workshopId: string, enabled: boolean, options?: WorkshopDlcSetOptions): Promise<WorkshopDlcResult>
```

#### Description

In a conversation, only this conversation changes. Before it begins, the setting for new conversations changes.

#### Parameters

- `workshopId` (`string`): the name of the DLC from `sdk.workshop.dlc.list()`.
- `enabled` (`boolean`): `true` to turn it on, `false` to turn it off.
- `options` (`WorkshopDlcSetOptions`, optional): see below.
  - `beforeReload`: a function that saves what the player sees. It can return a Promise. It is called only when the card has to be loaded again, and has 5 seconds.

#### Return value

a Promise of an object.

- `items`: the DLC after the change, as in `sdk.workshop.dlc.list()`.
- `applied`: when each part changes.
- `applied.lore`: `next_send` when the Lorebook changes with the next message, otherwise `none`.
- `applied.display`: `reload` when the card is loaded again now, otherwise `none`.
- `applied.opening`: `next_start` when the openings change with the next conversation, otherwise `none`.

#### Errors

- `BUSY`: `error.data.reason` is `set` during another switch, `reply` during a reply, or `calls` while results of `sdk.context` are still arriving.
- `HOST_DENIED`: `error.data.reason` is `reload` when `beforeReload` is missing, failed or took too long, or `default` when the card brings the DLC by default and the conversation has not begun. Without a reason, the DLC does not exist or this page does not offer it.
- `INVALID_ARGS`: An argument has a wrong form.
- `NETWORK`: The result is not known. Read the list again.
- `UNAUTHORIZED`: `error.data.reason` is `gesture` without a click, `login` when the player is not signed in, or `adult` when the player did not confirm their age.

#### Versions

- Available since 2026-12-24.

Every page that runs card scripts has it.

#### Notes

- After every error except `NETWORK`, nothing has changed.
- The switch costs no credits.

#### Examples

```js
sdk.workshop.dlc.list().then(({ items }) => {
  const [first] = items
  if (!first) return
  const button = document.createElement('button')
  button.textContent = `Turn on ${first.name}`
  button.onclick = () => sdk.workshop.dlc.set(first.workshopId, true, { beforeReload: () => sdk.save.set('screen', 'map') })
    .catch((error) => sdk.debug.log('Refused:', error.code, error.data?.reason))
  sdk.stage.el().append(button)
  sdk.stage.open('content')
}).catch((error) => sdk.debug.log('Refused:', error.code))
```

#### See also

[`sdk.workshop.dlc.list`](#sdk.workshop.dlc.list), [Saves and cache](saves.md)

### `sdk.workshop.packs.get` {#sdk.workshop.packs.get}

#### Name

`sdk.workshop.packs.get` - read the packs of the active DLC

#### Synopsis

```ts
sdk.workshop.packs.get(): Promise<WorkshopPacks>
```

#### Description

Gives the packs, not the text of their entries.

#### Return value

a Promise of an object.

- `version`: the state of the packs, for `sdk.workshop.packs.apply`.
- `items`: the active DLC with packs.
- `items.workshopId`: the name of the DLC.
- `items.canSwitch`: `true` when the author of the DLC allows cards to switch its packs.
- `items.packs`: the packs.
- `items.packs.id`: the name of the pack.
- `items.packs.name`: the title.
- `items.packs.description`: the short description. It can be missing.
- `items.packs.enabled`: `true` when the pack is on in this conversation.
- `items.packs.defaultEnabled`: `true` when it is on in a new conversation.
- `items.packs.residentChars`: the number of characters that are always sent to the AI.

#### Errors

- `HOST_DENIED`: This page does not offer it, or the conversation has not begun.
- `NETWORK`: The request failed.

#### Versions

- Available since 2026-11-20.

Every page that runs card scripts has it.

#### Examples

```js
sdk.workshop.packs.get()
  .then(({ items }) => sdk.debug.log(items.flatMap(({ packs }) => packs.map((pack) => pack.name))))
  .catch((error) => sdk.debug.log('Refused:', error.code))
```

#### See also

[`sdk.workshop.packs.apply`](#sdk.workshop.packs.apply), [Turn chapters of a DLC on](#packs)

### `sdk.workshop.packs.apply` {#sdk.workshop.packs.apply}

#### Name

`sdk.workshop.packs.apply` - switch packs

#### Synopsis

```ts
sdk.workshop.packs.apply(version: string, changes: WorkshopPackChange[]): Promise<WorkshopPacks>
```

#### Description

All changes are made together, or none. They take effect with the next message and stay in this conversation.

#### Parameters

- `version` (`string`): `version` from the last `sdk.workshop.packs.get()` or `sdk.workshop.packs.apply()`.
- `changes` (`WorkshopPackChange[]`): a list with one object for each pack. Other fields than these are not allowed.
  - `workshopId`: the name of the DLC.
  - `packId`: the name of the pack.
  - `enabled`: `true` to turn it on, `false` to turn it off.

#### Return value

a Promise of the new state, as `sdk.workshop.packs.get()` gives it.

- `version`: the new state.
- `items`: the active DLC with packs.
- `items.workshopId`: the name of the DLC.
- `items.canSwitch`: `true` when cards can switch its packs.
- `items.packs`: the packs.

#### Errors

- `CONFLICT`: The packs have changed since `version`. Read them again.
- `HOST_DENIED`: This page does not offer it, the conversation has not begun, or the DLC does not allow it.
- `INVALID_ARGS`: An argument has a wrong form, or there are too many changes.
- `NETWORK`: The result is not known. Read the packs again.

#### Limits

- 1 to 10000 changes for each call.

#### Versions

- Available since 2026-11-20.

Every page that runs card scripts has it.

#### Examples

```js
sdk.workshop.packs.get().then(({ version, items }) => {
  const dlc = items.find((item) => item.canSwitch && item.packs.length)
  if (!dlc) return
  return sdk.workshop.packs.apply(version, [{ workshopId: dlc.workshopId, packId: dlc.packs[0].id, enabled: false }])
}).catch((error) => sdk.debug.log('Refused:', error.code))
```

#### See also

[`sdk.workshop.packs.get`](#sdk.workshop.packs.get), [Turn chapters of a DLC on](#packs)

## Types {#types}

```ts
interface WorkshopDlcApplied {
  display: 'reload' | 'none'
  lore: 'next_send' | 'none'
  opening: 'next_start' | 'none'
}
```

```ts
interface WorkshopDlcItem {
  workshopId: string
  name: string
  summary: string
  coverUrl: string
  rating: string
  version: number
  kinds: Array<'lore' | 'display' | 'opening'>
  residentChars: number
  enabled: boolean | null
  enabledForNew: boolean
  loaded: boolean
  defaultAttached: boolean
  needsConfirmation: boolean
}
```

```ts
interface WorkshopDlcList {
  items: WorkshopDlcItem[]
  canChange: boolean
}
```

```ts
interface WorkshopDlcResult {
  items: WorkshopDlcItem[]
  applied: WorkshopDlcApplied
}
```

```ts
interface WorkshopDlcSetOptions {
  beforeReload?: () => unknown
}
```

```ts
interface WorkshopMetadata {
  items: Array<{
    workshopId: string
    version: number
    kind: 'dlc' | 'lorebook'
    order: number
  }>
  openingSource: {
    kind: 'base'
    index: number
  } | {
    kind: 'workshop'
    workshopId: string
    openingId: string
  } | null
}
```

```ts
interface WorkshopPack {
  id: string
  name: string
  description?: string
  enabled: boolean
  defaultEnabled: boolean
  residentChars: number
}
```

```ts
interface WorkshopPackChange {
  workshopId: string
  packId: string
  enabled: boolean
}
```

```ts
interface WorkshopPacks {
  version: string
  items: Array<{
    workshopId: string
    packs: WorkshopPack[]
    canSwitch: boolean
  }>
}
```
