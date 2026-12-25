# 输入框

读取、填写玩家打字的输入框，或隐藏它，改用自己的。

输入区在页面底部，包括玩家打字的输入框、发送与停止按钮，以及模型名称。卡片可以在输入框写字、得知玩家打了什么，或隐藏整个输入区。

## 替玩家填好文字 {#fill}

```js
const lines = ['我打开门。', '我先听听动静。']

for (const line of lines) {
  const button = document.createElement('button')
  button.textContent = line
  button.onclick = () => {
    sdk.input.set(line)
    sdk.input.focus()
  }
  sdk.stage.el().append(button)
}
sdk.stage.open('content')
```

这时不会发送任何内容。玩家可以修改，再自己发送。要直接发送时，使用 [`sdk.message.send`](messages.md#send)。

## 使用自己的输入框 {#own}

```js
const box = document.createElement('input')
const go = document.createElement('button')
go.textContent = '说出口'
sdk.stage.el().append(box, go)
sdk.stage.open('content')
sdk.composer.hide()

go.onclick = () => {
  const text = box.value.trim()
  if (!text) return
  sdk.message.send(text)
    .then(() => { box.value = '' })
    .catch((error) => sdk.debug.log('被拒绝：', error.code))
}
```

消息被拒绝时，文字会留在输入框里。输入区隐藏期间，玩家没有停止按钮。`sdk` 没有停止回复的功能。所以卡片关闭自己的画面时，必须重新显示输入区。

玩家也看不到模型。卡片可以用 [`sdk.model.get`](generation.md#sdk.model.get) 显示模型名称，并点击页面的模型按钮来打开模型列表。输入区隐藏时也能使用：

```js
const model = document.createElement('button')
model.textContent = sdk.model.get().name || '模型'
model.onclick = () => document.querySelector('[data-chat="model-chip"]')?.click()
sdk.stage.el().append(model)
sdk.stage.open('content')
```

## 常见错误 {#mistakes}

- **在脚本一开始就写入。** 输入框还没准备好，调用会抛出错误。要在 `ready` 里或点击之后写入。
- **每次打开页面都写入输入框。** `set` 和 `clear` 会移除玩家上次没发送的文字。输入框会保留内容，所以 `add` 会在每次进场时再加一次。只在点击之后写入。
- **玩家打字时写入文字。** 玩家的文字会被替换，组字到一半时也一样。只在点击之后写入。
- **等待消息发送前的事件。** 没有这种事件。要改变 AI 读到的内容而不改变消息，使用 [`sdk.main.onCompose`](contexts.md#main)。
- **隐藏输入区后不再显示。** 玩家不能打字，也不能停止回复。关闭自己的画面时，要调用 `sdk.composer.show()`。
- **在页面里寻找输入框。** 它在页面里的位置会改变。要使用 `sdk.input`。

## 参考 {#reference}

### `sdk.input.get` {#sdk.input.get}

#### 名称

`sdk.input.get` — 读取输入框的文字

#### 语法

```ts
sdk.input.get(): string
```

#### 说明

返回输入框目前的内容。这是同步调用。

#### 返回值

字符串。输入框没有内容时是空字符串。

#### 错误

没有。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 输入区隐藏时也能使用。

#### 示例

```js
sdk.debug.log('目前打了：', sdk.input.get())
```

#### 另见

[`sdk.input.set`](#sdk.input.set)、[`input:change`](#input:change)

### `sdk.input.set` {#sdk.input.set}

#### 名称

`sdk.input.set` — 替换输入框的文字

#### 语法

```ts
sdk.input.set(text: string): void
```

#### 说明

替换全部文字。这是同步调用，不会发送任何内容。文字和原本不同时，会接着发出 `input:change`。

#### 参数

- `text` (`string`)：新的文字。

#### 错误

- `INVALID_ARGS`：`text` 不是字符串。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 必须在 `ready` 之后调用，例如在 `ready` 事件或点击里。在脚本一开始调用会抛出没有 `code` 的错误。
- 玩家上次没发送的文字可能在 `ready` 之后才放进输入框，这时会替换卡片在 `ready` 里写的文字。`ready` 时它是否已经在输入框里，未保证。
- 玩家打字时调用不会被拒绝。卡片不得在这时改变输入框。
- 之后光标的位置未保证。用 `sdk.input.setCursor` 设置。

#### 示例

```js
sdk.on('ready', () => {
  sdk.input.set('我打开门。')
})
```

#### 另见

[`sdk.input.add`](#sdk.input.add)、[`sdk.input.insert`](#sdk.input.insert)、[`sdk.input.clear`](#sdk.input.clear)、[替玩家填好文字](#fill)

### `sdk.input.add` {#sdk.input.add}

#### 名称

`sdk.input.add` — 在输入框最后加上文字

#### 语法

```ts
sdk.input.add(text: string): void
```

#### 说明

把 `text` 接在原本的内容后面，中间不加空格。其他行为和 `sdk.input.set` 相同。

#### 参数

- `text` (`string`)：要加上的文字。

#### 错误

- `INVALID_ARGS`：`text` 不是字符串。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 注意

- `sdk.input.set` 的注意事项也适用。
- 输入框会把文字留作玩家的草稿。每次打开页面都调用的卡片，会在每次进场时再加一次。

#### 示例

```js
sdk.on('ready', () => {
  if (sdk.input.get().includes('然后我等着。')) return
  sdk.input.add('然后我等着。')
})
```

#### 另见

[`sdk.input.set`](#sdk.input.set)、[`sdk.input.insert`](#sdk.input.insert)

### `sdk.input.insert` {#sdk.input.insert}

#### 名称

`sdk.input.insert` — 在光标的位置加上文字

#### 语法

```ts
sdk.input.insert(text: string): void
```

#### 说明

把 `text` 加在 `sdk.input.getCursor` 返回的位置。选中的文字会保留，接在新文字后面。其他行为和 `sdk.input.set` 相同。

#### 参数

- `text` (`string`)：要插入的文字。

#### 错误

- `INVALID_ARGS`：`text` 不是字符串。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 注意

- `sdk.input.set` 的注意事项也适用。

#### 示例

```js
sdk.on('ready', () => {
  sdk.input.insert('（小声）')
})
```

#### 另见

[`sdk.input.getCursor`](#sdk.input.getCursor)、[`sdk.input.setCursor`](#sdk.input.setCursor)、[`sdk.input.add`](#sdk.input.add)

### `sdk.input.clear` {#sdk.input.clear}

#### 名称

`sdk.input.clear` — 清空输入框

#### 语法

```ts
sdk.input.clear(): void
```

#### 说明

移除全部文字，和 `sdk.input.set('')` 相同。

#### 错误

没有。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 玩家打的文字无法恢复。
- `sdk.input.set` 的注意事项也适用。

#### 示例

```js
sdk.on('ready', () => {
  sdk.input.clear()
})
```

#### 另见

[`sdk.input.set`](#sdk.input.set)

### `sdk.input.focus` {#sdk.input.focus}

#### 名称

`sdk.input.focus` — 把光标放进输入框

#### 语法

```ts
sdk.input.focus(): void
```

#### 说明

让输入框取得焦点，玩家可以直接打字。这是同步调用。

#### 错误

没有。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 不是由触摸引起的调用，手机是否打开键盘未保证。
- 输入区隐藏时不会有任何作用。

#### 示例

```js
sdk.input.focus()
```

#### 另见

[`sdk.input.blur`](#sdk.input.blur)、[`sdk.input.setCursor`](#sdk.input.setCursor)

### `sdk.input.blur` {#sdk.input.blur}

#### 名称

`sdk.input.blur` — 让光标离开输入框

#### 语法

```ts
sdk.input.blur(): void
```

#### 说明

移除输入框的焦点，手机会收起键盘。文字会保留。这是同步调用。

#### 错误

没有。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 示例

```js
sdk.input.blur()
```

#### 另见

[`sdk.input.focus`](#sdk.input.focus)

### `sdk.input.getCursor` {#sdk.input.getCursor}

#### 名称

`sdk.input.getCursor` — 读取光标的位置

#### 语法

```ts
sdk.input.getCursor(): number
```

#### 说明

返回光标的位置；有选中文字时，返回选区的开头。这是同步调用。

#### 返回值

从 0 开始的数字，0 是第一个字之前。计算方式和 `String.length` 相同。

#### 错误

没有。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 示例

```js
const before = sdk.input.get().slice(0, sdk.input.getCursor())
sdk.debug.log('光标之前：', before)
```

#### 另见

[`sdk.input.setCursor`](#sdk.input.setCursor)、[`sdk.input.insert`](#sdk.input.insert)

### `sdk.input.setCursor` {#sdk.input.setCursor}

#### 名称

`sdk.input.setCursor` — 移动光标

#### 语法

```ts
sdk.input.setCursor(position: number): void
```

#### 说明

移动输入框里的光标，并取消选中。输入框不会因此取得焦点。这是同步调用。

#### 参数

- `position` (`number`)：新的位置。小数会舍去；小于 0 时是 0，超过结尾时是结尾。

#### 错误

- `INVALID_ARGS`：`position` 不是有限的数字。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 示例

```js
sdk.input.setCursor(sdk.input.get().length)
```

#### 另见

[`sdk.input.getCursor`](#sdk.input.getCursor)、[`sdk.input.focus`](#sdk.input.focus)

### `sdk.composer.hide` {#sdk.composer.hide}

#### 名称

`sdk.composer.hide` — 隐藏输入区

#### 语法

```ts
sdk.composer.hide(): void
```

#### 说明

隐藏输入框、发送与停止按钮，以及输入区的其他内容，并移除输入框的焦点。空出来的地方给消息使用。这是同步调用。输入区会一直隐藏，直到调用 `sdk.composer.show` 或页面重新加载。

#### 错误

没有。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 输入框里的文字会保留。
- `sdk.input` 和 `sdk.message.send` 仍可使用。

#### 示例

```js
sdk.composer.hide()
```

#### 另见

[`sdk.composer.show`](#sdk.composer.show)、[`sdk.composer.visible`](#sdk.composer.visible)、[使用自己的输入框](#own)

### `sdk.composer.show` {#sdk.composer.show}

#### 名称

`sdk.composer.show` — 重新显示输入区

#### 语法

```ts
sdk.composer.show(): void
```

#### 说明

在 `sdk.composer.hide` 之后显示输入区。这是同步调用。输入区已经显示时不会有任何改变；玩家阅读旧的对话时也不会。

#### 错误

没有。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 示例

```js
sdk.composer.show()
```

#### 另见

[`sdk.composer.hide`](#sdk.composer.hide)、[`sdk.composer.visible`](#sdk.composer.visible)

### `sdk.composer.visible` {#sdk.composer.visible}

#### 名称

`sdk.composer.visible` — 查询卡片是否显示输入区

#### 语法

```ts
sdk.composer.visible(): boolean
```

#### 说明

返回卡片最后的选择。这是同步调用。

#### 返回值

一开始和 `sdk.composer.show` 之后是 `true`，`sdk.composer.hide` 之后是 `false`。

#### 错误

没有。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 玩家阅读旧的对话时，输入区是隐藏的，但这个值不会改变。

#### 示例

```js
if (!sdk.composer.visible()) sdk.composer.show()
```

#### 另见

[`sdk.composer.show`](#sdk.composer.show)、[`sdk.composer.hide`](#sdk.composer.hide)

### `input:change` {#input:change}

#### 名称

`input:change` — 输入框的文字改变了

#### 语法

```ts
sdk.on('input:change', (data: string) => void)
```

#### 说明

每次文字和原本不同时发出：玩家打字、卡片写入，或页面改变文字，例如消息发送之后。事件的参数是文字本身，不是对象。

#### 参数

- `data` (`string`)：改变之后的全部文字。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 页面打开时已经在输入框里的文字，不会发出事件。用 `sdk.input.get()` 读取。
- 写入相同的文字不会发出事件。

#### 示例

```js
sdk.on('input:change', (text) => sdk.debug.log('字数：', text.length))
```

#### 另见

[`sdk.input.get`](#sdk.input.get)、[`sdk.input.set`](#sdk.input.set)
