# 存档与缓存

用 `sdk.save` 保留玩家的进度，换设备也接得上；用 `sdk.cache` 缓存这次打开页面才需要的值。

## 该用哪一个 {#which-one}

| 要保留的东西 | 使用 | 保留多久 |
|---|---|---|
| 进度、设置、已解锁的内容 | `sdk.save` | 直到卡片自己删除。玩家换设备、你更新卡片之后都还在。 |
| 可以重新算出来的值 | `sdk.cache` | 直到页面刷新或关闭。 |
| AI 在回复里改动的数值 | `sdk.state` | 跟着每一条消息，重写或分支时会一起变。 |
| 对话本身 | `sdk.archive` | 平台会保存。`sdk.archive` 用来列出、复制和打开对话。 |

每张卡、每位玩家的 `sdk.save` 最多 10 个 key，全部加起来 1 MiB，单个 key 可以用满。

## 打开卡片时读进度，每次改动后存档 {#keep-progress}

脚本开始运行时，存档已经准备好，第一行就能读。不能使用存档时，读取会抛出错误，所以要放在 `try` 里。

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
    .catch((error) => sdk.debug.log('保存失败：', error.code))
}

earn(10)
```

每次存档都等前一次完成，因为同一个 key 重叠存档时平台留下哪一个值[未保证](#sdk.save.set)。每次改变都创建新的对象，因为 `sdk.save` 会保留传入的那个对象；直接修改它，等于在存档之前就改了已存的值。以 `START` 为底再叠上存档，之后添加字段时，旧存档也会有默认值。

## 经常存档又不超过次数上限 {#save-often}

`sdk.save.set` 在 60 秒内最多调用 60 次。一秒内会变很多次的内容，等它停下来再存一次；玩家离开时则立刻存。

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
    sdk.debug.log('保存失败：', error.code)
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

同一个 key 的两次存档不会重叠。上一次还没完成时调用 `saveNow`，只会记下还要再存一次，等上一次完成就立刻发送最新的值。玩家在存档途中离开时也是这样处理。

因为网络或次数上限而失败时，10 秒后会用最新的内容再存一次。其他错误再试也一样会失败，所以不重试。

玩家离开时，页面可能在存档送达之前就关闭；还在等上一次完成的值，这时就不会发送。重要的步骤做完就存，离开时的两个处理只用来补上剩下的部分。

## 每段对话各有自己的进度 {#per-conversation}

玩家可以用同一张卡开好几段对话，这些对话共享同一份存档。要让每段对话各有进度，就把它们放在同一个 key 里，用对话的 id 区分。

对话不一定会一直留着：玩家可以删掉它，没有留下内容的对话也不会出现在列表里。如果进度很重要，比如一座农场或一场战役，就改存成固定的几个槽位（像 `slot-1`、`slot-2`），每格记下玩家认得的信息，让玩家自己选要接哪一格。按对话区分，更适合丢了也不可惜的进度。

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
    .catch((error) => sdk.debug.log('保存失败：', error.code))
}

saveHere({ chapter: 2 })
```

`saveHere` 也会等前一次存完，因为两次重叠的调用各自读写同一个 key，会弄丢其中一次的改动。这里先保留既有记录，不按 `sdk.archive.list()` 自动删掉不在列表里的条目——对话一旦没出现在列表里，自动清理就会把进度一起删掉；等存档接近单个 key 的 1 MiB 上限时，再列出记录让玩家选要删哪一格。

玩家发送第一条消息之前，对话可能还没创建，这时不会存档。收到 `conversation:switch` 时，要改读新对话的进度。

## 常见错误 {#mistakes}

- **改了 `get` 拿到的对象，却没有存回去。** `get` 返回的就是存档里的那个对象，所以画面看起来已经改好，下次进来却不见了。每次改完都要调用 `set`。
- **在 `dispose` 里存档。** 这时页面已经在关闭，存档会丢失。改用 `back` 和 `visibilitychange`。
- **没有处理 `set` 失败。** 存档失败后，`get` 会回到最后存成功的值；若是 `NETWORK` 而之后查到其实存成了，`get` 会换成那个值。要接住错误，需要时稍后再存一次。
- **把 `get` 抛出错误当成没有存档。** 那代表存档没有加载成功，不是玩家没玩过。这时平台也不会让卡片写入，应该告诉玩家这次的进度不会保留。
- **以为游客的进度会留下。** 玩家没有登录时，存档一开始是空的，`set` 也会成功，但关闭页面后就不会保留。`sdk` 没有功能可以得知玩家是否登录。
- **同时在两台设备上玩。** 存档只在打开页面时读一次，别的设备改过的内容要刷新才看得到。两台设备都存同一个 key 时，后存的会覆盖先存的。

## 参考 {#reference}

### `sdk.save.get` {#sdk.save.get}

#### 名称

`sdk.save.get` — 读取一个存档值

#### 语法

```ts
sdk.save.get(key: string): unknown
```

#### 说明

返回这位玩家在这张卡的 `key` 下面存的值。这是同步调用，不会发送请求。

页面在卡片脚本运行之前，会把这张卡的全部存档读进来一次，`get` 读的是这一份。这个页面之后调用的 `sdk.save.set` 与 `sdk.save.remove` 都会反映在里面；页面开着时，别的设备或标签页保存的内容不会。

#### 参数

- `key` (`string`)：要读取的 key，1 到 64 个英文字母、数字、`_` 或 `-`。

#### 返回值

存档的值；这个 key 没有值时是 `undefined`。返回的是存档里的那个对象本身，不是副本。

#### 错误

- `HOST_DENIED`：页面没有成功加载存档，或这个页面不提供存档。在刷新页面之前，这个状态不会改变。
- `INVALID_ARGS`：`key` 不是字符串。
- `INVALID_ARGS`：`key` 含有其他字符，或长度不是 1 到 64。

#### 版本

- 2026-10-06 起提供。

调用 `sdk.save.keys()`；抛出 `HOST_DENIED` 时，这个页面不能使用存档。

#### 注意

- 改动返回的对象，之后 `get` 返回的内容也会跟着变，但不会存档。卡片必须调用 `sdk.save.set` 才会存下改动。
- 玩家没有登录时，存档是空的，`get` 返回 `undefined`，不会抛出错误。
- `HOST_DENIED` 不代表玩家没有存档，卡片不得把它当成第一次游玩。

#### 示例

```js
let settings
try {
  settings = sdk.save.get('settings') ?? { sound: true }
} catch (error) {
  settings = { sound: true }
  sdk.debug.log('不能使用存档：', error.code)
}
```

#### 另见

[`sdk.save.set`](#sdk.save.set)、[`sdk.save.keys`](#sdk.save.keys)、[打开卡片时读进度，每次改动后存档](#keep-progress)、[每段对话各有自己的进度](#per-conversation)

### `sdk.save.set` {#sdk.save.set}

#### 名称

`sdk.save.set` — 把一个值存进指定的 key

#### 语法

```ts
sdk.save.set(key: string, value: unknown): Promise<void>
```

#### 说明

把 `value` 存进这位玩家在这张卡的 `key`，替换原本的值。其他 key 不受影响。这张卡的所有对话共享同一份存档。

这是异步调用，依序做三件事：

1. 检查参数与限制。没有通过时，Promise 会被拒绝，不会发送任何内容，存档维持原样。
2. 更新这个页面的存档内容。从这一刻起，`sdk.save.get(key)` 返回 `value`。
3. 把值送到平台，等待结果。

平台拒绝，或没有收到响应时，Promise 会被拒绝，`get(key)` 返回最后存成功的值。没有收到响应时，页面会在后台核对；查到其实存成了，`get(key)` 会换成那个值。

不同 key 的调用互不影响。同一个 key 在前一次完成之前再次调用，平台留下哪一个值未保证；页面上 `get(key)` 最后会返回最后存成功的值，见“注意”。

#### 参数

- `key` (`string`)：要写入的 key，1 到 64 个英文字母、数字、`_` 或 `-`。key 不存在时会创建。
- `value` (`unknown`)：要存的值。必须是纯 JSON 数据：对象、数组、字符串、有限的数字、布尔值或 `null`。

#### 返回值

Promise。平台存好之后完成，不带值。

#### 错误

- `HOST_DENIED`：页面没有成功加载存档，或这个页面不提供存档。
- `INVALID_ARGS`：`key` 不是字符串。
- `INVALID_ARGS`：`key` 含有其他字符，或长度不是 1 到 64。
- `INVALID_ARGS`：`value` 超过 1 MiB，或不能写成 JSON，例如包含自己的对象。
- `INVALID_ARGS`：`key` 是新的，而这张卡已经有 10 个 key。
- `INVALID_ARGS`：所有值加起来会超过 1 MiB。
- `INVALID_ARGS`：别的设备存了更多内容，平台上已经到达上限，而这个页面还没有。
- `NETWORK`：请求失败，或没有收到响应。这时无法得知值是否已保存，卡片可以再存一次。如果之后查到其实存成了，`get` 会换成那个值。
- `RATE_LIMITED`：这个页面在最近 60 秒内已经存了 60 次。没有发送。
- `RATE_LIMITED`：这位玩家在所有卡片与设备合计存得太频繁，平台拒绝了这一次。

#### 限制

- 每张卡、每位玩家最多 10 个 key。
- 所有值加起来最多 1 MiB，单个值可以用满。大小是 `JSON.stringify(value)` 的 UTF-8 字节数。
- 同一个页面任何 60 秒内最多 60 次，所有 key 合计。发送后才失败的也算一次；以 `INVALID_ARGS` 拒绝的不算。

#### 版本

- 2026-10-06 起提供。
- 2026-12-20：单个值可以用满 1 MiB。在这之前，每个值最多 64 KiB。

调用 `sdk.save.keys()`；抛出 `HOST_DENIED` 时，这个页面不能使用存档。

#### 注意

- 程序不得依 `error.message` 判断原因，它的文字未保证。要避开 `INVALID_ARGS`，存档前先用 `sdk.save.keys()` 和 `sdk.save.limits()` 检查 key 的数量与值的大小。
- 卡片必须等前一次完成，才再存同一个 key。否则平台留下哪一个值未保证；即使有几次失败，这个页面上 `get` 最后会返回最后存成功的那一个值。
- 玩家没有登录时，Promise 会完成，`get` 也会返回新的值，但关闭页面后值就不存在。
- 两台设备存同一个 key 时，后到平台的会替换先到的，两个页面都不会收到通知。
- 刷新之前，`get` 返回当初传入的那个对象；刷新之后，返回 JSON 保留下来的内容：`Date` 会变成字符串，值是 `undefined` 的属性会消失，`undefined` 本身会变成 `null`。
- `value` 含有函数时，Promise 会以浏览器的 `DataCloneError` 拒绝，它的 `code` 不是上面列的代码。不会存档。
- 页面在 Promise 有结果之前关闭时，存档有没有送达未保证。

#### 示例

```js
async function saveSettings(settings) {
  try {
    await sdk.save.set('settings', settings)
    return true
  } catch (error) {
    sdk.debug.log('保存失败：', error.code, error.message)
    return false
  }
}

saveSettings({ sound: false, speed: 2 })
```

#### 另见

[`sdk.save.get`](#sdk.save.get)、[`sdk.save.remove`](#sdk.save.remove)、[`sdk.save.limits`](#sdk.save.limits)、[经常存档又不超过次数上限](#save-often)、[常见错误](#mistakes)

### `sdk.save.remove` {#sdk.save.remove}

#### 名称

`sdk.save.remove` — 删除一个存档值

#### 语法

```ts
sdk.save.remove(key: string): Promise<void>
```

#### 说明

删除这位玩家在这张卡的 `key` 和它的值。key 没有值时也算成功。

这是异步调用。Promise 完成之前，`sdk.save.get(key)` 仍返回原本的值；完成之后返回 `undefined`（除非期间又有较新的 `set`）。失败时，退回最后存成功的值。

#### 参数

- `key` (`string`)：要删除的 key，1 到 64 个英文字母、数字、`_` 或 `-`。

#### 返回值

Promise。平台删除之后完成，不带值。

#### 错误

- `HOST_DENIED`：页面没有成功加载存档，或这个页面不提供存档。
- `INVALID_ARGS`：`key` 不是字符串。
- `INVALID_ARGS`：`key` 含有其他字符，或长度不是 1 到 64。
- `NETWORK`：请求失败，或没有收到响应。这时无法得知有没有删除，卡片可以再删一次。如果之后查到其实删掉了，`get` 会换成 `undefined`。

#### 版本

- 2026-10-06 起提供。

调用 `sdk.save.keys()`；抛出 `HOST_DENIED` 时，这个页面不能使用存档。

#### 注意

- Promise 有结果之前，卡片不得再存同一个 key，否则平台留下哪一个结果未保证。删除完成时，若中间又调用了较新的 `set`，这个页面上 `get(key)` 仍返回新的值。
- 删除不计入 `sdk.save.set` 的次数限制。

#### 示例

```js
async function startOver() {
  try {
    await sdk.save.remove('progress')
  } catch (error) {
    sdk.debug.log('没有删除：', error.code)
  }
}

startOver()
```

#### 另见

[`sdk.save.set`](#sdk.save.set)、[`sdk.save.keys`](#sdk.save.keys)

### `sdk.save.keys` {#sdk.save.keys}

#### 名称

`sdk.save.keys` — 列出有值的 key

#### 语法

```ts
sdk.save.keys(): string[]
```

#### 说明

返回这位玩家在这张卡的所有存档的 key。这是同步调用，不会发送请求，读的内容和 `sdk.save.get` 是同一份。

#### 返回值

字符串数组；没有存档时是空数组。顺序未保证。

#### 错误

- `HOST_DENIED`：页面没有成功加载存档，或这个页面不提供存档。在刷新页面之前，这个状态不会改变。

#### 版本

- 2026-10-06 起提供。

直接调用这个方法；抛出 `HOST_DENIED` 时，这个页面不能使用存档。

#### 示例

```js
let canSave = true
try {
  sdk.debug.log(sdk.save.keys())
} catch (error) {
  canSave = false
}
```

#### 另见

[`sdk.save.get`](#sdk.save.get)、[`sdk.save.limits`](#sdk.save.limits)

### `sdk.save.limits` {#sdk.save.limits}

#### 名称

`sdk.save.limits` — 读取存档的限制

#### 语法

```ts
sdk.save.limits(): { maxKeys: number; maxValueBytes: number; maxTotalBytes: number; writesPerMinute: number }
```

#### 说明

返回 `sdk.save.set` 使用的限制。这是同步调用，在不能使用存档的页面上也能调用。

#### 返回值

各项限制：

- `maxKeys`：key 的数量，10。
- `maxValueBytes`：单个值的上限，1048576 字节。
- `maxTotalBytes`：所有值合计的上限，1048576 字节。
- `writesPerMinute`：任何 60 秒内 `sdk.save.set` 的次数上限，60。平台按玩家计算，同一位玩家打开的所有卡片与设备合用。`sdk.save.remove` 不计。

#### 错误

没有。

#### 版本

- 2026-12-20 起提供。
- 2026-12-31：增加 `writesPerMinute`。

检查 `typeof sdk.save.limits === 'function'`。没有这个方法的页面，每个值最多 65,536 字节。返回值没有 `writesPerMinute`，不代表没有次数上限。

#### 示例

```js
const { maxTotalBytes } = sdk.save.limits()
const bytes = new TextEncoder().encode(JSON.stringify({ level: 3 })).length
sdk.debug.log(`${bytes} / ${maxTotalBytes} 字节`)
```

#### 另见

[`sdk.save.set`](#sdk.save.set)

### `sdk.cache.get` {#sdk.cache.get}

#### 名称

`sdk.cache.get` — 读取一个缓存值

#### 语法

```ts
sdk.cache.get(key: string): unknown
```

#### 说明

返回打开这个页面之后，`sdk.cache.set` 存进 `key` 的值。这是同步调用。

#### 参数

- `key` (`string`)：要读取的 key，任何字符串。

#### 返回值

缓存的值本身，不是副本；这个 key 没有值时是 `undefined`。

#### 错误

- `INVALID_ARGS`：`key` 不是字符串。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 示例

```js
const names = sdk.cache.get('names') ?? []
sdk.debug.log(names.length)
```

#### 另见

[`sdk.cache.set`](#sdk.cache.set)、[`sdk.save.get`](#sdk.save.get)

### `sdk.cache.set` {#sdk.cache.set}

#### 名称

`sdk.cache.set` — 保留一个值，直到页面关闭

#### 语法

```ts
sdk.cache.set(key: string, value: unknown): void
```

#### 说明

把 `value` 存进页面内存里的 `key`，替换原本的值。这是同步调用，不会送到平台。页面刷新或关闭后，值就不存在。

#### 参数

- `key` (`string`)：要写入的 key，任何字符串。
- `value` (`unknown`)：要保留的值。必须是 `JSON.stringify` 能处理的值，因为大小是这样计算的。

#### 错误

- `INVALID_ARGS`：`key` 不是字符串。
- `INVALID_ARGS`：所有值加起来会超过 1 MiB，或 `value` 不能写成 JSON。原本的值保留不变。

#### 限制

- 所有值加起来最多 1 MiB，计算方式和 `sdk.save.set` 相同。key 的数量不限。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 缓存不计入 `sdk.save` 的限制。

#### 示例

```js
try {
  sdk.cache.set('names', ['莉娜', '西奥'])
} catch (error) {
  sdk.debug.log('没有缓存：', error.message)
}
```

#### 另见

[`sdk.cache.get`](#sdk.cache.get)、[`sdk.cache.remove`](#sdk.cache.remove)、[该用哪一个](#which-one)

### `sdk.cache.remove` {#sdk.cache.remove}

#### 名称

`sdk.cache.remove` — 删除一个缓存值

#### 语法

```ts
sdk.cache.remove(key: string): void
```

#### 说明

删除 `key`，并空出它的值占用的空间。这是同步调用。key 没有值时也算成功。

#### 参数

- `key` (`string`)：要删除的 key，任何字符串。

#### 错误

- `INVALID_ARGS`：`key` 不是字符串。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 示例

```js
sdk.cache.remove('names')
```

#### 另见

[`sdk.cache.set`](#sdk.cache.set)
