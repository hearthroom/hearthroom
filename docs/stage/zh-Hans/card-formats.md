# 卡片格式

卡片格式会改变什么，以及怎么把其他平台的卡片搬过来。

卡片格式说明样式是照哪个平台的写法写的。它会改变[显示规则](rules.md)里的样式怎么套用，以及页面能不能是浅色。AI 读到的内容不受影响。

导入时会自动设置格式。新卡片只有在页面要跟着玩家的深浅色设置时，才需要设置格式。

## 有哪些格式 {#formats}

`rules.json` 的 `cardFormat`：

| `cardFormat` | 显示规则里的样式 | 深浅色 | 代码块里的整份 HTML 文档 |
|---|---|---|---|
| 空白，或 `mmd` | 套用到整个页面 | 一律深色 | 内容画在消息里 |
| `tavern` | 只套用在消息里 | 跟着玩家的设置 | 在自己的框里运行 |
| `fengyue` | 套用到整个页面 | 跟着玩家的设置 | 内容画在消息里 |

- 其他值一律当成 `mmd`。
- 使用 `tavern` 时，页面会在每个选择器前面加上 `.mes_text `。`p { … }` 改变的是消息里的段落，`body { … }` 没有作用。
- 使用 `fengyue` 时，点开场选项会直接发送。见[开场选项](opening.md#choices)。
- 不论哪种格式，[卡片样式](styles.md#card-css)都套用到整个页面。

新卡片要跟着玩家的深浅色设置时，在 `rules.json` 设置 `"cardFormat": "tavern"`，并把页面的样式都写在[卡片样式](styles.md#card-css)。外观固定的卡片不需要格式，直接[设置颜色](styles.md)。

## 从 SillyTavern 搬来的卡片 {#tavern}

在编辑器或用[命令行工具](https://cli.hearthroom.club)导入卡片的 PNG 或 JSON 文件。人设、开场白、世界书和正则脚本都会带过来，格式会设成 `tavern`。

代码块里的整份文档会在自己的框里运行，并已加载 jQuery、jQuery UI、Lodash 和 Font Awesome。框里没有 `sdk`。

## 从 MMD 搬来的卡片 {#mmd}

导入规则文件、世界书和人设。规则文件里的字段：

| 字段 | 变成 |
|---|---|
| `chatVersion: 1` | 使用沙箱聊天页的卡片。较旧的文件使用传统聊天页。 |
| `statusbar` | [功能栏](rules.md#function-bar) |
| `beginning` | 开场白 |
| `regex_scripts` | 显示规则。不会带过来的字段：`trimStrings`、`markdownOnly`、`promptOnly`、`runOnEdit`、`substituteRegex`、`minDepth`、`maxDepth`。 |
| `pageDepth` | 功能栏在传统聊天页的层级。沙箱聊天页不使用。 |

为 MMD 沙箱页写的脚本在这里也能运行，`sdk` 和 `data-chat` 的名称都相同。输入区有以下差异：

- 快捷按钮、发送键、模型按钮和“更多”按钮是带有 `role="button"` 的 `div`。`button[data-chat="send"]` 和 `:disabled` 找不到任何元素。
- 快捷按钮的名称在 `data-shortcut`。`[data-action="model"]` 只会是模型按钮。
- 模型按钮和发送键各有两个，分别给收起和展开的输入框使用。`document.querySelector` 返回第一个。
- 元素之间的层数比较多。在 MMD 有效的 `>` 或 `+` 选择器，在这里可能找不到元素。
- 没有 `instruction-bar`、`instruction-chip`、`instruction-back` 和 `assistant-tip`。

## 从 AI 风月搬来的卡片 {#fengyue}

在编辑器导入卡片。卡片原本的页面样式会放进[卡片样式](styles.md#card-css)，详细介绍会变成[开场网页](opening.md)。

卡片样式认得风月各部分的名称，会套用到这里对应的部分：

| 选择器 | 部分 |
|---|---|
| `#customized-answer-content` | AI 消息的气泡 |
| `#customized-question-content` | 玩家消息的气泡 |
| `#ai-chat-input` | 输入框 |
| `#ai-send-button` | 发送键 |

只有卡片样式会这样做。写在显示规则里时，这些选择器找不到任何元素，除非那条规则设置了 `"cssDialect": "fengyue"`。

## 只设置一条规则的格式 {#dialect}

显示规则可以有 `cssDialect` 字段，值是 `tavern`、`mmd` 或 `fengyue`。那条规则里的样式会照那个平台的写法处理，不受卡片格式影响。导入时会自动设置，新规则不需要。

使用 `fengyue` 时，`!important` 会被移除，`.dark` 表示深色页面，给 `body`、`html` 和 `:root` 的规则会略过。

## 其他平台的选择器 {#selectors}

以下是其他平台的 class 和 id，页面上也有，让原本的样式能继续使用：`.mes`、`.mes_text`、`#msglistview`、`#scrollview`、`.chat-scope-box`、`#chat`。

新卡片要使用 [`data-chat` 的名称](layout.md#nodes)。

## 常见错误 {#mistakes}

- **在 `tavern` 卡片的显示规则里改整页样式。** 那些样式只会套用在消息里。要写在卡片样式。
- **自己设置页面的 `data-theme`。** 它由平台设置，会被改回来。要选择格式，或设置颜色。
- **画面正常的卡片，又去改它的格式。** 样式的套用方式会跟着改变。只有画面不对时才需要改。
