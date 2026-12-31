# Saves and cache

Keep a player's progress across visits and devices with `sdk.save`, and keep temporary values for one page load with `sdk.cache`.

## Which one to use {#which-one}

| You want to keep | Use | How long it lasts |
|---|---|---|
| Progress, settings, unlocked content | `sdk.save` | Until the card removes it. The player gets it back on every device, and after you update the card. |
| A value you can compute again | `sdk.cache` | Until the page is reloaded or closed. |
| Numbers the AI changes in its replies | `sdk.state` | It belongs to each message, so it follows rewrites and branches. |
| The conversation itself | `sdk.archive` | The platform keeps it. `sdk.archive` lists, copies and opens conversations. |

`sdk.save` holds up to 10 keys and 1 MiB in all for each player of each card. One key may use all of it.

## Load progress when the card opens, and save after each change {#keep-progress}

Saves are ready before your script runs, so the first line can read them. Reading throws when saves are not available, so keep it in `try`.

```js
const START = { level: 1, coins: 0 }

function load() {
  try {
    return { ...START, ...sdk.save.get('progress') }
  } catch (error) {
    return { ...START }
  }
}

let progress = load()
let saving = Promise.resolve()

function earn(coins) {
  const next = { ...progress, coins: progress.coins + coins }
  progress = next
  saving = saving
    .then(() => sdk.save.set('progress', next))
    .catch((error) => sdk.debug.log('Not saved:', error.code))
}

earn(10)
```

Each save waits for the one before it, because which value the platform keeps after two overlapping saves of the same key [is not guaranteed](#sdk.save.set). Each change makes a new object, because `sdk.save` keeps the object it was given: changing that object would change the stored value before the save. Spreading over `START` gives older saves a value for every field you add later.

## Save often without reaching the limit {#save-often}

`sdk.save.set` accepts 60 calls in 60 seconds. When something changes many times a second, wait until it settles and save once. Save at once when the player leaves.

```js
let draft = null
let timer = 0
let saving = false
let due = false

async function saveNow() {
  clearTimeout(timer)
  if (saving) {
    due = true
    return
  }
  if (draft === null) return
  const value = draft
  let retry = false
  draft = null
  due = false
  saving = true
  try {
    await sdk.save.set('sketch', value)
  } catch (error) {
    sdk.debug.log('Not saved:', error.code)
    if (['NETWORK', 'RATE_LIMITED'].includes(error.code)) {
      draft ??= value
      retry = true
    }
  }
  saving = false
  if (retry) {
    clearTimeout(timer)
    timer = setTimeout(saveNow, 10000)
  } else if (due) {
    saveNow()
  }
}

function saveSoon(value) {
  draft = value
  clearTimeout(timer)
  timer = setTimeout(saveNow, 1500)
}

sdk.on('back', saveNow)
document.addEventListener('visibilitychange', () => {
  if (document.hidden) saveNow()
})

saveSoon({ strokes: 3 })
```

Two saves of the same key never overlap. When `saveNow` runs while a save is still in progress, it only notes that another one is due, and the newest value is sent as soon as the first save finishes. This is also what happens when the player leaves during a save.

A save that failed because of the network or the limit is tried again after 10 seconds, with the newest value. Other errors would fail the same way, so they are not retried.

When the player leaves, a page can close before a save arrives, and a value that is still waiting for the previous save is then not sent. Save after every step that matters, and use the two leaving handlers only for what is left.

## Keep separate progress for each conversation {#per-conversation}

A player can have several conversations with one card, and they all share the same saves. To give each conversation its own progress, store them in one key under the conversation's id.

Conversations do not always stay around: a player can delete one, and a conversation with no saved content does not appear in the list. When progress matters — a farm, a campaign, or anything hard to rebuild — use fixed slots instead (such as `slot-1` and `slot-2`), store details the player recognizes in each slot, and let the player pick which one to load. Keying by conversation suits progress you would not mind losing.

```js
let saving = Promise.resolve()

async function write(value) {
  const { items } = await sdk.archive.list()
  const current = items.find((item) => item.isCurrent)
  if (!current) return
  const all = sdk.save.get('by-conversation') || {}
  await sdk.save.set('by-conversation', { ...all, [current.id]: value })
}

function saveHere(value) {
  saving = saving
    .then(() => write(value))
    .catch((error) => sdk.debug.log('Not saved:', error.code))
}

saveHere({ chapter: 2 })
```

`saveHere` also waits for the save before it, because reading and writing the same key in two overlapping calls can lose one of the changes. Keep existing entries rather than pruning anything missing from `sdk.archive.list()`: if a conversation is absent from the list, automatic pruning removes its progress immediately. When this key approaches the 1 MiB limit, show the stored entries and let the player decide which slot to remove.

Before the player sends the first message, the conversation may not exist yet and nothing is saved. When `conversation:switch` arrives, load the progress of the new conversation.

## Common mistakes {#mistakes}

- **Changing the object you got from `get` and not saving it.** `get` returns the stored object itself, so the change looks right until the next visit. Call `set` after every change.
- **Saving in a `dispose` handler.** The page is already closing, and the save is lost. Use `back` and `visibilitychange`.
- **Ignoring a rejected `set`.** `get` goes back to the last value that was stored when a save fails; after `NETWORK`, `get` switches to the new value if a later check finds that it was stored. Catch the error and try again later when needed.
- **Treating a thrown `get` as an empty save.** If saves could not be loaded, starting over and saving would be wrong. The platform refuses those writes too, so tell the player that progress will not be kept.
- **Expecting a guest's progress to stay.** For a player who is not signed in, saves start empty and `set` succeeds, but nothing is kept after the page closes. `sdk` has no call that tells whether the player is signed in.
- **Playing on two devices at the same time.** Saves are read once, when the page opens. A change made on another device appears after a reload, and when both devices save the same key, the later save replaces the earlier one.

## Reference {#reference}

### `sdk.save.get` {#sdk.save.get}

#### Name

`sdk.save.get` - read a saved value

#### Synopsis

```ts
sdk.save.get(key: string): unknown
```

#### Description

Returns the value saved under `key` for this player and this card. The call is synchronous and sends no request.

The page loads all saves of the card once, before the card's script runs. `get` reads that copy. It includes every later `sdk.save.set` and `sdk.save.remove` made by this page, and nothing that another device or tab saves while the page is open.

#### Parameters

- `key` (`string`): The key to read, 1 to 64 ASCII letters, digits, `_` or `-`.

#### Return value

The saved value, or `undefined` when the key holds nothing. The value is the stored object itself, not a copy.

#### Errors

- `HOST_DENIED`: The page could not load the saves, or it does not offer saves. The state lasts until the page is reloaded.
- `INVALID_ARGS`: `key` is not a string.
- `INVALID_ARGS`: `key` contains another character or is not 1 to 64 characters long.

#### Versions

- Available since 2026-10-06.

Call `sdk.save.keys()`. If it throws `HOST_DENIED`, this page cannot use saves.

#### Notes

- Changing the returned object changes what later calls of `get` return, but saves nothing. The card must call `sdk.save.set` to save the change.
- For a player who is not signed in, the saves are empty and `get` returns `undefined`. It does not throw.
- `HOST_DENIED` does not mean that the player has no saves. The card must not treat it as a first visit.

#### Examples

```js
let settings
try {
  settings = sdk.save.get('settings') ?? { sound: true }
} catch (error) {
  settings = { sound: true }
  sdk.debug.log('Saves are not available:', error.code)
}
```

#### See also

[`sdk.save.set`](#sdk.save.set), [`sdk.save.keys`](#sdk.save.keys), [Load progress when the card opens, and save after each change](#keep-progress), [Keep separate progress for each conversation](#per-conversation)

### `sdk.save.set` {#sdk.save.set}

#### Name

`sdk.save.set` - save a value under a key

#### Synopsis

```ts
sdk.save.set(key: string, value: unknown): Promise<void>
```

#### Description

Saves `value` under `key` for this player and this card, and replaces the value that was there. The other keys do not change. All conversations of the card share the same saves.

The call is asynchronous. It does the following in order:

1. It checks the arguments and the limits. If a check fails, the Promise rejects, nothing is sent, and the saved values stay as they were.
2. It changes the page's copy. From this moment `sdk.save.get(key)` returns `value`.
3. It sends the value to the platform and waits for the answer.

If the platform refuses the value or no answer arrives, the Promise rejects and `get(key)` returns the last value that was stored. When no answer arrives, the page checks in the background; if it finds that the value was stored, `get(key)` switches to that value.

Calls for different keys do not affect each other. When a second call for the same key starts before the first has finished, which value the platform keeps is not guaranteed; on the page, `get(key)` settles to the last value that was stored; see Notes.

#### Parameters

- `key` (`string`): The key to write, 1 to 64 ASCII letters, digits, `_` or `-`. A new key is created.
- `value` (`unknown`): The value to save. It must be plain JSON data: an object, array, string, finite number, boolean or `null`.

#### Return value

A Promise that fulfils with no value once the platform has saved the value.

#### Errors

- `HOST_DENIED`: The page could not load the saves, or it does not offer saves.
- `INVALID_ARGS`: `key` is not a string.
- `INVALID_ARGS`: `key` contains another character or is not 1 to 64 characters long.
- `INVALID_ARGS`: `value` is larger than 1 MiB, or it cannot be written as JSON, such as an object that contains itself.
- `INVALID_ARGS`: `key` is new and the card already has 10 keys.
- `INVALID_ARGS`: All values together would be larger than 1 MiB.
- `INVALID_ARGS`: The platform has reached one of these limits although this page has not, because another device saved more.
- `NETWORK`: The request failed or its answer did not arrive. It is not known whether the value was saved. The card can save it again. If a later check finds that it was stored, `get` switches to that value.
- `RATE_LIMITED`: The page has already started 60 saves in the last 60 seconds. Nothing was sent.
- `RATE_LIMITED`: The platform refused the save because this player saves too often, counted over all cards and devices.

#### Limits

- Up to 10 keys for each player of each card.
- Up to 1 MiB for all values together. One value can use all of it. The size of a value is the number of UTF-8 bytes of `JSON.stringify(value)`.
- Up to 60 calls in any 60 seconds on one page, counted over all keys. A call that fails after it was sent counts. A call refused with `INVALID_ARGS` does not.

#### Versions

- Available since 2026-10-06.
- 2026-12-20: One value can use the whole 1 MiB. Before, the limit was 64 KiB for each value.

Call `sdk.save.keys()`. If it throws `HOST_DENIED`, this page cannot use saves.

#### Notes

- Code must not depend on `error.message`; its text is not guaranteed. To avoid `INVALID_ARGS`, check the number of keys and the size of the value with `sdk.save.keys()` and `sdk.save.limits()` before saving.
- The card must wait for one call before it saves the same key again. Otherwise it is not guaranteed which value the platform keeps; even if some calls fail, `get` on this page settles to the last value that was stored.
- For a player who is not signed in, the Promise fulfils and `get` returns the value, but the value is gone when the page closes.
- When two devices save the same key, the save that reaches the platform last replaces the other. Neither page is told.
- `get` returns the object that was passed until the page is reloaded. After a reload it returns what JSON kept: a `Date` has become a string, a property whose value is `undefined` is gone, and `undefined` itself has become `null`.
- If `value` contains a function, the Promise rejects with the browser error `DataCloneError`, whose `code` is not one of the codes above. Nothing is saved.
- The save is not guaranteed to arrive when the page closes before the Promise settles.

#### Examples

```js
async function saveSettings(settings) {
  try {
    await sdk.save.set('settings', settings)
    return true
  } catch (error) {
    sdk.debug.log('Not saved:', error.code, error.message)
    return false
  }
}

saveSettings({ sound: false, speed: 2 })
```

#### See also

[`sdk.save.get`](#sdk.save.get), [`sdk.save.remove`](#sdk.save.remove), [`sdk.save.limits`](#sdk.save.limits), [Save often without reaching the limit](#save-often), [Common mistakes](#mistakes)

### `sdk.save.remove` {#sdk.save.remove}

#### Name

`sdk.save.remove` - delete a saved value

#### Synopsis

```ts
sdk.save.remove(key: string): Promise<void>
```

#### Description

Deletes `key` and its value for this player and this card. Deleting a key that holds nothing succeeds.

The call is asynchronous. `sdk.save.get(key)` returns the old value until the Promise fulfils, and `undefined` after that unless a newer `set` ran in between. If the call fails, `get(key)` falls back to the last value that was stored.

#### Parameters

- `key` (`string`): The key to delete, 1 to 64 ASCII letters, digits, `_` or `-`.

#### Return value

A Promise that fulfils with no value once the platform has deleted the key.

#### Errors

- `HOST_DENIED`: The page could not load the saves, or it does not offer saves.
- `INVALID_ARGS`: `key` is not a string.
- `INVALID_ARGS`: `key` contains another character or is not 1 to 64 characters long.
- `NETWORK`: The request failed or its answer did not arrive. It is not known whether the key was deleted. The card can delete it again. If a later check finds that it was deleted, `get` switches to `undefined`.

#### Versions

- Available since 2026-10-06.

Call `sdk.save.keys()`. If it throws `HOST_DENIED`, this page cannot use saves.

#### Notes

- The card must not save the same key before the Promise settles, because which outcome the platform keeps is not guaranteed. When the deletion finishes, if a newer `set` was called in between, `get(key)` on this page still returns the newer value.
- Deleting does not count towards the rate limit of `sdk.save.set`.

#### Examples

```js
async function startOver() {
  try {
    await sdk.save.remove('progress')
  } catch (error) {
    sdk.debug.log('Not deleted:', error.code)
  }
}

startOver()
```

#### See also

[`sdk.save.set`](#sdk.save.set), [`sdk.save.keys`](#sdk.save.keys)

### `sdk.save.keys` {#sdk.save.keys}

#### Name

`sdk.save.keys` - list the keys that hold a value

#### Synopsis

```ts
sdk.save.keys(): string[]
```

#### Description

Returns the keys of all saves of this player for this card. The call is synchronous and sends no request. It reads the same copy as `sdk.save.get`.

#### Return value

An array of strings, empty when there are no saves. The order is not guaranteed.

#### Errors

- `HOST_DENIED`: The page could not load the saves, or it does not offer saves. The state lasts until the page is reloaded.

#### Versions

- Available since 2026-10-06.

Call the method itself. If it throws `HOST_DENIED`, this page cannot use saves.

#### Examples

```js
let canSave = true
try {
  sdk.debug.log(sdk.save.keys())
} catch (error) {
  canSave = false
}
```

#### See also

[`sdk.save.get`](#sdk.save.get), [`sdk.save.limits`](#sdk.save.limits)

### `sdk.save.limits` {#sdk.save.limits}

#### Name

`sdk.save.limits` - read the limits of saves

#### Synopsis

```ts
sdk.save.limits(): { maxKeys: number; maxValueBytes: number; maxTotalBytes: number; writesPerMinute: number }
```

#### Description

Returns the limits that `sdk.save.set` applies. The call is synchronous. It also works on a page that cannot use saves.

#### Return value

The limits:

- `maxKeys`: The number of keys, 10.
- `maxValueBytes`: The largest single value in bytes, 1048576.
- `maxTotalBytes`: All values together in bytes, 1048576.
- `writesPerMinute`: The most `sdk.save.set` calls in any 60 seconds, 60. The platform counts them per player, so every card and device the player has open shares it. `sdk.save.remove` is not counted.

#### Errors

None.

#### Versions

- Available since 2026-12-20.
- 2026-12-31: Added `writesPerMinute`.

Check `typeof sdk.save.limits === 'function'`. A page without the method allows 65,536 bytes for each value. A result without `writesPerMinute` does not mean writes are unlimited.

#### Examples

```js
const { maxTotalBytes } = sdk.save.limits()
const bytes = new TextEncoder().encode(JSON.stringify({ level: 3 })).length
sdk.debug.log(`${bytes} of ${maxTotalBytes} bytes`)
```

#### See also

[`sdk.save.set`](#sdk.save.set)

### `sdk.cache.get` {#sdk.cache.get}

#### Name

`sdk.cache.get` - read a cached value

#### Synopsis

```ts
sdk.cache.get(key: string): unknown
```

#### Description

Returns the value that `sdk.cache.set` stored under `key` since the page was opened. The call is synchronous.

#### Parameters

- `key` (`string`): The key to read. Any string.

#### Return value

The value itself, not a copy, or `undefined` when the key holds nothing.

#### Errors

- `INVALID_ARGS`: `key` is not a string.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Examples

```js
const names = sdk.cache.get('names') ?? []
sdk.debug.log(names.length)
```

#### See also

[`sdk.cache.set`](#sdk.cache.set), [`sdk.save.get`](#sdk.save.get)

### `sdk.cache.set` {#sdk.cache.set}

#### Name

`sdk.cache.set` - keep a value until the page closes

#### Synopsis

```ts
sdk.cache.set(key: string, value: unknown): void
```

#### Description

Stores `value` under `key` in the page's memory and replaces the value that was there. The call is synchronous. Nothing is sent to the platform. The value is gone when the page is reloaded or closed.

#### Parameters

- `key` (`string`): The key to write. Any string.
- `value` (`unknown`): The value to keep. It must be a value that `JSON.stringify` accepts, because its size is measured that way.

#### Errors

- `INVALID_ARGS`: `key` is not a string.
- `INVALID_ARGS`: All values together would be larger than 1 MiB, or `value` cannot be written as JSON. The old value stays.

#### Limits

- Up to 1 MiB for all values together, measured in the same way as `sdk.save.set`. The number of keys is not limited.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Notes

- The cache does not count towards the limits of `sdk.save`.

#### Examples

```js
try {
  sdk.cache.set('names', ['Lina', 'Theo'])
} catch (error) {
  sdk.debug.log('Not cached:', error.message)
}
```

#### See also

[`sdk.cache.get`](#sdk.cache.get), [`sdk.cache.remove`](#sdk.cache.remove), [Which one to use](#which-one)

### `sdk.cache.remove` {#sdk.cache.remove}

#### Name

`sdk.cache.remove` - delete a cached value

#### Synopsis

```ts
sdk.cache.remove(key: string): void
```

#### Description

Deletes `key` and frees the space of its value. The call is synchronous. Deleting a key that holds nothing succeeds.

#### Parameters

- `key` (`string`): The key to delete. Any string.

#### Errors

- `INVALID_ARGS`: `key` is not a string.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Examples

```js
sdk.cache.remove('names')
```

#### See also

[`sdk.cache.set`](#sdk.cache.set)
