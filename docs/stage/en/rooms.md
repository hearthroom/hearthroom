# Multiplayer rooms

Use sdk.room to connect two players, exchange messages, share private data, hand over control and call room AI.

Check `sdk.capabilities().rooms` in your sandbox card script. A page connects only when you call `create` or `join` and can be in one room at a time. Below, `room` means `sdk.room`.

**Current limits**　Trial cards cannot create rooms on the site. The local CLI preview can still simulate a room. Rooms do not support saving a session or displaying AI replies as they stream. Older pages without room support return `NOT_SUPPORTED`.

## Send a greeting between two players {#example}

If you need a sandbox game card, run `hearthroom game init my-game --engine dom` with the [Hearthroom CLI](https://cli.hearthroom.club). Find `game-launch` in `rules.json`. Replace the script body in `replace` with the example below. Keep the `<script type="module">` tags and escape newlines and quotes for JSON. Run `hearthroom game preview . --players 2` in the card directory and open the side-by-side preview. This example sends messages without calling AI. The script alone cannot open a room on the site. You also need a [room declaration](#funding).

1. Have the first player click **Create** and share the ten-character code.
2. Have the second player enter the code and click **Join**. Both pages should show `2/2`. A pending invitation or reconnection takes priority over the typed code in this example.
3. Click **Wave** on the second page. The first page should show the sender’s name and `Hello!`.

```js
const caps = sdk.capabilities()
const root = sdk.stage.el()
const statusLine = document.createElement('p')
root.append(statusLine)
sdk.stage.open('full')
if (!('rooms' in caps && caps.rooms)) {
  statusLine.textContent = 'Rooms unavailable'
} else {
  const room = sdk.room
  const code = document.createElement('input')
  code.placeholder = 'Room code'
  const last = document.createElement('p')
  root.append(code, last)
  function button(label, action) {
    const b = document.createElement('button')
    b.textContent = label
    b.onclick = async () => {
      b.disabled = true
      try { await action() }
      catch (e) { last.textContent = e.code || 'Try again' }
      finally { b.disabled = false }
    }
    root.append(b)
    return b
  }
  const create = button('Create', () => room.create({ capacity: 2 }))
  const join = button('Join', () => room.pending()
    ? room.join() : room.join({ code: code.value.trim().toUpperCase() }))
  const wave = button('Wave', () => room.send({ text: 'Hello!' }))
  function show() {
    const info = room.info()
    create.hidden = join.hidden = code.hidden = !!info
    wave.hidden = !info || room.connection() !== 'online'
    statusLine.textContent = info
      ? info.code + ' · ' + room.members().length + '/2'
      : 'Create or join'
  }
  sdk.on('room:change', show)
  sdk.on('room:end', show)
  sdk.on('room:message', msg => {
    if (msg.text) last.textContent = msg.name + ' · ' + msg.text
  })
  show()
}
```

## Ready-made components and sample cards {#components}

Once the components are published, run the commands you need in your card directory.

- [multiplayer-seats](https://github.com/hearthroom/components-community/tree/main/components/multiplayer-seats) Assign seats and let players switch between playing and watching.
  ```sh
  hearthroom component add community/multiplayer-seats
  ```

- [multiplayer-turns](https://github.com/hearthroom/components-community/tree/main/components/multiplayer-turns) Run sequential or simultaneous turns with a countdown and timeout actions.
  ```sh
  hearthroom component add community/multiplayer-turns
  ```

- [multiplayer-chat](https://github.com/hearthroom/components-community/tree/main/components/multiplayer-chat) Order chat messages and catch up after reconnecting.
  ```sh
  hearthroom component add community/multiplayer-chat
  ```

- [multiplayer-lobby](https://github.com/hearthroom/components-community/tree/main/components/multiplayer-lobby) Show a lobby, connection status and rematch controls.
  ```sh
  hearthroom component add community/multiplayer-lobby
  ```

- [多一副碗筷 (An Extra Place at the Table)](https://github.com/hearthroom/components-community/tree/main/cards/extra-bowl) shows how players can chat with a shared AI.
- [狼人殺大亂鬥 (Werewolf)](https://github.com/hearthroom/components-community/tree/main/cards/wolf6) shows seats, turns and private questions to an advisor. The multiplayer edition is coming soon.

## Create a room and invite players {#members}

Call `room.create({ capacity: 6 })`, `room.join({ code })` or `room.open('invite')` directly in a click handler. On an invitation or a reload, call `room.join()` without a code if `room.pending()` has a value. Entering a room can reload the page. Register handlers first and render from current state.

The host manages members. The lead runs the game logic and may be a different player. Codes use uppercase letters except I and O, plus digits 2 through 9. Member IDs are local to the room.

| Name | Meaning |
|---|---|
| `room.create` | `create({ capacity, spectators, lead })` creates a room and returns its info. Only the player capacity is required. Spectator slots default to 0. |
| `room.join` | `join({ code, spectator: true })` joins as a spectator. Omit `spectator` to play. Returns room info. |
| `room.pending` | `pending()` returns `invite`, `rejoin` or `null`. |
| `room.info` | `info()` includes the room code, your ID (`self`) and the host ID (`host`). Returns `null` outside a room. |
| `room.connection` | `connection()` returns `online`, `reconnecting`, `replaced` or `closed`. Send actions only while online. |
| `room.members` | `members()` lists each member’s `id`, `name` and `spectator` flag. Hidden `presence` is `null`. |
| `room.link` | `link()` returns the invitation URL. |
| `room.open` | `open('members')` lists members. `open('member', id)` opens a member panel with reporting. Other panels are `invite` and `payment`. All require a tap. |
| `room.spectate` | `spectate(true)` switches to watching. Pass `false` to play again. A slot must be available. |
| `room.update` | The host can lock the room with `update({ locked: true })` or adjust capacity. Only the lead can change `presence` to `lead` or `everyone`. |
| `room.remove` | The host can call `remove(id)` to remove a member. |
| `room.leave` | `leave()` leaves the room for this player. |
| `room.end` | The host can call `end()` to close the room for everyone. |
| `room.next` | The host calls `next()` to start a new room. Others call `next()` to follow. Returns the new room info. |
| `room.now` | `now()` returns room time in milliseconds for synchronized countdowns. |
| `room:change` | Update the display from `{ info, members, connection }`. |
| `room:end` | `reason` is `ended`, `left`, `removed`, `expired`, `next` or `withdrawn`. The optional `next` field contains the next room code. |

## Send and catch up on messages {#messages}

Put player input in `text` for platform checks. Use `data` for game actions, such as `await room.send({ data: { ready: true }, to: 'lead' })`. The default `to` is `'everyone'`. Use `'lead'` or an array of member IDs to narrow the audience. Spectators can only send to the lead.

| Name | Meaning |
|---|---|
| `room.send` | `send({ text: 'Hi' })` returns `{ seq }`. With `keep: false` the message is temporary and `seq` is `null`. |
| `room:message` | Read the sender and content from `msg.from`, `msg.name`, `msg.text` and `msg.data`. Deduplicate by non-null `seq`. |
| `room.messages` | `messages({ after, limit: 200 })` returns visible `items` in order. If `more` is true, use the last `seq` as the next `after`. |
| `room.forward` | The lead can use `forward(seq, to)` to relay a message sent to the lead without changing the content or original sender. |

## Sync data and restrict who can read it {#data}

By default the lead writes and everyone reads. For private data, set `readers: [id]` on the first write. The audience `'lead'` follows the role, so the next lead can read those values. Removing access cannot erase what a player already saw.

Use one `write` as the lead to update a public step and a private hint together. Get `id` from `room.members()`.

```js
const options = sdk.capabilities()
if ('rooms' in options && options.rooms && sdk.room.info() && sdk.room.lead.get().self) {
  const { data, members, info } = sdk.room
  const other = members().find(m => m.id !== info().self && !m.spectator)
  if (other) {
    data.write([
      { key: 'round', value: 1, ifVersion: data.version('round') },
      { key: 'hint', value: 'Blue', readers: [other.id] }
    ]).catch(e => sdk.debug.log(e.code))
  }
}
```

| Name | Meaning |
|---|---|
| `room.data.get` | `get(key)` reads the local copy. If no value is visible it returns `undefined`. |
| `room.data.keys` | `keys()` lists visible keys. |
| `room.data.version` | `version(key)` returns a string or `null`. Compare versions only for equality. |
| `room.data.set` | `set(key, value, options)` returns `{ version }`. Set `readers` and `writers` to `'everyone'`, `'lead'` or an array of IDs. |
| `room.data.remove` | `remove(key, { ifVersion })` deletes only the matching version. |
| `room.data.write` | `write(changes)` applies all changes or none. On `OUTDATED`, read the current value before deciding how to update it. |
| `room:data` | Use `{ key, version, value, removed }`. Clear the displayed value when `removed` reports deletion or loss of access. |

## Hand over control {#lead}

Rooms use `lead: 'auto'` by default. The lead can change when the current lead disconnects or stays in the background past `leadSeconds` (10 seconds by default). The new lead should read the latest data and messages before continuing.

| Name | Meaning |
|---|---|
| `room.lead.get` | `get()` returns `{ id, self, term }`. Run lead logic only when `self` is true. Use `term` to identify this tenure. |
| `room.lead.pass` | The lead can call `pass(id)` to hand control to another player. |
| `room.lead.release` | `release()` gives up control. |
| `room.lead.claim` | In `lead: 'manual'` mode, an eligible player can call `claim()` in the foreground. On `CONFLICT`, read `get()` again. |
| `room:lead` | On a handover, read `{ id, self, term }`. Stop advancing the game when you lose control. |

## Declare payment options and AI contexts {#funding}

The site checks your card declaration before opening a room. Supply a nonempty `roomFunding.modes` in `card.json` or declare a personal AI context. Set `capacity` when calling `create`. Merge the following fields into existing files.

**Messages only**　The greeting example needs no declaration locally. To open a room on the site, you can add `"roomFunding": { "modes": ["split"] }` to `card.json`. This declares a payment option. Sending a greeting does not call AI or spend credits.

**Shared AI**　Add this to `card.json` and add `"room": { "role": "shared" }` to the shared context, for example `contexts/table_chat.json`.

```json
{
  "roomFunding": {
    "modes": ["host", "split"],
    "spendingShown": "after_room",
    "freeFallback": "custom"
  }
}
```

- `host` lets one person cover the cost. `split` divides it among participants who opt in. Offer both to let players choose. The host, lead and payer can be different people. Call `room.open('payment')` from a tap.
- `after_room` shows details after the room ends. Use `each_call` if disclosing each cost will not reveal game information. For assigned seats, set `seated: true`. With `freeFallback: "custom"`, the card handles play without shared AI.

**Personal questions**　For example, add these fields to `contexts/advisor.json` and omit `include`. Only the person asking pays and receives the answer.

```json
{
  "room": { "role": "personal", "optional": true },
  "history": "none"
}
```

## Call AI and retry safely {#ai}

On entry and on `room:ai`, check `sdk.capabilities().roomAi` and `sdk.capabilities().roomAsk` separately. Personal questions can be available even without a shared payer. Read `roomAsk` directly. When unavailable it is false and omitted from the list of keys. Availability can differ between players in one room.

| Name | Meaning |
|---|---|
| `room.ai.status` | `status()` is `ready` when shared AI can run. Other states are `needs_payer`, `payer_short`, `card_unavailable` and `off`. |
| `room.ai.run` | Only the lead calls `await room.ai.run('table_chat', {}, { step: 'round1:opening', to: 'everyone' })`. The lead and recipients in `to` can read the reply. The resulting message has an `ai` field and `from: null`. |
| `room.ai.paying` | `paying()` reports only whether you currently pay for shared AI. |
| `room.ai.running` | `running()` lists visible shared calls in progress. It excludes personal questions. |
| `room.ai.ask` | Call `await room.ai.ask('advisor', {}, { step: 'day1:hint1' })` from the player’s tap. Omit `to`. Answers stay out of room messages. Each member can ask one question at a time. |
| `room:ai` | Read capabilities, `status()`, `paying()` and `running()` again. |

**Reuse the same `step` for the same question.** Include the round and action in the key. After reconnecting or changing leads, use the same context, `instance`, `source`, `step` and `retry` to recover a result without another charge. Changed variables can still return the old reply with `sameInput: false`. Give a new question a new `step`.

Read `status` and `text`. A `failed` result costs nothing. Retry it with the same arguments. If `needsRetry` is true and the player wants a different answer, pass a new `retry` string on a fresh tap. For shared AI, a player can also tap to send `room.send({ redo: { context, step } })`. The lead uses that message’s `seq` as `retry`.

## Limits and errors {#limits}

| Name | Meaning |
|---|---|
| `room.limits` | Read `limits()` again on `room:change`. Text frequency, repetition and external link limits can change. |

| Item | Limit |
|---|---|
| Players and spectators | 1–32 players plus 0–32 spectators |
| Message | 2000 characters, 16 KiB for text and data together |
| History | 2000 messages or 2 MiB, whichever comes first. Read 1–200 at a time |
| Data | 256 keys, 256 KiB per value, 1 MiB total, 64 levels deep, 64 changes per write |
| Keys | 1–64 ASCII letters, digits, dots, underscores or hyphens. Start with a letter or digit |
| Operation budget per second | Members 20, burst 60. Lead 60, burst 180 |
| AI keys | `step` 1–128 characters, `retry` 1–64 characters |

Catch errors and read `error.code`. On `UNAUTHORIZED` ask for a fresh tap. On `RATE_LIMITED` wait for `error.data.retryAfterMs` if provided.

| Name | Meaning |
|---|---|
| `ROOM_UNAVAILABLE` | The room ended or cannot be joined. If `error.data.next` exists, you can join the next room. |
| `ROOM_FULL` | No slot remains for the requested role. |
| `VERSION_MISMATCH` | The page and room versions differ. Reopen the invitation link. |
| `NOT_IN_ROOM` | Join the room first or rejoin after leaving. |
| `NOT_ALLOWED` | The current role or permissions do not allow this action. |
| `CONTENT_BLOCKED` | Nobody else received the text. Keep the input so the player can edit it. |
| `AI_UNAVAILABLE` | Check `error.data.status`. For a personal question, `payer_short` means the person asking has insufficient credits. |
