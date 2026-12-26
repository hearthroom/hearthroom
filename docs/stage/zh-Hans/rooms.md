# 多人房间

用 sdk.room 让两位玩家开房、加入和传讯，再加入私密资料、主控交接与房间 AI。

在沙箱卡的脚本中先读 `sdk.capabilities().rooms`。只有呼叫 `create` 或 `join` 才会连线，每个页面一次只能加入一间房。以下用 `room` 代表 `sdk.room`。

**目前限制**　网站上的试玩卡不能开房，CLI 本机多人预览仍可模拟开房。房间不支援存档或串流显示 AI 回复。旧版页面不支援房间时，操作会回 `NOT_SUPPORTED`。

## 先让两个人打招呼 {#example}

还没有沙箱游戏卡时，先用 [Hearthroom CLI](https://cli.hearthroom.club) 执行 `hearthroom game init my-game --engine dom`。在卡片的 `rules.json` 找到 `game-launch`，用下方程式替换 `replace` 中的脚本内容，保留 `<script type="module">` 标签并按 JSON 格式跳脱换行与引号。在卡片目录执行 `hearthroom game preview . --players 2`，开启并排预览。这个范例只用消息，不会呼叫 AI。只贴脚本无法在网站开房，还需要[房间宣告](#funding)。

1. 第一位按 **Create**，把画面上的十码房号告诉第二位。
2. 第二位输入房号，按 **Join**。两边都会显示 `2/2`。若已有邀请或可重连的房间，这个范例会优先加入它，忽略输入的房号。
3. 第二位按 **Wave**，第一位就会看到对方的名字和 `Hello!`。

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

## 现成组件与示范卡 {#components}

组件上架后，在卡片目录执行需要的安装指令。

- [multiplayer-seats](https://github.com/hearthroom/components-community/tree/main/components/multiplayer-seats) 分配座位，让玩家切换入座与旁观。
  ```sh
  hearthroom component add community/multiplayer-seats
  ```

- [multiplayer-turns](https://github.com/hearthroom/components-community/tree/main/components/multiplayer-turns) 安排轮流或同时作答，处理倒数和逾时。
  ```sh
  hearthroom component add community/multiplayer-turns
  ```

- [multiplayer-chat](https://github.com/hearthroom/components-community/tree/main/components/multiplayer-chat) 整理聊天纪录，重连后补回漏掉的消息。
  ```sh
  hearthroom component add community/multiplayer-chat
  ```

- [multiplayer-lobby](https://github.com/hearthroom/components-community/tree/main/components/multiplayer-lobby) 显示等待室、连线状态和再来一局的操作。
  ```sh
  hearthroom component add community/multiplayer-lobby
  ```

- [〈多一副碗筷〉](https://github.com/hearthroom/components-community/tree/main/cards/extra-bowl) 示范如何让大家和共同 AI 一起聊天。
- [《狼人杀大乱斗》](https://github.com/hearthroom/components-community/tree/main/cards/wolf6) 示范座位、回合和玩家私下向军师提问。连线版即将上架。

## 开房、邀请与成员 {#members}

在玩家点击时直接呼叫 `room.create({ capacity: 6 })`、`room.join({ code })` 或 `room.open('invite')`。从邀请连结进来或重新整理时，若 `room.pending()` 有值，直接呼叫 `room.join()`。进房时可能重新载入，请先注册事件，并从目前状态重画。

房主管理成员。主控者负责推进玩法，两者可以是不同玩家。房号只含大写英文字母与数字 2 到 9，不含 I、O。成员代号只在这间房使用。

| 名称 | 说明 |
|---|---|
| `room.create` | `create({ capacity, spectators, lead })` 开房并返回房间资讯。只需指定玩家人数上限 `capacity`，旁观名额预设为 0。 |
| `room.join` | `join({ code, spectator: true })` 以旁观者加入。省略 `spectator` 即为玩家。返回房间资讯。 |
| `room.pending` | `pending()` 返回 `invite`、`rejoin` 或 `null`。 |
| `room.info` | `info()` 返回房号 `code`、自己的代号 `self`、房主代号 `host` 等。未进房时为 `null`。 |
| `room.connection` | `connection()` 返回 `online`、`reconnecting`、`replaced` 或 `closed`。只在 `online` 时送出操作。 |
| `room.members` | `members()` 读取成员的 `id`、`name`、`spectator` 等。无权查看在线状态时 `presence` 是 `null`。 |
| `room.link` | `link()` 取得邀请网址。 |
| `room.open` | `open('members')` 开成员清单，`open('member', id)` 开启可检举该成员的面板。另有 `invite` 和 `payment`。都要由点击触发。 |
| `room.spectate` | `spectate(true)` 改为旁观，`false` 改回玩家，须有空位。 |
| `room.update` | 房主用 `update({ locked: true })` 锁房，也可调整名额。只有主控者能改 `presence` 为 `lead` 或 `everyone`。 |
| `room.remove` | 房主用 `remove(id)` 移出成员。 |
| `room.leave` | `leave()` 只让自己离房。 |
| `room.end` | 房主用 `end()` 结束房间。 |
| `room.next` | 房主先用 `next()` 开下一间，其他人再用 `next()` 跟进。返回新房资讯。 |
| `room.now` | `now()` 返回校正后的毫秒时间，适合倒数。 |
| `room:change` | 收到 `{ info, members, connection }` 后更新画面。 |
| `room:end` | `reason` 是 `ended`、`left`、`removed`、`expired`、`next` 或 `withdrawn`。若有 `next` 字段，值是下一间的房号。 |

## 传讯与补读 {#messages}

玩家输入的文字放在 `text`，由平台检查。玩法指令放在 `data`，例如 `await room.send({ data: { ready: true }, to: 'lead' })`。`to` 预设为 `'everyone'`，也可指定 `'lead'` 或成员代号数组。旁观者只能传给主控者。

| 名称 | 说明 |
|---|---|
| `room.send` | `send({ text: 'Hi' })` 返回 `{ seq }`。设 `keep: false` 的消息不保留，`seq` 为 `null`。 |
| `room:message` | 从 `msg.from`、`msg.name`、`msg.text`、`msg.data` 读取寄件人与内容。以非空的 `seq` 去重。 |
| `room.messages` | `messages({ after, limit: 200 })` 依序返回自己能读的 `items`。`more` 为真时，以最后的 `seq` 当下一页的 `after`。 |
| `room.forward` | 主控者用 `forward(seq, to)` 原样转寄送给主控者的消息，保留原寄件人。 |

## 同步资料与私密读取 {#data}

预设由主控者写入，全员可读。只给某人看的值，第一次写入就要指定 `readers: [id]`。`'lead'` 代表目前的主控者，交接后新主控者会读到那份资料。收回读权不能抹掉对方先前看过的内容。

主控者可用一次 `write` 同时更新公开进度和个人提示。`id` 要取自 `room.members()`。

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

| 名称 | 说明 |
|---|---|
| `room.data.get` | `get(key)` 读本机同步的值，无法读取时为 `undefined`。 |
| `room.data.keys` | `keys()` 列出自己能读的键。 |
| `room.data.version` | `version(key)` 返回版本字串或 `null`，只能比对是否相同。 |
| `room.data.set` | `set(key, value, options)` 返回 `{ version }`。`readers` 和 `writers` 可设为 `'everyone'`、`'lead'` 或代号数组。 |
| `room.data.remove` | `remove(key, { ifVersion })` 删除指定版本的值。 |
| `room.data.write` | `write(changes)` 全部成功才写入。版本不符会回 `OUTDATED`，请重读最新值再决定如何修改。 |
| `room:data` | 收到 `{ key, version, value, removed }`。删除或失去读权时依 `removed` 移除画面内容。 |

## 主控交接 {#lead}

开房时 `lead: 'auto'` 会自动交接。主控者离线或切到背景超过 `leadSeconds`（预设 10 秒）就可能换人。新主控者先重读资料和消息，再继续游戏。

| 名称 | 说明 |
|---|---|
| `room.lead.get` | `get()` 返回 `{ id, self, term }`。`self` 为真时才执行主控逻辑，`term` 用来识别这一任。 |
| `room.lead.pass` | 主控者用 `pass(id)` 交给另一位玩家。 |
| `room.lead.release` | `release()` 主动放下主控权。 |
| `room.lead.claim` | 手动模式 `lead: 'manual'` 下，符合接手条件的玩家可在前景呼叫 `claim()`。若回 `CONFLICT`，重读 `get()`。 |
| `room:lead` | 交接时收到 `{ id, self, term }`。失去主控权就停止推进玩法。 |

## 宣告付款方式与 AI {#funding}

网站以卡片宣告判断能否开房。请在 `card.json` 加入非空的 `roomFunding.modes`，或宣告个人提问用的 AI。`capacity` 在呼叫 `create` 时指定。以下是合并到既有文件的字段。

**只传消息**　开头的范例在本机不需要宣告。若要在网站开房，可在 `card.json` 加入 `"roomFunding": { "modes": ["split"] }`。这只宣告可用的付款方式，传送打招呼的消息不会呼叫 AI 或扣点。

**共同 AI**　将这段加入 `card.json`，再把 `"room": { "role": "shared" }` 加入共同 AI 的配置文件，例如 `contexts/table_chat.json`。

```json
{
  "roomFunding": {
    "modes": ["host", "split"],
    "spendingShown": "after_room",
    "freeFallback": "custom"
  }
}
```

- `host` 由一人全付，`split` 由参与分摊的人平均支付。宣告两种就能让玩家选择。房主、主控者和付款人可以是不同人。玩家点击时用 `room.open('payment')` 开启付款面板。
- `after_room` 在结束后才显示明细。若逐则花费不会透露游戏资讯，可用 `each_call`。有座位安排时可设 `seated: true`。`freeFallback: "custom"` 表示由卡片处理没有共同 AI 的玩法。

**本人提问**　例如在 `contexts/advisor.json` 加入下列字段，省略 `include`。只有提问者支付并收到答案。

```json
{
  "room": { "role": "personal", "optional": true },
  "history": "none"
}
```

## 呼叫 AI 与重试 {#ai}

进房和收到 `room:ai` 时分别检查 `sdk.capabilities().roomAi` 和 `sdk.capabilities().roomAsk`。即使没有人全付或分摊，仍可能开放本人提问。直接读取 `roomAsk`，未开放时为 `false`，不会列在键名中。同一间房里每人的资格可能不同。

| 名称 | 说明 |
|---|---|
| `room.ai.status` | `status()` 为 `ready` 时可呼叫共同 AI。其余状态为 `needs_payer`、`payer_short`、`card_unavailable`、`off`。 |
| `room.ai.run` | 只有主控者能呼叫，例如 `await room.ai.run('table_chat', {}, { step: 'round1:opening', to: 'everyone' })`。主控者及 `to` 的收件人能读回复。完成后收到的消息有 `ai` 字段，`from` 为 `null`。 |
| `room.ai.paying` | `paying()` 只表示自己目前是否为共同 AI 付款。 |
| `room.ai.running` | `running()` 列出自己能看的进行中共同呼叫，不含本人提问。 |
| `room.ai.ask` | 由本人在点击时呼叫 `await room.ai.ask('advisor', {}, { step: 'day1:hint1' })`，不传 `to`。答案不进房间消息。每人同时只能问一题。 |
| `room:ai` | 重新读取能力、`status()`、`paying()` 和 `running()`。 |

**同一题用同一个 `step`**。把局次与步骤写进去。重连或换主控后，以原本的 AI、`instance`、`source`、`step` 和 `retry` 取回同一次结果，不重扣。改了变数仍可能拿到原答，此时 `sameInput` 为 `false`。新问题用新的 `step`。

先看返回的 `status` 和 `text`。`failed` 不扣点，用原参数再试。`needsRetry` 为真时，若玩家想要另一个答案，请在新的点击中传新的 `retry` 字串。共同 AI 也能用 `room.send({ redo: { context, step } })` 请求重答，由主控者以该消息的 `seq` 作为 `retry`。

## 上限与错误 {#limits}

| 名称 | 说明 |
|---|---|
| `room.limits` | `limits()` 读取目前上限。文字频率、重复次数和外部连结限制会更新，收到 `room:change` 后重读。 |

| 项目 | 上限 |
|---|---|
| 玩家、旁观者 | 玩家 1–32，另有 0–32 位旁观者 |
| 每则消息 | 文字 2000 字符，文字与资料合计 16 KiB |
| 消息纪录 | 2000 则或 2 MiB，先到者为准。每次读取 1–200 则 |
| 资料 | 256 个键，每值 256 KiB，合计 1 MiB，嵌套 64 层。每次写 64 个变更 |
| 键名 | 1–64 个英数字、点、底线或连字号，以英数字开头 |
| 每秒操作额度 | 一般成员 20，突发 60。主控者 60，突发 180 |
| AI 识别字串 | `step` 1–128 字符，`retry` 1–64 字符 |

用 `catch` 读 `error.code`。`UNAUTHORIZED` 时请让玩家重新点击，`RATE_LIMITED` 时依 `error.data.retryAfterMs` 等待。

| 名称 | 说明 |
|---|---|
| `ROOM_UNAVAILABLE` | 房间已结束或无法进入。若有 `error.data.next`，可加入下一间。 |
| `ROOM_FULL` | 所选身分没有空位。 |
| `VERSION_MISMATCH` | 页面与房间版本不同，请从邀请连结重新进入。 |
| `NOT_IN_ROOM` | 尚未进房或已离开。 |
| `NOT_ALLOWED` | 目前的身分或读写权限不允许这次操作。 |
| `CONTENT_BLOCKED` | 文字没有送给其他人。保留输入让玩家修改。 |
| `AI_UNAVAILABLE` | 查看 `error.data.status`。本人提问遇到 `payer_short` 时，提问者积分不足。 |
