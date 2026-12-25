# Votes, counters and rankings

Numbers that all players of a card share, such as a vote, a common goal, or a list of the best.

Values in [`sdk.save`](saves.md) belong to one player. `sdk.shared` works with numbers of all players together: a vote, or a counter with a ranking.

## Declare them {#declare}

`sharedState` in `rules.json` names every poll and every counter:

```json
{
  "sharedState": {
    "polls": { "p1-4": { "options": ["north", "south"], "share": true } },
    "counters": { "boss": { "goal": 100000, "maxStep": 50, "perMember": 500, "period": "week" } }
  }
}
```

| Field | Meaning |
|---|---|
| `options` | 2 to 12 options |
| `share` | `true` when the poll can also be asked in a [share link](share.md#answers) |
| `goal` | The counter stops here. It can be left out. |
| `maxStep` | The most a call can add, from 1 to 1000 |
| `perMember` | The most a player can add in one period |
| `period` | `none`, `day` or `week`. The counter begins again with each period, in UTC+8. |

A card can have 16 polls and 16 counters. Names and options have 1 to 64 letters, digits, `.`, `_` or `-`; the first is a letter or a digit.

## A vote and a common goal {#example}

```js
const stage = sdk.stage.el()
const draw = async () => {
  const { 'p1-4': poll, boss } = await sdk.shared.read(['p1-4', 'boss'])
  stage.textContent = `North ${poll?.counts.north ?? 0}, south ${poll?.counts.south ?? 0}. Damage: ${boss?.total ?? 0}`
  const button = (label, act) => {
    const b = document.createElement('button')
    b.textContent = label
    b.onclick = () => act().then(draw).catch(failed)
    stage.append(b)
  }
  button('Go north', () => sdk.shared.vote('p1-4', 'north'))
  button('Hit the dragon', () => sdk.shared.add('boss', 5))
}
const failed = (error) => {
  const words = { UNAUTHORIZED: 'Sign in to take part.', LIMIT_REACHED: 'You have done all you can for now.', NOT_ELIGIBLE: 'Play a little first.' }
  stage.textContent = words[error.code] ?? 'That did not work.'
  sdk.debug.log('Not done:', error.code)
}
draw().catch(failed)
sdk.stage.open('content')
```

- Everyone can read. To write, a player has to be signed in and to have begun a conversation with this card.
- The page does not tell when others change a number. Read again when it is needed, at most every 10 seconds.
- The AI does not see the numbers. Send a message when it has to know.
- The author can try everything on the draft. These numbers are kept apart from those of the players.

## Common mistakes {#mistakes}

- **Adding for each click.** Collect the clicks and add once, up to `maxStep`.
- **Keeping the progress of one player in a counter.** Use `sdk.save`.
- **Expecting a key that is not declared.** `sdk.shared.read` leaves it out without an error.

## Reference {#reference}

### `sdk.shared.read` {#sdk.shared.read}

#### Name

`sdk.shared.read` - read polls and counters

#### Synopsis

```ts
sdk.shared.read(keys: string | string[]): Promise<Record<string, SharedItem>>
```

#### Description

Gives the present numbers.

#### Parameters

- `keys` (`string | string[]`): one name, or a list of 1 to 16 names.

#### Return value

a Promise of an object. It has one entry for each declared name. An entry has `kind` `poll` with `counts` (the votes for each option), `total` and `mine` (the vote of the player); or `kind` `counter` with `total`, `mine` (what the player added), `goal`, `reachedAt` (when the goal was reached, in milliseconds, or `null`) and `previous` (the total of the period before). `mine` is missing when the player is not signed in; `goal`, `reachedAt` and `previous` are missing when the counter does not have them.

#### Errors

- `HOST_DENIED`: This page does not offer shared data.
- `INVALID_ARGS`: `keys` is empty, has a wrong form or has too many names.
- `NETWORK`: The request failed.
- `RATE_LIMITED`: Too many requests in a short time.
- `SHARED_DISABLED`: The author or the platform has paused shared data.

#### Versions

- Available since 2026-10-25.

Every page that runs card scripts has it.

#### Examples

```js
sdk.shared.read('boss')
  .then(({ boss }) => sdk.debug.log(boss?.total))
  .catch((error) => sdk.debug.log('Not read:', error.code))
```

#### See also

[Declare them](#declare), [`sdk.shared.leaderboard`](#sdk.shared.leaderboard)

### `sdk.shared.vote` {#sdk.shared.vote}

#### Name

`sdk.shared.vote` - vote in a poll

#### Synopsis

```ts
sdk.shared.vote(key: string, option: string): Promise<{ mine: string }>
```

#### Description

Each player has one vote in a poll. Another call changes it.

#### Parameters

- `key` (`string`): the name of the poll.
- `option` (`string`): one of its options.

#### Return value

a Promise of an object.

- `mine`: the vote of the player.

#### Errors

- `HOST_DENIED`: This page does not offer shared data, or the player looks at an old conversation.
- `INVALID_ARGS`: An argument is not a text.
- `LIMIT_REACHED`: The player has voted 10 times in this poll today.
- `NETWORK`: The request failed.
- `NOT_DECLARED`: The card has no such poll.
- `NOT_ELIGIBLE`: The player has not played this card yet.
- `OPTION_INVALID`: The poll does not have this option.
- `RATE_LIMITED`: Too many requests in a short time.
- `SHARED_DISABLED`: The author or the platform has paused shared data.
- `UNAUTHORIZED`: The player is not signed in.

#### Limits

- 10 votes a day for each player and poll. The same option again does not count.
- 30 writes a minute for each player. Votes, counters, new share links and answers of all cards count together.

#### Versions

- Available since 2026-10-25.

Every page that runs card scripts has it.

#### Examples

```js
sdk.shared.vote('p1-4', 'north')
  .then(({ mine }) => sdk.debug.log(mine))
  .catch((error) => sdk.debug.log('Not stored:', error.code))
```

#### See also

[`sdk.shared.read`](#sdk.shared.read), [Collect answers](share.md#answers)

### `sdk.shared.add` {#sdk.shared.add}

#### Name

`sdk.shared.add` - add to a counter

#### Synopsis

```ts
sdk.shared.add(key: string, delta: number): Promise<{ total: number; mine: number; reachedAt: number | null }>
```

#### Description

When less than `delta` is left for the player or up to the goal, only that part is added.

#### Parameters

- `key` (`string`): the name of the counter.
- `delta` (`number`): a whole number from 1 to `maxStep`.

#### Return value

a Promise of an object.

- `total`: the number after the call.
- `mine`: what the player has added in this period.
- `reachedAt`: the time when the goal was reached, in milliseconds, or `null`.

#### Errors

- `HOST_DENIED`: This page does not offer shared data, or the player looks at an old conversation.
- `INVALID_ARGS`: `key` is not a text, or `delta` is not a whole number from 1 to `maxStep`.
- `LIMIT_REACHED`: Nothing was added. `error.data.reason` is `goal` when the goal is reached, or `limit` when the player has added `perMember`.
- `NETWORK`: The request failed. The number may have been added.
- `NOT_DECLARED`: The card has no such counter.
- `NOT_ELIGIBLE`: The player has not played this card yet.
- `RATE_LIMITED`: Too many requests in a short time.
- `SHARED_DISABLED`: The author or the platform has paused shared data.
- `UNAUTHORIZED`: The player is not signed in.

#### Limits

- 30 writes a minute for each player. Votes, counters, new share links and answers of all cards count together.

#### Versions

- Available since 2026-10-25.

Every page that runs card scripts has it.

#### Examples

```js
sdk.shared.add('boss', 5)
  .then(({ total, mine }) => sdk.debug.log(total, mine))
  .catch((error) => sdk.debug.log('Not added:', error.code))
```

#### See also

[`sdk.shared.leaderboard`](#sdk.shared.leaderboard), [Declare them](#declare)

### `sdk.shared.leaderboard` {#sdk.shared.leaderboard}

#### Name

`sdk.shared.leaderboard` - read the players who added the most

#### Synopsis

```ts
sdk.shared.leaderboard(key: string, options?: { limit?: number }): Promise<SharedLeaderboard>
```

#### Description

Gives the ranking of the present period. With the same number, the player who reached it first comes first.

#### Parameters

- `key` (`string`): the name of the counter.
- `options` (optional): what to read.
  - `limit`: the number of players, from 1 to 50. Without it, 10.

#### Return value

a Promise of an object.

- `items`: the players, the highest first.
- `items.rank`: the place.
- `items.name`: the public name of the player, or `null`.
- `items.value`: what the player added.
- `mine`: the place and number of this player. It is missing when the player is not signed in or added nothing.
- `mine.rank`: the place.
- `mine.value`: the number.

#### Errors

- `HOST_DENIED`: This page does not offer shared data.
- `INVALID_ARGS`: An argument has a wrong form, or `limit` is out of range.
- `NETWORK`: The request failed.
- `NOT_DECLARED`: The card has no such counter.
- `RATE_LIMITED`: Too many requests in a short time.
- `SHARED_DISABLED`: The author or the platform has paused shared data.

#### Versions

- Available since 2026-10-25.

Every page that runs card scripts has it.

#### Notes

- Players choose their names. Write them with `textContent`.

#### Examples

```js
sdk.shared.leaderboard('boss', { limit: 3 }).then(({ items }) => {
  sdk.stage.el().textContent = items.map(({ rank, name, value }) => `${rank}. ${name ?? '?'} ${value}`).join(', ')
  sdk.stage.open('content')
}).catch((error) => sdk.debug.log('Not read:', error.code))
```

#### See also

[`sdk.shared.add`](#sdk.shared.add)

## Types {#types}

```ts
interface SharedCounter {
  kind: 'counter'
  total: number
  mine?: number
  goal?: number
  reachedAt?: number | null
  previous?: number
}
```

```ts
type SharedItem = SharedPoll | SharedCounter
```

```ts
interface SharedLeaderboard {
  items: Array<{
    rank: number
    name: string | null
    value: number
  }>
  mine?: {
    rank: number
    value: number
  }
}
```

```ts
interface SharedPoll {
  kind: 'poll'
  counts: Record<string, number>
  total: number
  mine?: string | null
}
```
