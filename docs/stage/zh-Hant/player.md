# 名字與語言

讀取玩家和角色的名字與頭像，並用玩家閱讀的文字顯示內容。

卡片的畫面可以用名字稱呼玩家，也可以配合頁面的語言。

## 稱呼玩家 {#names}

```js
const user = sdk.user.get()
const role = sdk.role.get()
const line = document.createElement('p')
line.textContent = `${role.name}向${user.nickname || '旅人'}行禮。`
sdk.stage.el().append(line)
sdk.stage.open('content')
```

名字由玩家決定，可以有任何字元，所以要用 `textContent` 放到頁面上，不得使用 `innerHTML`。在人設、開場白和顯示規則裡，要寫 `{{user}}` 和 `{{char}}`。

## 配合語言 {#language}

`locale` 是頁面的語言，不是卡片的語言。卡片支援哪些語言，就要準備那些語言的文字：

```js
const words = { en: 'Bag', ja: '持ち物', ko: '가방', 'zh-Hant': '背包', 'zh-Hans': '背包' }
const { locale } = sdk.user.get()
sdk.stage.el().textContent = words[locale] ?? words.en
sdk.stage.open('content')
```

## 繁體與簡體 {#chinese}

頁面會用玩家的繁體或簡體顯示 AI 的回覆。腳本寫出的文字不會自動轉換，`sdk.text.convert` 可以做同樣的轉換：

```js
const label = document.createElement('p')
sdk.stage.el().append(label)
sdk.stage.open('content')
sdk.text.ready().then(() => {
  label.textContent = sdk.text.convert('後來，雨停了。')
})
```

頁面不會轉換回覆的下列部分：

- `title` 等屬性，以及 CSS 的 `content`；
- 帶有 `translate="no"` 或 class `notranslate` 的元素和其中的內容；
- 腳本放到頁面上的文字。

腳本在訊息裡尋找文字時，必須同時尋找繁體和簡體，或和經過 `sdk.text.convert` 的文字比較。

## 參考 {#reference}

### `sdk.user.get` {#sdk.user.get}

#### 名稱

`sdk.user.get` — 讀取玩家的名字、頭像和語言

#### 語法

```ts
sdk.user.get(): { nickname: string; avatarUrl: string; locale: string }
```

#### 說明

這是同步呼叫。頁面打開期間，數值可能改變。

#### 回傳值

物件。

- `nickname`：玩家在這段對話使用的名字，可能是空的。
- `avatarUrl`：頭像的網址，可能是空的。
- `locale`：頁面的語言：`en`、`ja`、`ko`、`zh-Hant` 或 `zh-Hans`，可能是空的。

#### 錯誤

沒有。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 範例

```js
const { nickname, locale } = sdk.user.get()
sdk.debug.log(nickname, locale)
```

#### 另見

[`sdk.role.get`](#sdk.role.get)、[配合語言](#language)

### `sdk.role.get` {#sdk.role.get}

#### 名稱

`sdk.role.get` — 讀取角色的名字和頭像

#### 語法

```ts
sdk.role.get(): { name: string; avatarUrl: string }
```

#### 說明

這是同步呼叫。

#### 回傳值

物件。

- `name`：角色的名字。
- `avatarUrl`：頭像的網址，可能是空的。

#### 錯誤

沒有。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 範例

```js
sdk.stage.el().textContent = sdk.role.get().name
sdk.stage.open('content')
```

#### 另見

[`sdk.user.get`](#sdk.user.get)

### `sdk.text.convert` {#sdk.text.convert}

#### 名稱

`sdk.text.convert` — 把文字轉成玩家使用的繁體或簡體

#### 語法

```ts
sdk.text.convert(text: string): string
```

#### 說明

傳回繁體或簡體的文字，和頁面顯示回覆的方式相同。這是同步呼叫。以下情形會原樣傳回：卡片的語言已經符合玩家、玩家不讀中文，或字典還沒有載入。

#### 參數

- `text` (`string`)：文字。其他的值會先轉成字串。

#### 回傳值

字串。

#### 錯誤

沒有。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 範例

```js
sdk.text.ready().then(() => sdk.debug.log(sdk.text.convert('頭髮')))
```

#### 另見

[`sdk.text.ready`](#sdk.text.ready)、[繁體與簡體](#chinese)

### `sdk.text.ready` {#sdk.text.ready}

#### 名稱

`sdk.text.ready` — 等待 sdk.text.convert 的字典

#### 語法

```ts
sdk.text.ready(): Promise<void>
```

#### 說明

整個頁面只載入一次字典。每次呼叫都傳回同一個 Promise。

#### 回傳值

Promise，在 `sdk.text.convert` 可以轉換時完成；不需要轉換時立刻完成。

#### 錯誤

沒有。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 範例

```js
sdk.text.ready().then(() => sdk.debug.log('可以轉換了'))
```

#### 另見

[`sdk.text.convert`](#sdk.text.convert)
