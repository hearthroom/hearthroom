# 页面版面与作者舞台

卡片能找到的页面各部分、可以放自己按钮的位置，以及用来显示自己画面的舞台。

聊天页有固定的几个部分。脚本和样式用 `data-chat` 与 `data-slot` 属性找到它们，这些名称不会改变。

```text
root
├─ header          角色名称与页面按钮
│  └─ slot header-extra
├─ context-tabs    只在显示 context 记录时出现
├─ slot statusbar  功能栏
├─ messages
│  └─ message
│     └─ message-body
├─ slot left、slot right
├─ author-stage    卡片自己的画面
└─ composer
   ├─ input
   └─ send
```

其他元素、class 名称，以及这些部分之间隔了几层，都未保证。

## 页面各部分 {#nodes}

用 `[data-chat="名称"]` 寻找。

| 名称 | 说明 |
|---|---|
| `root` | 整个聊天页。 |
| `header` | 页面顶部的栏。 |
| `context-tabs` | 显示 [context](contexts.md) 记录的标签页，内容由平台放入。 |
| `messages` | 顶部栏与输入区之间的范围。 |
| `message` | 一条消息。 |
| `message-body` | 消息的内容，已套用显示规则。 |
| `message-avatar` | 消息的头像。不显示头像时是空的。 |
| `author-stage` | [作者舞台](#stage)。 |
| `composer` | 输入区。 |
| `input` | 输入框。读写文字要使用 [`sdk.input`](input.md)。 |
| `send` | 发送键。共有两个，分别给收起和展开的输入框使用，其中一个是隐藏的。 |

以下属性说明页面的状态。卡片可以读取，不得修改。

| 部分 | 属性 | 值 |
|---|---|---|
| `root` | `data-theme` | `dark`、`light` |
| `root` | `data-composer` | `visible`、`hidden` |
| `root` | `data-busy` | AI 正在回复时是 `1` |
| `root` | `data-context-view` | context 的标签页盖住聊天时才有 |
| `message` | `data-from` | `ai`、`user`、`system`。`system` 是平台的提示。 |
| `message` | `data-state` | 第一个字出现前是 `pending`，之后是 `streaming`、`done` |
| `message` | `data-msg-id` | 消息的 `serverId`，有的时候才有 |
| `message-body` | `data-generating` | 内容是等待动画、还不是回复时是 `1` |
| `author-stage` | `data-stage` | `closed`、`content`、`full` |

`header` 里还有四个部分的名称不会改变。样式可以使用它们，脚本可以读取它们。

| 部分 | 选择器 |
|---|---|
| 返回键 | `[data-lt="back"]` |
| 头像 | `[data-lt="avatar"]` |
| 角色名称 | `[data-lt="title"]` |
| 页面按钮 | `[data-lt="header-actions"]` |

## 放自己按钮的位置 {#slots}

用 `[data-slot="名称"]` 寻找。

| 名称 | 说明 |
|---|---|
| `header-extra` | 顶部栏里，在角色名称与页面按钮之间。没有内容时不占空间。页面较窄、内容放不下时，可以左右滚动。 |
| `statusbar` | [功能栏](rules.md#function-bar)，在顶部栏下方。功能栏有内容时才有。 |
| `left` | 消息的左侧边缘。 |
| `right` | 消息的右侧边缘。 |

```js
const right = document.querySelector('[data-slot="right"]')
const map = document.createElement('button')
map.textContent = '地图'
map.style.cssText = 'position: absolute; right: 0; top: 30%; width: 44px; height: 44px'
map.onclick = () => {
  sdk.stage.el().textContent = '你在港口。'
  sdk.stage.open('content')
}
right.append(map)
```

- `header-extra` 里的按钮最高 52 像素。从那里打开的菜单必须使用 `position: fixed`，因为超出宽度的部分会被切掉。
- 功能栏最高占页面高度的 30%，更长的内容在里面滚动。
- `left` 和 `right` 本身没有宽度，所以内容必须使用 `position: absolute`。

## 不要盖住消息 {#dock}

左右边缘的按钮盖住消息时，页面会把消息变窄。这适用于 `left` 和 `right` 的内容，以及使用 `position: fixed` 的元素。

元素贴着边缘，而且宽度在 48 像素以内时才算。元素的最外层设置了 CSS 变量 `--lt-dock` 时，以这个变量为准，不看上面的条件：

| `--lt-dock` | 作用 |
|---|---|
| `left`、`right` | 页面在那一侧让出空间，最多是消息宽度的 30%。 |
| `none` | 页面不为这个元素让出空间。 |

如果让出空间会让消息宽度少于原本的 75% 或 240 像素，页面就不让出。让出的宽度写在 `html` 元素的 `--lt-canvas-dock-left` 和 `--lt-canvas-dock-right`。

## 显示自己的画面 {#stage}

作者舞台是一个空的元素，用来放卡片自己的画面，例如地图、商店或游戏。页面打开时，舞台是关闭的。

```js
const stage = sdk.stage.el()
stage.innerHTML = `
  <h2>商店</h2>
  <button id="buy">买一盏提灯</button>
  <button id="leave">离开</button>
`
stage.querySelector('#buy').onclick = () => {
  sdk.message.send('我买了一盏提灯。').catch((error) => sdk.debug.log('被拒绝：', error.code))
  sdk.stage.close()
}
stage.querySelector('#leave').onclick = () => sdk.stage.close()
sdk.stage.open('full')
```

| 模式 | 盖住的范围 |
|---|---|
| `content` | 消息。顶部栏、功能栏和输入区仍可使用。 |
| `full` | 整个页面。画面里必须有离开的方法。 |

舞台没有内距；里面设置 `height: 100%` 的元素会填满舞台。按钮和输入框在卡片设置[样式](styles.md#chat-vars)之前，是浏览器默认的外观。

舞台关闭后，内容会保留。在 `content` 模式，页面顶部的返回键会关闭舞台。在 `full` 模式，浏览器或手机的返回会关闭舞台。在 `content` 模式使用浏览器或手机的返回，会离开页面。

## 上下层 {#layers}

| `z-index` | 用在 |
|---|---|
| 没有设置 | 页面各部分 |
| 2000 | `content` 模式的舞台 |
| 3000 | `full` 模式的舞台 |
| 3500 到 7999 | 给卡片的对话框和菜单使用 |
| 9000 | 平台的对话框 |

## 常见错误 {#mistakes}

- **用 class 名称或位置寻找元素。** 它们会改变。要使用这一页的名称。
- **把内容放进舞台，却没有打开。** 调用 `sdk.stage.open` 之前什么都看不到。
- **打开 `full` 模式，却没有关闭的按钮。** 没有返回键的手机会离不开这个画面。
- **把消息的元素存起来，之后再修改。** 气泡会重新画过。要在 `message:mount` 里重新寻找。

## 参考 {#reference}

### `sdk.stage.open` {#sdk.stage.open}

#### 名称

`sdk.stage.open` — 显示作者舞台

#### 语法

```ts
sdk.stage.open(mode?: 'content' | 'full'): void
```

#### 说明

用指定的模式显示舞台。已经用另一种模式打开时，会改成新的模式。这是同步调用。舞台的内容不会改变。

#### 参数

- `mode` (`'content' | 'full'`, 可省略)：`content` 盖住消息，`full` 盖住整个页面。其他值一律当成 `content`。省略时是 `content`。

#### 错误

没有。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 内容比舞台高时，舞台可以滚动。

#### 示例

```js
sdk.stage.el().textContent = '第二章'
sdk.stage.open('full')
setTimeout(() => sdk.stage.close(), 2000)
```

#### 另见

[`sdk.stage.close`](#sdk.stage.close)、[`sdk.stage.el`](#sdk.stage.el)、[`stage:close`](#stage:close)、[显示自己的画面](#stage)

### `sdk.stage.close` {#sdk.stage.close}

#### 名称

`sdk.stage.close` — 隐藏作者舞台

#### 语法

```ts
sdk.stage.close(): void
```

#### 说明

隐藏舞台。内容会保留，卡片的计时器也会继续运行。这是同步调用。舞台已经关闭时不会有任何作用。

#### 错误

没有。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 这个调用不会发出 `stage:close` 事件。

#### 示例

```js
sdk.stage.close()
```

#### 另见

[`sdk.stage.open`](#sdk.stage.open)、[`sdk.stage.visible`](#sdk.stage.visible)、[`stage:close`](#stage:close)

### `sdk.stage.el` {#sdk.stage.el}

#### 名称

`sdk.stage.el` — 获取作者舞台的元素

#### 语法

```ts
sdk.stage.el(): HTMLElement
```

#### 说明

返回用来放卡片画面的元素。页面打开期间都是同一个元素。这是同步调用。

#### 返回值

舞台的元素。

#### 错误

没有。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 元素的背景是变量 `--chat-bg`。卡片可以设置自己的样式。

#### 示例

```js
const stage = sdk.stage.el()
stage.style.padding = '16px'
stage.textContent = '地图是空的。'
sdk.stage.open('content')
```

#### 另见

[`sdk.stage.open`](#sdk.stage.open)、[显示自己的画面](#stage)

### `sdk.stage.visible` {#sdk.stage.visible}

#### 名称

`sdk.stage.visible` — 查询作者舞台是否显示

#### 语法

```ts
sdk.stage.visible(): boolean
```

#### 说明

这是同步调用。

#### 返回值

舞台用任一种模式打开时是 `true`。

#### 错误

没有。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 示例

```js
if (!sdk.stage.visible()) sdk.debug.log('舞台是关闭的')
```

#### 另见

[`sdk.stage.open`](#sdk.stage.open)、[`sdk.stage.close`](#sdk.stage.close)

### `stage:close` {#stage:close}

#### 名称

`stage:close` — 平台关闭了作者舞台

#### 语法

```ts
sdk.on('stage:close', () => void)
```

#### 说明

玩家用返回关闭舞台时，以及舞台打开期间换到另一段对话时发出。处理函数运行时，舞台已经关闭。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 注意

- `sdk.stage.close()` 不会发出这个事件。
- 没有注册这个事件的卡片，从 `full` 模式被关闭后，页面可以显示一个重新打开舞台的按钮。注册了这个事件的卡片，必须自己提供回去的方法。
- 卡片在用 `full` 打开舞台之前，已经用 `history.pushState` 加入自己的步骤时，返回会触发这个步骤的 `popstate`，不会关闭舞台。卡片必须自己关闭。

#### 示例

```js
sdk.on('stage:close', () => sdk.debug.log('暂停游戏'))
```

#### 另见

[`sdk.stage.open`](#sdk.stage.open)、[`back`](#back)

### `back` {#back}

#### 名称

`back` — 玩家按了页面的返回键

#### 语法

```ts
sdk.on('back', () => void)
```

#### 说明

舞台关闭时，玩家按下页面顶部的返回键就会发出。之后玩家会离开页面。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 卡片不能让玩家留在页面上。进度必须在这之前就存好，不能等到这里才存。
- 用浏览器或手机的返回离开页面时，不会发出这个事件。

#### 示例

```js
sdk.on('back', () => sdk.debug.log('玩家离开了'))
```

#### 另见

[`stage:close`](#stage:close)、[存档与缓存](saves.md)
