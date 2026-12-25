# 脚本

卡片的 JavaScript 写在哪里、什么时候运行、能使用什么。

脚本让卡片能做事：按钮有作用、数值能保留、画面能画出来。脚本使用 [`sdk`](messages.md) 这个对象操作聊天页。

## 脚本写在哪里 {#where}

脚本写在[显示规则](rules.md)的 `replace` 字段里，放在 `<script>` 标签中。只有脚本的规则是这样：

```json
{
  "rules": [
    {
      "name": "script",
      "find": "[card-script]",
      "replace": "<script>\nsdk.on('ready', () => sdk.debug.log('卡片已启动'))\n</script>"
    }
  ]
}
```

`[card-script]` 这段文字不需要出现在任何地方。页面打开时脚本就会运行，不论规则有没有找到内容。

## 什么时候运行 {#when}

1. 页面画出功能栏。
2. 脚本依照规则的顺序运行一次。
3. 页面画出消息。
4. 发出 `ready` 事件。

所以脚本一开始找不到消息，要使用事件：

```js
sdk.on('ready', () => {
  sdk.input.set('你好')
})
sdk.on('message:mount', ({ role }) => {
  const body = document.querySelector('[data-chat="message-body"]')
  if (body && role === 'ai') body.style.borderLeft = '3px solid var(--chat-accent)'
})
```

在消息事件里，`document.querySelector` 会先找那条消息的气泡。在 `await` 之后或计时器里，会找整个页面。见[在消息气泡里加东西](messages.md#bubble)。

- 两条规则里有相同的脚本时，只运行一次。
- 在脚本最外层声明的名称，卡片后面的脚本都能使用。
- 发生错误时，只有那一段脚本会停止。
- 在编辑器的预览里，每次修改后都会重新运行脚本。脚本不得重复创建自己的按钮。

### 属于消息的脚本 {#message-scripts}

同时符合以下两项时，脚本会延后，和消息一起运行：

- 同一条规则里还有 HTML 元素；
- 脚本没有使用 `sdk`，或只使用 `sdk.input`。

这时，每一条套用这条规则的消息，都会在回复完成后运行脚本，脚本可以找到那条消息里的元素：

```json
{
  "rules": [
    {
      "name": "dice",
      "find": "[dice]",
      "replace": "<button class=\"dice\">掷骰子</button><script>\ndocument.querySelector('.dice').onclick = (event) => {\n  event.target.textContent = 1 + Math.floor(Math.random() * 6)\n}\n</script>"
    }
  ]
}
```

只需要运行一次的脚本，要单独放在一条规则里。

## 其他地方的文件 {#external}

使用卡片文件夹时，较长的脚本可以放在自己的文件里：在规则写 `<script src="assets/shop.js"></script>`。命令行工具会上传文件，并换成它的网址。

`<script src>` 可以加载网址是 `https://` 开头的文件。这些文件依照规则的顺序运行，但卡片后面的脚本不会等它们。

```js
import('https://cdn.jsdelivr.net/npm/canvas-confetti@1.9.3/+esm')
  .then(({ default: confetti }) => {
    sdk.stage.el().innerHTML = '<button id="party">庆祝</button>'
    sdk.stage.el().querySelector('#party').onclick = () => confetti()
    sdk.stage.open('content')
  })
  .catch(() => sdk.debug.log('文件没有加载'))
```

加上 `type="module"` 的脚本会当成模块运行，顺序在卡片的其他脚本之后。

卡片素材库里的文件比其他网站的文件可靠。其他网站的文件可能会改变或消失。

## 声音、分享与复制 {#media}

这些是浏览器的功能，不属于 `sdk`。必须在玩家点击时直接调用，前面不得有 `await`。浏览器可能拒绝，所以要处理错误。

```js
const song = new Audio('https://interactive-examples.mdn.mozilla.net/media/cc0-audio/t-rex-roar.mp3')
const play = document.createElement('button')
play.textContent = '播放或停止音乐'
play.onclick = () => {
  if (!song.paused) return song.pause()
  song.play().catch(() => sdk.debug.log('浏览器没有播放声音'))
}
const copy = document.createElement('button')
copy.textContent = '复制规则'
copy.onclick = () => navigator.clipboard.writeText('两位玩家，三个回合。')
  .catch(() => sdk.debug.log('浏览器没有复制文字'))
sdk.stage.el().append(play, copy)
sdk.stage.open('content')
```

- 示例的声音文件是公开示范文件。发布的卡片要换成自己素材库里的网址。
- `navigator.share` 会打开设备的分享菜单。分享图片之前，要先检查 `navigator.canShare({ files: [file] })`；不能分享时提供下载。
- 玩家关闭分享菜单时，Promise 会以 `name` 为 `AbortError` 的错误拒绝。卡片不得自动再打开一次。
- 要复制图片时，使用 `navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])`。
- 卡片可以写入剪贴板，不能读取。

## 脚本能使用什么 {#limits}

| 想做的事 | 可不可以 |
|---|---|
| 改变整个聊天页 | 可以 |
| 从 `https` 网址加载脚本、样式、图片和字体 | 可以 |
| 用 `fetch` 读取素材库的文件 | 可以 |
| 用 `fetch` 或 `WebSocket` 连到其他网站 | 不可以 |
| 播放 `https` 网址的声音和视频 | 可以，要在玩家点击之后 |
| 用 `<iframe>` 显示其他网站 | 不可以 |
| 把 `<form>` 送到某个网址 | 不可以。`submit` 处理函数会运行，并且必须调用 `event.preventDefault()`。 |
| 读取玩家的账号或登录状态 | 不可以 |
| `localStorage`、`indexedDB` | 可以，只限这张卡、这部设备。不能丢失的数据要使用 [`sdk.save`](saves.md)。 |
| 打开链接 | 可以，页面会在新标签页打开。 |

有些调用需要玩家点击，脚本模拟的点击不算。各个调用的条目都有注明。

## 找出错误 {#debug}

用“试玩草稿”打开卡片，在页面网址加上 `sdkDebug=1`。只有作者可以使用。画面上会出现一个面板，列出脚本的错误、被略过的规则，以及 `sdk.debug.log` 写出的内容。

## 常见错误 {#mistakes}

- **在脚本一开始寻找消息。** 这时消息还没画出来。要使用 `message:mount`。
- **把脚本写在功能栏或开场白里。** 要写在规则里。
- **向其他服务器要数据。** 页面会拒绝。数据要放在卡片或素材库里。
- **在脚本的文字里写 `</script>` 或 `<style>`。** `</script>` 会让脚本在那里结束，`<style>…</style>` 会被取出。要写成 `<\/script>`，样式要写在[卡片样式](styles.md#card-css)。
- **重复创建同一个按钮。** 要先用 `id` 寻找，没有才创建。
