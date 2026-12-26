# 分享链接

生成链接，让卡片知道朋友选了什么；为链接画出 QR code；收集朋友的回答。

分享链接打开卡片时，会带着一个分享码。朋友的卡片读取分享码，就能从那里接着进行，例如“你的朋友选了狼，你呢？”。

## 发送分享码 {#context}

```js
const from = sdk.share.context
const line = document.createElement('p')
const names = { wolf: '狼', fox: '狐狸' }
line.textContent = names[from] ? `你的朋友选了${names[from]}，你呢？` : '你是哪一种动物？'
sdk.stage.el().append(line)

for (const code of Object.keys(names)) {
  const button = document.createElement('button')
  button.textContent = `分享${names[code]}`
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

- 分享码有 1 到 64 个字符，可以使用英文字母、数字、`.`、`_` 和 `-`，第一个必须是字母或数字。
- 任何人都可以在网址里写入分享码。只接受卡片认得的分享码，如同上面的 `names[from]`。
- AI 看不到分享码。需要让 AI 知道时，要发送消息。
- 链接带有分享者的邀请，卡片不必处理。

测试时，用“试玩草稿”打开草稿，再于页面的网址加上 `share=wolf`。

## 收集回答 {#answers}

朋友也可以回答问题，分享的玩家会看到各选项有几个人选。问题是 [`sharedState`](shared.md#declare) 里带有 `"share": true` 的投票。

```js
const stage = sdk.stage.el()
const poll = sdk.share.poll
if (poll) {
  for (const option of poll.options) {
    const button = document.createElement('button')
    button.textContent = option
    button.onclick = () => sdk.share.respond(option)
      .then(() => { stage.textContent = '谢谢！' })
      .catch((error) => { stage.textContent = error.code === 'UNAUTHORIZED' ? '登录后才能回答。' : '没有成功。' })
    stage.append(button)
  }
} else {
  sdk.share.results().then((results) => {
    stage.textContent = results.map(({ context, total }) => `${context}：${total} 个回答`).join('、') || '还没有分享过链接。'
  }).catch((error) => { stage.textContent = '这里没有结果。'; sdk.debug.log('没有读到：', error.code) })
}
sdk.stage.open('content')
```

卡片不会知道是谁分享、谁回答。有 3 位朋友回答之后才有 `counts`，每天更新一次。

## 常见错误 {#mistakes}

- **点击之后，在 `await` 完成后才生成链接。** 浏览器会拒绝分享。`sdk.share.tallyLink` 的链接必须在点击之前准备好。
- **用 `innerHTML` 把分享码放到页面上，或直接相信它。** 要和卡片自己的列表比较。
- **分享私人的卡片。** 朋友打不开。要读取 `sdk.share.audience`。

## 参考 {#reference}

### `sdk.share.enabled` {#sdk.share.enabled}

#### 名称

`sdk.share.enabled` — 查询分享码能不能使用

#### 语法

```ts
sdk.share.enabled: boolean
```

#### 说明

链接可以带分享码时是 `true`。是 `false` 时，`sdk.share.link` 仍然会返回链接，只是没有分享码。

#### 错误

没有。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 示例

```js
sdk.debug.log(sdk.share.enabled)
```

#### 另见

[`sdk.share.link`](#sdk.share.link)

### `sdk.share.context` {#sdk.share.context}

#### 名称

`sdk.share.context` — 打开卡片时带来的分享码

#### 语法

```ts
sdk.share.context: string | null
```

#### 说明

字符串。页面不是由带有正确分享码的链接打开时是 `null`；页面是为了阅读旧的对话而打开时也是 `null`。

#### 错误

没有。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 页面打开期间，这个值不会改变，换到另一段对话之后也一样。

#### 示例

```js
sdk.debug.log(sdk.share.context)
```

#### 另见

[`sdk.share.link`](#sdk.share.link)、[发送分享码](#context)

### `sdk.share.audience` {#sdk.share.audience}

#### 名称

`sdk.share.audience` — 谁能打开这张卡片的链接

#### 语法

```ts
sdk.share.audience: ShareAudience | null
```

#### 说明

`author` 表示只有作者能打开，`link` 表示有链接的人都能打开，`public` 表示已经公开在网站上。页面不知道时是 `null`。

#### 错误

没有。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 示例

```js
if (sdk.share.audience === 'author') sdk.debug.log('朋友还不能打开这张卡片')
```

#### 另见

[`sdk.share.link`](#sdk.share.link)

### `sdk.share.poll` {#sdk.share.poll}

#### 名称

`sdk.share.poll` — 朋友可以回答的问题

#### 语法

```ts
sdk.share.poll: SharePoll | null
```

#### 说明

页面由 `sdk.share.tallyLink` 的链接打开时，是有 `key` 和 `options` 的对象；其他时候是 `null`，包括页面是为了阅读旧的对话而打开时。一个问题最多 12 个选项。

#### 错误

没有。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 示例

```js
sdk.debug.log(sdk.share.poll?.options)
```

#### 另见

[`sdk.share.respond`](#sdk.share.respond)、[收集回答](#answers)

### `sdk.share.link` {#sdk.share.link}

#### 名称

`sdk.share.link` — 生成分享链接

#### 语法

```ts
sdk.share.link(context?: string): string
```

#### 说明

这是同步调用，所以可以在点击时把链接直接交给 `navigator.share`。

#### 参数

- `context` (`string`, 可省略)：分享码。省略时，链接以普通的方式打开卡片。

#### 返回值

卡片的网址，带有玩家的邀请。

#### 错误

- `HOST_DENIED`：这个页面没有卡片的网址。
- `SHARE_CONTEXT_INVALID`：分享码不合规则。

#### 版本

- 2026-10-25 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 玩家的邀请可能在页面启动之后才到。需要重新生成链接时，会发出 `share:change`。

#### 示例

```js
try {
  sdk.debug.log(sdk.share.link('wolf'))
} catch (error) {
  sdk.debug.log('没有链接：', error.code)
}
```

#### 另见

[`share:change`](#share:change)、[`sdk.share.qr`](#sdk.share.qr)、[`sdk.share.tallyLink`](#sdk.share.tallyLink)

### `sdk.share.qr` {#sdk.share.qr}

#### 名称

`sdk.share.qr` — 画出 QR code

#### 语法

```ts
sdk.share.qr(text: string): Promise<ShareQr>
```

#### 说明

返回可以用于 SVG 的路径。

#### 参数

- `text` (`string`)：QR code 的文字，1 到 1024 个字符。

#### 返回值

Promise，完成时得到对象。

- `size`：每一边有几格。
- `path`：黑色格子的路径，用于 `viewBox` 是 `0 0 size size` 的 SVG。

#### 错误

- `HOST_DENIED`：这个页面不能画。
- `INVALID_ARGS`：`text` 不是字符串、是空的或太长。
- `NETWORK`：绘制失败。

#### 版本

- 2026-10-25 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 路径没有留白。周围要留四格白色，手机才能读取。

#### 示例

```js
async function draw() {
  const { size, path } = await sdk.share.qr(sdk.share.link('wolf'))
  sdk.stage.el().innerHTML = `<svg viewBox="-4 -4 ${size + 8} ${size + 8}" width="200"><rect x="-4" y="-4" width="100%" height="100%" fill="#fff"/><path d="${path}" fill="#000"/></svg>`
  sdk.stage.open('content')
}
draw().catch((error) => sdk.debug.log('没有 QR code：', error.code))
```

#### 另见

[`sdk.share.link`](#sdk.share.link)

### `sdk.share.tallyLink` {#sdk.share.tallyLink}

#### 名称

`sdk.share.tallyLink` — 生成会收集回答的分享链接

#### 语法

```ts
sdk.share.tallyLink(context: string, pollKey: string): Promise<string>
```

#### 说明

分享码和问题都相同时，会返回同一条链接。一条链接收集回答 90 天。

#### 参数

- `context` (`string`)：分享码，朋友的卡片用 `sdk.share.context` 读取。
- `pollKey` (`string`)：`sharedState` 里带有 `"share": true` 的投票名称。

#### 返回值

Promise，完成时得到网址。

#### 错误

- `HOST_DENIED`：这个页面不能生成链接：卡片从来没有投稿、玩家正在阅读旧的对话，或页面不提供这项功能。
- `LIMIT_REACHED`：玩家在 24 小时内已经为这张卡生成 20 条链接。
- `NETWORK`：请求失败。
- `NOT_DECLARED`：卡片没有这个投票，或投票没有 `"share": true`。
- `NOT_ELIGIBLE`：玩家还没有玩过这张卡。
- `RATE_LIMITED`：短时间内请求太多次。
- `SHARED_DISABLED`：作者或平台暂停了共享数据。
- `SHARE_CONTEXT_INVALID`：分享码不合规则。
- `UNAUTHORIZED`：玩家没有登录。

#### 限制

- 每位玩家在 24 小时内，每张卡最多 20 条新链接。
- 每位玩家每分钟最多写入 30 次。全部卡片的投票、计数、新分享链接和回答合并计算。

#### 版本

- 2026-10-25 起提供。

能运行卡片脚本的页面都有。

#### 示例

```js
let url = ''
sdk.share.tallyLink('chapter-1', 'p1-4')
  .then((made) => { url = made; sdk.debug.log(url) })
  .catch((error) => sdk.debug.log('没有链接：', error.code))
```

#### 另见

[`sdk.share.results`](#sdk.share.results)、[`sdk.share.poll`](#sdk.share.poll)、[收集回答](#answers)

### `sdk.share.respond` {#sdk.share.respond}

#### 名称

`sdk.share.respond` — 回答链接带来的问题

#### 语法

```ts
sdk.share.respond(option: string): Promise<{ ok: true }>
```

#### 说明

保存朋友的回答。再调用一次会改变回答。链接的回答不计入 [`sdk.shared.vote`](shared.md#sdk.shared.vote) 的票数。

#### 参数

- `option` (`string`)：`sdk.share.poll.options` 的其中一个。

#### 返回值

Promise，完成时得到对象。

- `ok`：`true`。

#### 错误

- `HOST_DENIED`：页面不是由带有问题的链接打开，或玩家正在阅读旧的对话。
- `INVALID_ARGS`：`option` 不是字符串。
- `LIMIT_REACHED`：朋友今天已经改变回答 10 次。
- `NETWORK`：请求失败。
- `NOT_DECLARED`：卡片已经没有这个问题。
- `NOT_ELIGIBLE`：玩家回答的是自己的链接，或还没有玩过这张卡。
- `OPTION_INVALID`：问题没有这个选项。
- `RATE_LIMITED`：短时间内请求太多次。
- `SHARED_DISABLED`：作者或平台暂停了共享数据。
- `UNAUTHORIZED`：玩家没有登录。

#### 限制

- 每条链接每天最多改变 10 次。
- 每位玩家每分钟最多写入 30 次。全部卡片的投票、计数、新分享链接和回答合并计算。

#### 版本

- 2026-10-25 起提供。

能运行卡片脚本的页面都有。

#### 示例

```js
if (sdk.share.poll) {
  sdk.share.respond(sdk.share.poll.options[0]).catch((error) => sdk.debug.log('保存失败：', error.code))
}
```

#### 另见

[`sdk.share.poll`](#sdk.share.poll)、[`sdk.share.results`](#sdk.share.results)

### `sdk.share.results` {#sdk.share.results}

#### 名称

`sdk.share.results` — 读取玩家自己的链接收到的回答

#### 语法

```ts
sdk.share.results(): Promise<ShareResult[]>
```

#### 说明

返回玩家为这张卡生成的最新 50 条链接，最新的在前。

#### 返回值

Promise，完成时得到数组。

- `context`：链接的分享码。
- `pollKey`：问题的名称。
- `total`：有几位朋友回答，一直是最新的。
- `counts`：各选项有几个人选。回答少于 3 人时是 `null`。
- `updatedAt`：`counts` 是哪一天的，或 `null`。

#### 错误

- `HOST_DENIED`：这个页面不提供这项功能。
- `NETWORK`：请求失败。
- `RATE_LIMITED`：短时间内请求太多次。
- `SHARED_DISABLED`：作者或平台暂停了共享数据。
- `UNAUTHORIZED`：玩家没有登录。

#### 版本

- 2026-10-25 起提供。

能运行卡片脚本的页面都有。

#### 示例

```js
sdk.share.results()
  .then((results) => sdk.debug.log(results.length, '条链接'))
  .catch((error) => sdk.debug.log('没有读到：', error.code))
```

#### 另见

[`sdk.share.tallyLink`](#sdk.share.tallyLink)

### `share:change` {#share:change}

#### 名称

`share:change` — sdk.share 的内容改变了

#### 语法

```ts
sdk.on('share:change', () => void)
```

#### 说明

玩家的邀请在页面启动之后才到时发出。在这之前生成的链接没有邀请。

#### 版本

- 2026-10-25 起提供。

能运行卡片脚本的页面都有。

#### 注意

- `sdk.share.context` 不会改变。

#### 示例

```js
let url = ''
const make = () => { try { url = sdk.share.link('wolf') } catch (error) { url = '' } }
make()
sdk.on('share:change', make)
```

#### 另见

[`sdk.share.link`](#sdk.share.link)

## 类型 {#types}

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
