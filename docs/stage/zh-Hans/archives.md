# 对话存档

列出、打开、复制和开始这张卡片的对话，例如用于卡片自己的读档画面。

玩家和一张卡片可以有几段对话，页面上称为存档。`sdk.archive` 让卡片在自己的画面显示它们。卡片自己保留的数值是另一件事，使用 [`sdk.save`](saves.md)。

## 读档画面 {#load-screen}

```js
const screen = sdk.stage.el()
const failed = (error) => {
  screen.textContent = error.code === 'LIMIT_REACHED' ? '存档已满，请先删除一段故事。' : '没有成功。'
}
const draw = async () => {
  const { items, count, limit } = await sdk.archive.list()
  screen.replaceChildren(`故事：${count}／${limit}`)
  for (const item of items) {
    const button = document.createElement('button')
    button.textContent = (item.title || item.lastMessage || '未命名') + (item.isCurrent ? '（目前）' : '')
    button.disabled = item.isCurrent
    button.onclick = () => sdk.archive.open(item.id).catch(failed)
    screen.append(button)
  }
  const fresh = document.createElement('button')
  fresh.textContent = '新的故事'
  fresh.onclick = () => sdk.archive.start(0).catch(failed)
  screen.append(fresh)
}
draw().catch(failed)
sdk.stage.open('content')
```

换对话之后页面不会重新加载。参见[这时发生的事](lifecycle.md#order)。

## 由谁确认 {#confirm}

在玩家点击时调用，会直接运行。需要确认时，卡片必须用自己的文字询问玩家，尤其是在 `sdk.archive.remove` 之前。其他时候调用，页面会先询问玩家。

## 常见错误 {#mistakes}

- **在 `await` 之后才调用。** 要先读取列表，再于点击时直接调用会改变内容的方法。
- **没有询问就删除。** 删除的对话无法恢复。
- **把 `sdk.archive.save` 当成 `sdk.save.set`。** 前者复制对话，后者保留数值。

## 参考 {#reference}

### `sdk.archive.list` {#sdk.archive.list}

#### 名称

`sdk.archive.list` — 列出这张卡片的对话

#### 语法

```ts
sdk.archive.list(): Promise<{ items: ArchiveItem[]; count: number; limit: number }>
```

#### 说明

包括目前打开的对话。不需要玩家点击。

#### 返回值

Promise，完成时得到对象。

- `items`：全部的对话。
- `items.id`：对话的标识符，用于其他调用。
- `items.title`：玩家取的标题，可能是空的。
- `items.isCurrent`：目前打开的对话是 `true`。
- `items.messageCount`：消息的数量。
- `items.lastMessage`：最后一条消息的开头。
- `items.createTime`：开始的时间，是文字。
- `items.lastUpdateTime`：最后一条消息的时间，是文字。
- `count`：对话的数量。
- `limit`：最多几段。每张卡 20 段，目前的对话也计算在内。

#### 错误

- `BUSY`：调用途中玩家换了对话。
- `HOST_DENIED`：这个页面没有对话存档。
- `INVALID_ARGS`：平台拒绝了请求。
- `NETWORK`：请求失败。

#### 版本

- 2026-10-08 起提供。

能运行卡片脚本的页面都有。

#### 示例

```js
sdk.archive.list()
  .then(({ count, limit }) => sdk.debug.log(count, '／', limit))
  .catch((error) => sdk.debug.log('被拒绝：', error.code))
```

#### 另见

[`sdk.archive.open`](#sdk.archive.open)、[读档画面](#load-screen)

### `sdk.archive.open` {#sdk.archive.open}

#### 名称

`sdk.archive.open` — 打开另一段对话

#### 语法

```ts
sdk.archive.open(id: string): Promise<void>
```

#### 说明

目前的对话仍然留在列表里。`id` 就是目前的对话时，不会有任何改变。

#### 参数

- `id` (`string`)：来自 `sdk.archive.list()` 的 `id`。

#### 返回值

Promise，在页面换到那段对话时完成。这时消息可能还在加载。

#### 错误

- `BUSY`：正在回复，或另一个存档动作还没有结束。
- `HOST_DENIED`：这个页面没有对话存档。
- `INVALID_ARGS`：`id` 是空的、不是字符串，或没有这段对话。
- `NETWORK`：请求失败。
- `RATE_LIMITED`：短时间内改变太多次。
- `UNAUTHORIZED`：不是在点击时调用，而且玩家没有同意。

#### 限制

- 60 秒内最多 10 次，`sdk.archive` 全部会改变内容的方法合并计算。平台拒绝的变更也计入。

#### 版本

- 2026-10-08 起提供。

能运行卡片脚本的页面都有。

#### 示例

```js
sdk.archive.list().then(({ items }) => {
  const other = items.find((item) => !item.isCurrent)
  if (!other) return
  const button = document.createElement('button')
  button.textContent = '到另一段故事'
  button.onclick = () => sdk.archive.open(other.id).catch((error) => sdk.debug.log('被拒绝：', error.code))
  sdk.stage.el().append(button)
  sdk.stage.open('content')
}).catch((error) => sdk.debug.log('被拒绝：', error.code))
```

#### 另见

[`conversation:switch`](lifecycle.md#conversation:switch)、[`sdk.archive.list`](#sdk.archive.list)

### `sdk.archive.save` {#sdk.archive.save}

#### 名称

`sdk.archive.save` — 保留对话现在的样子

#### 语法

```ts
sdk.archive.save(title?: string): Promise<{ id: string; current: string }>
```

#### 说明

到目前为止的对话会以这个标题留在列表里，玩家在它的副本里继续。

#### 参数

- `title` (`string`, 可省略)：保留下来的对话的标题，最多 100 个字符。省略时不改变标题。

#### 返回值

Promise，完成时得到对象。

- `id`：保留下来的对话。
- `current`：玩家继续使用的副本。

#### 错误

- `BUSY`：正在回复，或另一个存档动作还没有结束。
- `HOST_DENIED`：这个页面没有对话存档，或对话还没有开始。
- `INVALID_ARGS`：`title` 不是字符串、超过 100 个字符，或平台拒绝了请求。
- `LIMIT_REACHED`：存档已满。`error.data` 有 `count` 和 `limit`。
- `NETWORK`：请求失败。
- `RATE_LIMITED`：短时间内改变太多次。
- `UNAUTHORIZED`：不是在点击时调用，而且玩家没有同意。

#### 限制

- 60 秒内最多 10 次，`sdk.archive` 全部会改变内容的方法合并计算。平台拒绝的变更也计入。

#### 版本

- 2026-10-08 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 玩家已经换到副本，所以会发出 `conversation:switch`。
- 只有标题没有写入时，调用仍然成功。

#### 示例

```js
const button = document.createElement('button')
button.textContent = '决斗前先存档'
button.onclick = () => sdk.archive.save('决斗之前').catch((error) => sdk.debug.log('被拒绝：', error.code))
sdk.stage.el().append(button)
sdk.stage.open('content')
```

#### 另见

[`sdk.archive.fork`](#sdk.archive.fork)、[`sdk.archive.rename`](#sdk.archive.rename)

### `sdk.archive.fork` {#sdk.archive.fork}

#### 名称

`sdk.archive.fork` — 从较早的消息开始一份副本

#### 语法

```ts
sdk.archive.fork(messageId: string): Promise<{ id: string }>
```

#### 说明

玩家在副本里继续。到目前为止的对话保持不变。

#### 参数

- `messageId` (`string`)：副本最后一条消息的 `serverId`。

#### 返回值

Promise，完成时得到对象。

- `id`：副本。

#### 错误

- `BUSY`：正在回复，或另一个存档动作还没有结束。
- `HOST_DENIED`：这个页面没有对话存档，或对话还没有开始。
- `INVALID_ARGS`：`messageId` 是空的、不是字符串，或这条消息不在页面上、还没有保存。
- `LIMIT_REACHED`：存档已满。`error.data` 有 `count` 和 `limit`。
- `NETWORK`：请求失败。
- `RATE_LIMITED`：短时间内改变太多次。
- `UNAUTHORIZED`：不是在点击时调用，而且玩家没有同意。

#### 限制

- 60 秒内最多 10 次，`sdk.archive` 全部会改变内容的方法合并计算。平台拒绝的变更也计入。

#### 版本

- 2026-10-08 起提供。

能运行卡片脚本的页面都有。

#### 示例

```js
sdk.on('message:mount', ({ role, serverId }) => {
  const body = document.querySelector('[data-chat="message-body"]')
  if (role !== 'ai' || !serverId || !body) return
  const button = document.createElement('button')
  button.textContent = '从这里继续'
  button.onclick = () => sdk.archive.fork(serverId).catch((error) => sdk.debug.log('被拒绝：', error.code))
  body.append(button)
})
```

#### 另见

[`sdk.archive.save`](#sdk.archive.save)、[`message:mount`](messages.md#message:mount)

### `sdk.archive.start` {#sdk.archive.start}

#### 名称

`sdk.archive.start` — 开始一段新的对话

#### 语法

```ts
sdk.archive.start(opening?: number): Promise<{ id: string }>
```

#### 说明

目前的对话仍然留在列表里。不会发送消息，也不扣积分。

#### 参数

- `opening` (`number`, 可省略)：开场白的编号：`0` 是主要的开场白，`1` 以上是其他开场白。省略时使用主要的开场白；还没有任何对话时，使用玩家选择的开场白。

#### 返回值

Promise，完成时得到对象。

- `id`：新的对话。

#### 错误

- `BUSY`：正在回复，或另一个存档动作还没有结束。
- `HOST_DENIED`：这个页面没有对话存档。
- `INVALID_ARGS`：`opening` 不是 0 以上的整数，或平台拒绝了请求。
- `LIMIT_REACHED`：存档已满。`error.data` 有 `count` 和 `limit`。
- `NETWORK`：请求失败。
- `NOT_SUPPORTED`：玩家正在阅读不能发送消息的旧对话。
- `RATE_LIMITED`：短时间内改变太多次。
- `UNAUTHORIZED`：不是在点击时调用，而且玩家没有同意。

#### 限制

- 60 秒内最多 10 次，`sdk.archive` 全部会改变内容的方法合并计算。平台拒绝的变更也计入。

#### 版本

- 2026-10-08 起提供。

能运行卡片脚本的页面都有。

#### 示例

```js
const button = document.createElement('button')
button.textContent = '新的故事'
button.onclick = () => sdk.archive.start(0).catch((error) => sdk.debug.log('被拒绝：', error.code))
sdk.stage.el().append(button)
sdk.stage.open('content')
```

#### 另见

[`conversation:switch`](lifecycle.md#conversation:switch)、[开场网页与开场选项](opening.md)

### `sdk.archive.rename` {#sdk.archive.rename}

#### 名称

`sdk.archive.rename` — 改变对话的标题

#### 语法

```ts
sdk.archive.rename(id: string, title: string): Promise<void>
```

#### 说明

对话留在原来的位置，页面不会改变。

#### 参数

- `id` (`string`)：来自 `sdk.archive.list()` 的 `id`。
- `title` (`string`)：新的标题，最多 100 个字符。

#### 返回值

Promise，在标题保存之后完成。

#### 错误

- `BUSY`：正在回复。
- `HOST_DENIED`：这个页面没有对话存档。
- `INVALID_ARGS`：参数不是字符串、`id` 是空的、`title` 超过 100 个字符，或没有这段对话。
- `NETWORK`：请求失败。
- `RATE_LIMITED`：短时间内改变太多次。
- `UNAUTHORIZED`：不是在点击时调用，而且玩家没有同意。

#### 限制

- 60 秒内最多 10 次，`sdk.archive` 全部会改变内容的方法合并计算。平台拒绝的变更也计入。

#### 版本

- 2026-10-08 起提供。

能运行卡片脚本的页面都有。

#### 示例

```js
sdk.archive.list().then(({ items }) => {
  const button = document.createElement('button')
  button.textContent = '为这段故事命名'
  button.onclick = () => sdk.archive.rename(items[0].id, '漫长的冬天').catch((error) => sdk.debug.log('被拒绝：', error.code))
  sdk.stage.el().append(button)
  sdk.stage.open('content')
}).catch((error) => sdk.debug.log('被拒绝：', error.code))
```

#### 另见

[`sdk.archive.list`](#sdk.archive.list)

### `sdk.archive.remove` {#sdk.archive.remove}

#### 名称

`sdk.archive.remove` — 删除一段对话

#### 语法

```ts
sdk.archive.remove(id: string): Promise<void>
```

#### 说明

删除对话和全部的消息，无法恢复。删除目前的对话时，页面会换到另一段。

#### 参数

- `id` (`string`)：来自 `sdk.archive.list()` 的 `id`。

#### 返回值

Promise，在删除之后完成。

#### 错误

- `BUSY`：正在回复、另一个存档动作还没有结束，或平台还在处理这段对话。
- `HOST_DENIED`：这个页面没有对话存档。
- `INVALID_ARGS`：`id` 是空的、不是字符串，或没有这段对话。
- `NETWORK`：请求失败。
- `RATE_LIMITED`：短时间内改变太多次。
- `UNAUTHORIZED`：不是在点击时调用，而且玩家没有同意。

#### 限制

- 60 秒内最多 10 次，`sdk.archive` 全部会改变内容的方法合并计算。平台拒绝的变更也计入。

#### 版本

- 2026-10-08 起提供。

能运行卡片脚本的页面都有。

#### 注意

- `sdk.save` 的数值不会删除。

#### 示例

```js
sdk.archive.list().then(({ items }) => {
  const old = items.find((item) => !item.isCurrent)
  if (!old) return
  const button = document.createElement('button')
  button.textContent = '删除另一段故事'
  button.onclick = () => {
    button.textContent = '确定要删除吗？'
    button.onclick = () => sdk.archive.remove(old.id).catch((error) => sdk.debug.log('被拒绝：', error.code))
  }
  sdk.stage.el().append(button)
  sdk.stage.open('content')
}).catch((error) => sdk.debug.log('被拒绝：', error.code))
```

#### 另见

[`sdk.archive.list`](#sdk.archive.list)、[由谁确认](#confirm)

## 类型 {#types}

```ts
interface ArchiveItem {
  id: string
  title: string
  isCurrent: boolean
  messageCount: number
  lastMessage: string
  createTime: string
  lastUpdateTime: string
}
```
