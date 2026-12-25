# 名字与语言

读取玩家和角色的名字与头像，并用玩家阅读的文字显示内容。

卡片的画面可以用名字称呼玩家，也可以配合页面的语言。

## 称呼玩家 {#names}

```js
const user = sdk.user.get()
const role = sdk.role.get()
const line = document.createElement('p')
line.textContent = `${role.name}向${user.nickname || '旅人'}行礼。`
sdk.stage.el().append(line)
sdk.stage.open('content')
```

名字由玩家决定，可以有任何字符，所以要用 `textContent` 放到页面上，不得使用 `innerHTML`。在人设、开场白和显示规则里，要写 `{{user}}` 和 `{{char}}`。

## 配合语言 {#language}

`locale` 是页面的语言，不是卡片的语言。卡片支持哪些语言，就要准备那些语言的文字：

```js
const words = { en: 'Bag', ja: '持ち物', ko: '가방', 'zh-Hant': '背包', 'zh-Hans': '背包' }
const { locale } = sdk.user.get()
sdk.stage.el().textContent = words[locale] ?? words.en
sdk.stage.open('content')
```

## 繁体与简体 {#chinese}

页面会用玩家的繁体或简体显示 AI 的回复。脚本写出的文字不会自动转换，`sdk.text.convert` 可以做同样的转换：

```js
const label = document.createElement('p')
sdk.stage.el().append(label)
sdk.stage.open('content')
sdk.text.ready().then(() => {
  label.textContent = sdk.text.convert('后来，雨停了。')
})
```

页面不会转换回复的下列部分：

- `title` 等属性，以及 CSS 的 `content`；
- 带有 `translate="no"` 或 class `notranslate` 的元素和其中的内容；
- 脚本放到页面上的文字。

脚本在消息里寻找文字时，必须同时寻找繁体和简体，或和经过 `sdk.text.convert` 的文字比较。

## 参考 {#reference}

### `sdk.user.get` {#sdk.user.get}

#### 名称

`sdk.user.get` — 读取玩家的名字、头像和语言

#### 语法

```ts
sdk.user.get(): { nickname: string; avatarUrl: string; locale: string }
```

#### 说明

这是同步调用。页面打开期间，数值可能改变。

#### 返回值

对象。

- `nickname`：玩家在这段对话使用的名字，可能是空的。
- `avatarUrl`：头像的网址，可能是空的。
- `locale`：页面的语言：`en`、`ja`、`ko`、`zh-Hant` 或 `zh-Hans`，可能是空的。

#### 错误

没有。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 示例

```js
const { nickname, locale } = sdk.user.get()
sdk.debug.log(nickname, locale)
```

#### 另见

[`sdk.role.get`](#sdk.role.get)、[配合语言](#language)

### `sdk.role.get` {#sdk.role.get}

#### 名称

`sdk.role.get` — 读取角色的名字和头像

#### 语法

```ts
sdk.role.get(): { name: string; avatarUrl: string }
```

#### 说明

这是同步调用。

#### 返回值

对象。

- `name`：角色的名字。
- `avatarUrl`：头像的网址，可能是空的。

#### 错误

没有。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 示例

```js
sdk.stage.el().textContent = sdk.role.get().name
sdk.stage.open('content')
```

#### 另见

[`sdk.user.get`](#sdk.user.get)

### `sdk.text.convert` {#sdk.text.convert}

#### 名称

`sdk.text.convert` — 把文字转成玩家使用的繁体或简体

#### 语法

```ts
sdk.text.convert(text: string): string
```

#### 说明

返回繁体或简体的文字，和页面显示回复的方式相同。这是同步调用。以下情形会原样返回：卡片的语言已经符合玩家、玩家不读中文，或字典还没有加载。

#### 参数

- `text` (`string`)：文字。其他的值会先转成字符串。

#### 返回值

字符串。

#### 错误

没有。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 示例

```js
sdk.text.ready().then(() => sdk.debug.log(sdk.text.convert('头发')))
```

#### 另见

[`sdk.text.ready`](#sdk.text.ready)、[繁体与简体](#chinese)

### `sdk.text.ready` {#sdk.text.ready}

#### 名称

`sdk.text.ready` — 等待 sdk.text.convert 的字典

#### 语法

```ts
sdk.text.ready(): Promise<void>
```

#### 说明

整个页面只加载一次字典。每次调用都返回同一个 Promise。

#### 返回值

Promise，在 `sdk.text.convert` 可以转换时完成；不需要转换时立刻完成。

#### 错误

没有。

#### 版本

- 2026-10-06 起提供。

能运行卡片脚本的页面都有。

#### 示例

```js
sdk.text.ready().then(() => sdk.debug.log('可以转换了'))
```

#### 另见

[`sdk.text.convert`](#sdk.text.convert)
