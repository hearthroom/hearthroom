# 扩展包

读取对话使用了哪些扩展包、开关作者自己的 DLC，以及开关它的世界书分组。

扩展包会为卡片加上世界书、显示规则或开场白。卡片的作者可以发布 DLC，玩家可以从工坊加上其他扩展包。卡片可以用 `sdk.workshop` 配合它们。

## 依照章节打开 DLC 的内容 {#packs}

作者 DLC 的世界书可以分成几组，例如一章一组。DLC 允许时，卡片可以随着故事开关分组，AI 就不会在开头知道结局。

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
  if (role !== 'ai' || !content.includes('[第二章]')) return
  openChapter('第二章').catch((error) => sdk.debug.log('被拒绝：', error.code))
})
```

改变从下一条消息开始生效，而且只在这段对话有效。调用被拒绝时，卡片必须仍然可以玩。

## DLC 列表 {#dlc-list}

页面不会显示这些开关的结果，所以要由卡片告诉玩家改变了什么。

```js
const screen = sdk.stage.el()
const words = { gesture: '请再按一次。', login: '请先登录。', adult: '需要先确认年龄。', reply: '请等回复结束。' }
const failed = (error) => { screen.textContent = words[error.data?.reason] ?? '没有成功。' }

const draw = async () => {
  const { items, canChange } = await sdk.workshop.dlc.list()
  screen.replaceChildren()
  for (const item of items) {
    const on = item.enabled ?? item.enabledForNew
    const button = document.createElement('button')
    button.textContent = `${item.name || '扩展包'}：${on ? '开' : '关'}`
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

有显示规则的 DLC，必须重新加载卡片才能加上或移除。开关之后，页面会自动重新加载。`beforeReload` 是保存玩家目前画面的时机。

## 常见错误 {#mistakes}

- **没有 `beforeReload`。** 有显示规则的 DLC 不会开关。
- **使用旧的 `version`。** 得到 `CONFLICT` 之后，要重新读取分组，再决定一次。
- **没有检查就显示 `name`。** 玩家还需要确认年龄时，它是空的。

## 参考 {#reference}

### `sdk.workshop.list` {#sdk.workshop.list}

#### 名称

`sdk.workshop.list` — 列出使用中的扩展包

#### 语法

```ts
sdk.workshop.list(): Promise<WorkshopMetadata>
```

#### 说明

返回作者的 DLC，以及公开在工坊的玩家扩展包。不包括玩家的私人扩展包。对话开始之前，`items` 是空的，`openingSource` 是 `null`。

#### 返回值

Promise，完成时得到对象。

- `items`：使用中的扩展包。
- `items.workshopId`：扩展包的标识符。
- `items.version`：使用的版本。
- `items.kind`：作者的 DLC 是 `dlc`，玩家的扩展包是 `lorebook`。
- `items.order`：玩家排列的顺序，从 0 开始，中间可能有缺号。
- `openingSource`：这段对话的开场白来自哪里：`kind` 是 `base` 时附有卡片开场白的编号 `index`；是 `workshop` 时附有 `workshopId` 和 `openingId`。无法得知时是 `null`。

#### 错误

- `HOST_DENIED`：这个页面不提供这项功能。
- `NETWORK`：请求失败。

#### 版本

- 2026-11-16 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 调用途中玩家换了对话时，要重新读取。

#### 示例

```js
sdk.workshop.list()
  .then(({ items }) => sdk.debug.log(items.length, '个扩展包'))
  .catch((error) => sdk.debug.log('被拒绝：', error.code))
```

#### 另见

[一张卡里有多个 AI](contexts.md)、[`sdk.workshop.dlc.list`](#sdk.workshop.dlc.list)

### `sdk.workshop.dlc.list` {#sdk.workshop.dlc.list}

#### 名称

`sdk.workshop.dlc.list` — 列出作者为这张卡发布的 DLC

#### 语法

```ts
sdk.workshop.dlc.list(): Promise<WorkshopDlcList>
```

#### 说明

返回作者全部已发布的 DLC，不论是否使用中。不包括玩家的扩展包。

#### 返回值

Promise，完成时得到对象。

- `canChange`：玩家可以开关时是 `true`。没有登录时是 `false`。
- `items`：全部的 DLC。
- `items.workshopId`：DLC 的标识符。
- `items.name`：标题。`needsConfirmation` 是 `true` 时是空的。
- `items.summary`：简短的说明。`needsConfirmation` 是 `true` 时是空的。
- `items.coverUrl`：图片的网址。`needsConfirmation` 是 `true` 时是空的。
- `items.rating`：年龄分级。`needsConfirmation` 是 `true` 时是空的。
- `items.version`：版本。
- `items.kinds`：包含的内容：`lore`（世界书）、`display`（显示规则）、`opening`（开场白）。
- `items.residentChars`：每次都会送给 AI 的字符数。
- `items.enabled`：这段对话使用中时是 `true`，对话开始之前是 `null`。
- `items.enabledForNew`：新对话会使用时是 `true`。
- `items.loaded`：显示规则已经在这个页面上，或没有显示规则时，是 `true`。
- `items.defaultAttached`：卡片默认附上时是 `true`。
- `items.needsConfirmation`：玩家必须先确认年龄时是 `true`。

#### 错误

- `HOST_DENIED`：这个页面不提供这项功能。
- `NETWORK`：请求失败。
- `UNAUTHORIZED`：玩家的登录已经失效。

#### 版本

- 2026-12-24 起提供。

能运行卡片脚本的页面都有。

#### 示例

```js
sdk.workshop.dlc.list()
  .then(({ items }) => sdk.debug.log(items.filter((item) => item.enabled).length, '个使用中'))
  .catch((error) => sdk.debug.log('被拒绝：', error.code))
```

#### 另见

[`sdk.workshop.dlc.set`](#sdk.workshop.dlc.set)、[DLC 列表](#dlc-list)

### `sdk.workshop.dlc.set` {#sdk.workshop.dlc.set}

#### 名称

`sdk.workshop.dlc.set` — 开关作者的 DLC

#### 语法

```ts
sdk.workshop.dlc.set(workshopId: string, enabled: boolean, options?: WorkshopDlcSetOptions): Promise<WorkshopDlcResult>
```

#### 说明

在对话里只改变这段对话。对话开始之前，改变的是新对话的设置。

#### 参数

- `workshopId` (`string`)：来自 `sdk.workshop.dlc.list()` 的标识符。
- `enabled` (`boolean`)：`true` 是打开，`false` 是关闭。
- `options` (`WorkshopDlcSetOptions`, 可省略)：选项。
  - `beforeReload`：保存玩家目前画面的函数，可以返回 Promise。只在卡片必须重新加载时调用，最多 5 秒。

#### 返回值

Promise，完成时得到对象。

- `items`：改变之后的 DLC，和 `sdk.workshop.dlc.list()` 相同。
- `applied`：每个部分在什么时候改变。
- `applied.lore`：世界书从下一条消息改变时是 `next_send`，其他时候是 `none`。
- `applied.display`：卡片现在要重新加载时是 `reload`，其他时候是 `none`。
- `applied.opening`：开场白从下一段对话改变时是 `next_start`，其他时候是 `none`。

#### 错误

- `BUSY`：`error.data.reason` 是 `set` 表示另一个开关正在进行，是 `reply` 表示正在回复，是 `calls` 表示 `sdk.context` 的结果还没有全部收到。
- `HOST_DENIED`：`error.data.reason` 是 `reload` 表示没有 `beforeReload`、它失败了或时间太长；是 `default` 表示卡片默认附上这个 DLC，而对话还没有开始。没有原因时，表示没有这个 DLC，或这个页面不提供这项功能。
- `INVALID_ARGS`：参数的格式不对。
- `NETWORK`：无法得知结果。要重新读取列表。
- `UNAUTHORIZED`：`error.data.reason` 是 `gesture` 表示不是在点击时调用，是 `login` 表示玩家没有登录，是 `adult` 表示玩家没有确认年龄。

#### 版本

- 2026-12-24 起提供。

能运行卡片脚本的页面都有。

#### 注意

- `NETWORK` 以外的错误，都表示没有任何改变。
- 开关不扣积分。

#### 示例

```js
sdk.workshop.dlc.list().then(({ items }) => {
  const [first] = items
  if (!first) return
  const button = document.createElement('button')
  button.textContent = `打开${first.name}`
  button.onclick = () => sdk.workshop.dlc.set(first.workshopId, true, { beforeReload: () => sdk.save.set('screen', 'map') })
    .catch((error) => sdk.debug.log('被拒绝：', error.code, error.data?.reason))
  sdk.stage.el().append(button)
  sdk.stage.open('content')
}).catch((error) => sdk.debug.log('被拒绝：', error.code))
```

#### 另见

[`sdk.workshop.dlc.list`](#sdk.workshop.dlc.list)、[存档与缓存](saves.md)

### `sdk.workshop.packs.get` {#sdk.workshop.packs.get}

#### 名称

`sdk.workshop.packs.get` — 读取使用中 DLC 的分组

#### 语法

```ts
sdk.workshop.packs.get(): Promise<WorkshopPacks>
```

#### 说明

返回分组，不包括条目的文字。

#### 返回值

Promise，完成时得到对象。

- `version`：分组的状态，用于 `sdk.workshop.packs.apply`。
- `items`：使用中而且有分组的 DLC。
- `items.workshopId`：DLC 的标识符。
- `items.canSwitch`：DLC 的作者允许卡片开关分组时是 `true`。
- `items.packs`：分组。
- `items.packs.id`：分组的标识符。
- `items.packs.name`：标题。
- `items.packs.description`：简短的说明，可能没有。
- `items.packs.enabled`：分组在这段对话打开时是 `true`。
- `items.packs.defaultEnabled`：分组在新对话打开时是 `true`。
- `items.packs.residentChars`：每次都会送给 AI 的字符数。

#### 错误

- `HOST_DENIED`：这个页面不提供这项功能，或对话还没有开始。
- `NETWORK`：请求失败。

#### 版本

- 2026-11-20 起提供。

能运行卡片脚本的页面都有。

#### 示例

```js
sdk.workshop.packs.get()
  .then(({ items }) => sdk.debug.log(items.flatMap(({ packs }) => packs.map((pack) => pack.name))))
  .catch((error) => sdk.debug.log('被拒绝：', error.code))
```

#### 另见

[`sdk.workshop.packs.apply`](#sdk.workshop.packs.apply)、[依照章节打开 DLC 的内容](#packs)

### `sdk.workshop.packs.apply` {#sdk.workshop.packs.apply}

#### 名称

`sdk.workshop.packs.apply` — 开关分组

#### 语法

```ts
sdk.workshop.packs.apply(version: string, changes: WorkshopPackChange[]): Promise<WorkshopPacks>
```

#### 说明

全部的改变一起完成，或全部不完成。从下一条消息开始生效，只在这段对话有效。

#### 参数

- `version` (`string`)：上一次 `sdk.workshop.packs.get()` 或 `sdk.workshop.packs.apply()` 的 `version`。
- `changes` (`WorkshopPackChange[]`)：数组，每个分组一个对象。不得有以下三项以外的字段。
  - `workshopId`：DLC 的标识符。
  - `packId`：分组的标识符。
  - `enabled`：`true` 是打开，`false` 是关闭。

#### 返回值

Promise，完成时得到新的状态，和 `sdk.workshop.packs.get()` 相同。

- `version`：新的状态。
- `items`：使用中而且有分组的 DLC。
- `items.workshopId`：DLC 的标识符。
- `items.canSwitch`：卡片可以开关分组时是 `true`。
- `items.packs`：分组。

#### 错误

- `CONFLICT`：分组在 `version` 之后已经改变。要重新读取。
- `HOST_DENIED`：这个页面不提供这项功能、对话还没有开始，或 DLC 不允许。
- `INVALID_ARGS`：参数的格式不对，或改变太多。
- `NETWORK`：无法得知结果。要重新读取分组。

#### 限制

- 一次 1 到 10000 项改变。

#### 版本

- 2026-11-20 起提供。

能运行卡片脚本的页面都有。

#### 示例

```js
sdk.workshop.packs.get().then(({ version, items }) => {
  const dlc = items.find((item) => item.canSwitch && item.packs.length)
  if (!dlc) return
  return sdk.workshop.packs.apply(version, [{ workshopId: dlc.workshopId, packId: dlc.packs[0].id, enabled: false }])
}).catch((error) => sdk.debug.log('被拒绝：', error.code))
```

#### 另见

[`sdk.workshop.packs.get`](#sdk.workshop.packs.get)、[依照章节打开 DLC 的内容](#packs)

## 类型 {#types}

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
