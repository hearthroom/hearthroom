# 开场网页与开场选项

玩家说第一句话之前看到的画面，以及怎么用自己的网页开始对话。

玩家还没说话时，新对话可以显示三样内容：

| 部分 | 写在哪里 | AI 会不会读到 |
|---|---|---|
| 开场白 | `welcome.md`，或编辑器的“开场白” | 会，是 AI 的第一条消息 |
| 开场网页 | `opening.html`，或编辑器的“网页内容” | 不会 |
| 开场选项 | `card.json` 的 `prologue`，或编辑器的“开场选项” | 只读到发送的那一个 |

开场网页在消息上方。玩家的第一条消息发送后就会消失，每一段新对话都会再出现。

## 写一页开场网页 {#page}

```html
<style>
  body { font-family: system-ui, sans-serif; text-align: center; }
  button { min-height: 44px; padding: 0 20px; }
</style>
<h1>灯塔</h1>
<p>{{char}} 正在等 {{user}}。</p>
<button onclick="hearthroom.send('我走上楼梯。')">走上楼梯</button>
<button onclick="hearthroom.fill('我大喊：')">大喊</button>
```

这个文件是一个独立的页面，有自己的 `body`、样式和脚本。平台会加上文档类型、字符编码和画面宽度的设置。

| 项目 | 行为 |
|---|---|
| 颜色 | 一开始是白底深色字，网站是深色时也一样。页面可以自己设置。 |
| 宽度 | 和聊天区同宽。 |
| 高度 | 和内容同高，最高到聊天区的高度。更长的内容在页面里滚动。`100vh` 是这个页面框的高度。 |
| `{{user}}`、`{{char}}` | 在文字，以及 `title`、`alt`、`placeholder`、`aria-label` 属性和 `input` 的 `value` 里会被替换。在脚本和样式里保持原样。 |
| `<a href="#part">` | 滚动到 `id` 相同的元素。 |
| 大小 | 最大 100 MB。扩展包里的开场网页最大 512 KiB。 |

## 从页面开始对话 {#start}

页面里有一个 `hearthroom` 对象，提供两个函数。两个都没有返回值，超过 8000 个字的部分会被切掉，空的文字会被忽略。

| 函数 | 作用 |
|---|---|
| `hearthroom.fill(text)` | 替换输入框的文字，不会发送。 |
| `hearthroom.send(text)` | 把文字当成玩家的消息发送。 |

调用 `send` 之前，玩家必须刚点过这个页面。没有点过时，作用和 `fill` 相同。目前不能发送消息时，也只会填入输入框。输入框里已经有玩家自己打的其他文字时，`send` 不会有任何作用。

页面复制到剪贴板的文字，也会填入输入框。

```html
<label>你的名字 <input id="name" value="阿泽"></label>
<label>你的职业
  <select id="trade"><option>水手</option><option>医生</option></select>
</label>
<button id="start">开始</button>
<script>
  document.getElementById('start').onclick = () => {
    const name = document.getElementById('name').value
    const trade = document.getElementById('trade').value
    hearthroom.send(`我叫${name}，是一名${trade}。`)
  }
</script>
```

## 页面不能做的事 {#limits}

开场网页和聊天、卡片脚本是分开的。

- 里面没有 `sdk`，不能读写存档、卡片数值和消息。
- `localStorage`、`sessionStorage`、cookie 和 `indexedDB` 会抛出错误。
- `alert`、`confirm`、`prompt` 和新窗口都不会打开。`target="_blank"` 的链接没有作用。
- 指向其他网站的链接，会让页面变成错误页。页面不得有这种链接。
- 用 `fetch` 读取其他网站会被拒绝。能不能读取素材库未保证，所以数据必须直接写在页面里。
- 页面太大、不能存在卡片里时，相对网址和 `location.reload()` 都不能使用。图片、字体和脚本必须使用完整的 `https://` 网址。

需要 `sdk` 的画面，要写在[作者舞台](layout.md#stage)。

## 开场选项 {#choices}

开场选项是替玩家准备的第一句话。最多显示 20 个，直到玩家的第一条消息发送为止。

点击选项会发生什么，由 `rules.json` 的 `openingMode`，或编辑器的“开局呈现”决定：

| `openingMode` | 没有开场网页的卡片 | 有开场网页的卡片 |
|---|---|---|
| `greeting` | 填入输入框。 | 填入输入框。 |
| `page` | 直接发送。 | 填入输入框。 |

没有设置 `openingMode` 时，格式是 `fengyue` 的卡片和 `page` 相同，其他卡片和 `greeting` 相同。有开场网页时，选项收在快捷按钮左边的按钮里，不显示在消息下方。

使用 `page` 时，开场白可以留空，由玩家先开口。

显示在消息下方的选项可以改样式：`.prologue-scope[data-lt="prologue"]` 是整份列表，`.prologue-content` 是一个选项。

## 常见错误 {#mistakes}

- **页面一加载就调用 `hearthroom.send`。** 玩家没有点过，文字只会填入输入框。
- **在 `await` 或计时器之后才调用。** 过了几秒，先前的点击就不算了。要先把文字准备好。
- **在开场网页使用 `sdk`。** 里面没有。要使用作者舞台。
- **把图片写成 `data:` 网址。** 页面会变得很大，打开也慢。要先上传，再使用图片的网址。
