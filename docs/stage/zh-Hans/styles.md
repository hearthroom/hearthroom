# 样式与颜色

卡片的样式写在哪里、哪一个优先，以及改变气泡、输入框和背景的变量。

卡片用 CSS 改变聊天页的外观。大部分卡片只需要下面八个变量。

## 卡片样式 {#card-css}

卡片样式写在 `card.css`，或编辑器的“卡片样式”。文件里只有 CSS，不加 `<style>` 标签，最大 512 KiB。

```css
.canvas-root {
  --lt-canvas-bg: #121b28;
  --lt-canvas-bubble-ai-bg: #243447;
  --lt-canvas-bubble-user-bg: #37465b;
  --lt-canvas-bubble-fg: #f2f2f5;
  --lt-canvas-composer-field-bg: #1e2938;
  --lt-canvas-send-bg: #355a7c;
  --lt-canvas-accent: #8fc9ff;
  --lt-canvas-font: system-ui, sans-serif;
}
```

| 变量 | 改变的部分 |
|---|---|
| `--lt-canvas-bg` | 对话的背景，没有显示背景图时 |
| `--lt-canvas-bubble-ai-bg` | AI 消息的气泡 |
| `--lt-canvas-bubble-user-bg` | 玩家消息的气泡 |
| `--lt-canvas-bubble-fg` | 两种气泡里的文字 |
| `--lt-canvas-composer-field-bg` | 输入框 |
| `--lt-canvas-send-bg` | 发送键，可以发送消息时 |
| `--lt-canvas-accent` | 标记和选中的项目 |
| `--lt-canvas-font` | 页面的字体 |

这些变量在传统聊天页也有效。必须写在 `.canvas-root`。

## 哪一个样式优先 {#order}

从弱到强：

1. 平台的样式
2. 卡片样式
3. [显示规则](rules.md)里的样式

后面的一组一定优先，不论选择器怎么写。所以卡片不需要 `!important`；写在卡片样式里时会被移除。

同一组里面依照 CSS 原本的规则。

## 改变其中一个部分 {#parts}

没有变量的部分，用 [`data-chat` 的名称](layout.md#nodes)寻找：

```css
[data-chat="message"][data-from="ai"] [data-chat="message-body"] {
  border-left: 3px solid #8fc9ff;
}
[data-chat="header"] {
  letter-spacing: 1px;
}
```

## 深色与浅色 {#theme}

格式是 [`tavern` 或 `fengyue`](card-formats.md#formats) 的卡片跟着玩家的设置，其他卡片一律是深色。页面的 `data-theme` 属性说明目前是哪一种：

```css
[data-chat="root"][data-theme="dark"] { --my-paper: #121b28; --my-ink: #f2f2f5; }
[data-chat="root"][data-theme="light"] { --my-paper: #f4efe6; --my-ink: #2b2118; }
.canvas-root {
  --lt-canvas-bg: var(--my-paper);
  --lt-canvas-bubble-ai-bg: var(--my-paper);
  --lt-canvas-bubble-user-bg: var(--my-paper);
  --lt-canvas-bubble-fg: var(--my-ink);
}
```

`--my-` 开头的变量是卡片自己取的名称。`--lt-canvas-` 开头的变量必须单独写在 `.canvas-root`：加上 `[data-theme="light"]` 之类的条件时，页面会继续使用原本的值。

用自己的颜色画画面的脚本，要在 `theme:change` 时重新画。

## 手机与电脑 {#size}

`--rpx` 是会随页面宽度改变的长度，等于页面宽度的 1/750；页面宽度在 961 像素以上时，固定是半个像素。`calc(750 * var(--rpx))` 是手机的整个宽度。

```css
.card-panel {
  width: calc(690 * var(--rpx));
  font-size: 15px;
}
@media (min-width: 961px) {
  .card-panel { width: 420px; }
}
```

`card-panel` 代表卡片自己的元素。字号要用 `px`，小手机上才看得清楚。

## 给自己元素用的颜色 {#chat-vars}

以下变量在深色和浅色页面各有一个值。卡片的元素使用它们，两种页面都适合：

```js
const note = document.createElement('p')
note.textContent = '潮水正在上涨。'
note.style.cssText = 'padding: 12px; border-radius: 8px; background: var(--chat-surface); color: var(--chat-text); border: 1px solid var(--chat-border)'
sdk.stage.el().append(note)
sdk.stage.open('content')
```

其中一些也会改变平台部分的颜色，表里会注明。气泡和输入区只使用前面 `--lt-canvas-` 开头的变量。卡片要在 `[data-chat="root"]` 改变这些值。

| 名称 | 说明 |
|---|---|
| `--chat-bg` | 背景。作者舞台也使用。 |
| `--chat-surface` | 面板。[状态面板和选项按钮](rules.md#blocks)也使用。 |
| `--chat-text` | 文字。状态面板和选项按钮也使用。 |
| `--chat-text-muted` | 次要文字。状态面板的项目名称也使用。 |
| `--chat-border` | 线条。状态面板和选项按钮也使用。 |
| `--chat-accent` | 强调色。状态面板的进度条和对话框的确认按钮也使用。 |
| `--chat-bubble-user-bg` | 默认值和 `--chat-bg` 相同。平台的气泡不使用它。 |
| `--chat-bubble-ai-bg` | 默认值和 `--chat-bg` 相同。平台的气泡不使用它。 |
| `--chat-bubble-text` | 默认值和 `--chat-text` 相同。平台的气泡不使用它。 |
| `--chat-share-pick-bg` | 选中的项目。 |
| `--chat-composer-bg` | 输入区的背景。 |
| `--chat-composer-text` | 输入区的文字。 |
| `--chat-shortcut-bg` | 快捷按钮。 |
| `--chat-shortcut-text` | 快捷按钮的文字。 |
| `--chat-input-bg` | 输入框。 |
| `--chat-input-text` | 输入框的文字。 |
| `--chat-input-placeholder` | 空白输入框的提示文字。 |
| `--chat-input-border` | 输入框的边线。 |
| `--chat-modal-bg` | 对话框。平台在发送消息前询问的对话框也使用。 |
| `--chat-modal-surface` | 对话框里的面板。状态面板的标签也使用。 |
| `--chat-modal-text` | 对话框的文字，平台的对话框也使用。 |
| `--chat-modal-muted` | 对话框的次要文字，平台的对话框也使用。 |
| `--chat-modal-accent` | 对话框的强调色。 |
| `--chat-modal-input-bg` | 对话框里的输入框。 |
| `--chat-modal-input-text` | 对话框里输入框的文字。 |
| `--chat-modal-cancel-bg` | 取消按钮。 |
| `--chat-modal-btn-bg` | 对话框的按钮，平台的对话框也使用。 |
| `--chat-modal-btn-border` | 对话框按钮的边线，平台的对话框也使用。 |
| `--chat-more-item-bg` | 菜单的项目。和 `--chat-modal-surface` 相同。 |
| `--chat-viewport-height` | 页面的高度，单位是 `px`。由平台设置，卡片不得修改。 |

## 常见错误 {#mistakes}

- **改 `--chat-bubble-ai-bg`，想改变气泡的颜色。** 气泡不使用这个变量。要改 `--lt-canvas-bubble-ai-bg`。
- **把变量写在 `:root`。** 页面在更里层设置了自己的值。要写在 `.canvas-root` 或 `[data-chat="root"]`。
- **只改背景。** 文字可能会看不清楚。文字颜色要一起设置，浅色页面也要看过。
- **用 `*` 改变所有元素。** 平台的按钮也会跟着改变。要指定元素。

## 参考 {#reference}

### `theme:change` {#theme:change}

#### 名称

`theme:change` — 页面在深色与浅色之间切换了

#### 语法

```ts
sdk.on('theme:change', () => void)
```

#### 说明

玩家改变设置之后发出。这时页面的 `data-theme` 已经是新的值。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 注意

- 一律是深色的卡片不会收到这个事件。
- 页面打开时不会发出。第一次要在脚本里读取 `data-theme`。

#### 示例

```js
const page = document.querySelector('[data-chat="root"]')
const draw = () => {
  sdk.stage.el().textContent = page.dataset.theme === 'light' ? '白天' : '夜晚'
}
draw()
sdk.stage.open('content')
sdk.on('theme:change', draw)
```

#### 另见

[深色与浅色](#theme)、[有哪些格式](card-formats.md#formats)
