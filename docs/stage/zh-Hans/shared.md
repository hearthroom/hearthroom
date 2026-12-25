# 投票、计数与排行

一张卡的全部玩家共享的数字，例如投票、共同的目标或排行榜。

[`sdk.save`](saves.md) 的数值属于一位玩家。`sdk.shared` 处理全部玩家合计的数字：投票，或附有排行榜的计数器。

## 声明 {#declare}

`rules.json` 的 `sharedState` 列出每一个投票和计数器：

```json
{
  "sharedState": {
    "polls": { "p1-4": { "options": ["north", "south"], "share": true } },
    "counters": { "boss": { "goal": 100000, "maxStep": 50, "perMember": 500, "period": "week" } }
  }
}
```

| 字段 | 说明 |
|---|---|
| `options` | 2 到 12 个选项 |
| `share` | `true` 时，这个投票也可以用在[分享链接](share.md#answers) |
| `goal` | 计数器到这个数字为止，可以省略 |
| `maxStep` | 一次调用最多加多少，1 到 1000 |
| `perMember` | 一位玩家在一个周期内最多加多少 |
| `period` | `none`、`day` 或 `week`。每个周期重新计算，以 UTC+8 的时间为准 |

一张卡最多 16 个投票和 16 个计数器。名称和选项有 1 到 64 个字符，可以使用英文字母、数字、`.`、`_` 和 `-`，第一个必须是字母或数字。

## 投票与共同的目标 {#example}

```js
const stage = sdk.stage.el()
const draw = async () => {
  const { 'p1-4': poll, boss } = await sdk.shared.read(['p1-4', 'boss'])
  stage.textContent = `北 ${poll?.counts.north ?? 0}，南 ${poll?.counts.south ?? 0}。伤害：${boss?.total ?? 0}`
  const button = (label, act) => {
    const b = document.createElement('button')
    b.textContent = label
    b.onclick = () => act().then(draw).catch(failed)
    stage.append(b)
  }
  button('往北走', () => sdk.shared.vote('p1-4', 'north'))
  button('攻击巨龙', () => sdk.shared.add('boss', 5))
}
const failed = (error) => {
  const words = { UNAUTHORIZED: '登录后才能参加。', LIMIT_REACHED: '目前能做的都做完了。', NOT_ELIGIBLE: '请先玩一下。' }
  stage.textContent = words[error.code] ?? '没有成功。'
  sdk.debug.log('没有完成：', error.code)
}
draw().catch(failed)
sdk.stage.open('content')
```

- 每个人都可以读取。写入时，玩家必须已经登录，并且和这张卡开始过对话。
- 其他人改变数字时，页面不会通知。需要时再读取一次，最多每 10 秒一次。
- AI 看不到这些数字。需要让 AI 知道时，要发送消息。
- 作者可以用草稿测试全部的功能。这些数字和玩家的分开计算。

## 常见错误 {#mistakes}

- **每次点击都加一次。** 要累积点击，再一次加上，最多 `maxStep`。
- **用计数器保留一位玩家的进度。** 要使用 `sdk.save`。
- **读取没有声明的 key。** `sdk.shared.read` 会略过它，不会出错。

## 参考 {#reference}

### `sdk.shared.read` {#sdk.shared.read}

#### 名称

`sdk.shared.read` — 读取投票和计数器

#### 语法

```ts
sdk.shared.read(keys: string | string[]): Promise<Record<string, SharedItem>>
```

#### 说明

返回目前的数字。

#### 参数

- `keys` (`string | string[]`)：一个名称，或有 1 到 16 个名称的数组。

#### 返回值

Promise，完成时得到对象，每个已声明的名称各有一项。`kind` 是 `poll` 时，有 `counts`（各选项的票数）、`total` 和 `mine`（这位玩家的票）。`kind` 是 `counter` 时，有 `total`、`mine`（这位玩家加了多少）、`goal`、`reachedAt`（达成目标的时间，毫秒，或 `null`）和 `previous`（上一个周期的合计）。玩家没有登录时没有 `mine`；计数器没有设置时，没有 `goal`、`reachedAt` 和 `previous`。

#### 错误

- `HOST_DENIED`：这个页面不提供共享数据。
- `INVALID_ARGS`：`keys` 是空的、格式不对或名称太多。
- `NETWORK`：请求失败。
- `RATE_LIMITED`：短时间内请求太多次。
- `SHARED_DISABLED`：作者或平台暂停了共享数据。

#### 版本

- 2026-10-25 起提供。

能运行卡片脚本的页面都有。

#### 示例

```js
sdk.shared.read('boss')
  .then(({ boss }) => sdk.debug.log(boss?.total))
  .catch((error) => sdk.debug.log('没有读到：', error.code))
```

#### 另见

[声明](#declare)、[`sdk.shared.leaderboard`](#sdk.shared.leaderboard)

### `sdk.shared.vote` {#sdk.shared.vote}

#### 名称

`sdk.shared.vote` — 投票

#### 语法

```ts
sdk.shared.vote(key: string, option: string): Promise<{ mine: string }>
```

#### 说明

每位玩家在一个投票里有一票。再调用一次会改变选择。

#### 参数

- `key` (`string`)：投票的名称。
- `option` (`string`)：其中一个选项。

#### 返回值

Promise，完成时得到对象。

- `mine`：这位玩家的票。

#### 错误

- `HOST_DENIED`：这个页面不提供共享数据，或玩家正在阅读旧的对话。
- `INVALID_ARGS`：参数不是字符串。
- `LIMIT_REACHED`：玩家今天在这个投票里已经投了 10 次。
- `NETWORK`：请求失败。
- `NOT_DECLARED`：卡片没有这个投票。
- `NOT_ELIGIBLE`：玩家还没有玩过这张卡。
- `OPTION_INVALID`：投票没有这个选项。
- `RATE_LIMITED`：短时间内请求太多次。
- `SHARED_DISABLED`：作者或平台暂停了共享数据。
- `UNAUTHORIZED`：玩家没有登录。

#### 限制

- 每位玩家在每个投票里，每天最多 10 次。选择相同的选项不计算。
- 每位玩家每分钟最多写入 30 次。全部卡片的投票、计数、新分享链接和回答合并计算。

#### 版本

- 2026-10-25 起提供。

能运行卡片脚本的页面都有。

#### 示例

```js
sdk.shared.vote('p1-4', 'north')
  .then(({ mine }) => sdk.debug.log(mine))
  .catch((error) => sdk.debug.log('保存失败：', error.code))
```

#### 另见

[`sdk.shared.read`](#sdk.shared.read)、[收集回答](share.md#answers)

### `sdk.shared.add` {#sdk.shared.add}

#### 名称

`sdk.shared.add` — 增加计数器

#### 语法

```ts
sdk.shared.add(key: string, delta: number): Promise<{ total: number; mine: number; reachedAt: number | null }>
```

#### 说明

玩家剩下的额度或离目标的差距少于 `delta` 时，只会加上剩下的部分。

#### 参数

- `key` (`string`)：计数器的名称。
- `delta` (`number`)：1 到 `maxStep` 的整数。

#### 返回值

Promise，完成时得到对象。

- `total`：调用之后的合计。
- `mine`：这位玩家在这个周期内加了多少。
- `reachedAt`：达成目标的时间，毫秒，或 `null`。

#### 错误

- `HOST_DENIED`：这个页面不提供共享数据，或玩家正在阅读旧的对话。
- `INVALID_ARGS`：`key` 不是字符串，或 `delta` 不是 1 到 `maxStep` 的整数。
- `LIMIT_REACHED`：没有加上任何数字。`error.data.reason` 是 `goal` 表示已经达成目标，是 `limit` 表示玩家已经加到 `perMember`。
- `NETWORK`：请求失败。数字可能已经加上。
- `NOT_DECLARED`：卡片没有这个计数器。
- `NOT_ELIGIBLE`：玩家还没有玩过这张卡。
- `RATE_LIMITED`：短时间内请求太多次。
- `SHARED_DISABLED`：作者或平台暂停了共享数据。
- `UNAUTHORIZED`：玩家没有登录。

#### 限制

- 每位玩家每分钟最多写入 30 次。全部卡片的投票、计数、新分享链接和回答合并计算。

#### 版本

- 2026-10-25 起提供。

能运行卡片脚本的页面都有。

#### 示例

```js
sdk.shared.add('boss', 5)
  .then(({ total, mine }) => sdk.debug.log(total, mine))
  .catch((error) => sdk.debug.log('没有加上：', error.code))
```

#### 另见

[`sdk.shared.leaderboard`](#sdk.shared.leaderboard)、[声明](#declare)

### `sdk.shared.leaderboard` {#sdk.shared.leaderboard}

#### 名称

`sdk.shared.leaderboard` — 读取加了最多的玩家

#### 语法

```ts
sdk.shared.leaderboard(key: string, options?: { limit?: number }): Promise<SharedLeaderboard>
```

#### 说明

返回这个周期的排行。数字相同时，先到达的玩家在前。

#### 参数

- `key` (`string`)：计数器的名称。
- `options` (可省略)：读取什么。
  - `limit`：几位玩家，1 到 50。省略时是 10。

#### 返回值

Promise，完成时得到对象。

- `items`：玩家，数字最高的在前。
- `items.rank`：名次。
- `items.name`：玩家的公开名称，或 `null`。
- `items.value`：这位玩家加了多少。
- `mine`：目前玩家的名次和数字。玩家没有登录或没有加过时没有这个字段。
- `mine.rank`：名次。
- `mine.value`：数字。

#### 错误

- `HOST_DENIED`：这个页面不提供共享数据。
- `INVALID_ARGS`：参数的格式不对，或 `limit` 超出范围。
- `NETWORK`：请求失败。
- `NOT_DECLARED`：卡片没有这个计数器。
- `RATE_LIMITED`：短时间内请求太多次。
- `SHARED_DISABLED`：作者或平台暂停了共享数据。

#### 版本

- 2026-10-25 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 名称由玩家决定，要用 `textContent` 写到页面上。

#### 示例

```js
sdk.shared.leaderboard('boss', { limit: 3 }).then(({ items }) => {
  sdk.stage.el().textContent = items.map(({ rank, name, value }) => `${rank}. ${name ?? '？'} ${value}`).join('、')
  sdk.stage.open('content')
}).catch((error) => sdk.debug.log('没有读到：', error.code))
```

#### 另见

[`sdk.shared.add`](#sdk.shared.add)

## 类型 {#types}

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
