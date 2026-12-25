# 分享連結

產生連結，讓卡片知道朋友選了什麼；為連結畫出 QR code；收集朋友的回答。

分享連結打開卡片時，會帶著一個分享碼。朋友的卡片讀取分享碼，就能從那裡接著進行，例如「你的朋友選了狼，你呢？」。

## 傳送分享碼 {#context}

```js
const from = sdk.share.context
const line = document.createElement('p')
const names = { wolf: '狼', fox: '狐狸' }
line.textContent = names[from] ? `你的朋友選了${names[from]}，你呢？` : '你是哪一種動物？'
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

- 分享碼有 1 到 64 個字元，可以使用英文字母、數字、`.`、`_` 和 `-`，第一個必須是字母或數字。
- 任何人都可以在網址裡寫入分享碼。只接受卡片認得的分享碼，如同上面的 `names[from]`。
- AI 看不到分享碼。需要讓 AI 知道時，要送出訊息。
- 連結帶有分享者的邀請，卡片不必處理。

測試時，用「試玩草稿」打開草稿，再於頁面的網址加上 `share=wolf`。

## 收集回答 {#answers}

朋友也可以回答問題，分享的玩家會看到各選項有幾個人選。問題是 [`sharedState`](shared.md#declare) 裡帶有 `"share": true` 的投票。

```js
const stage = sdk.stage.el()
const poll = sdk.share.poll
if (poll) {
  for (const option of poll.options) {
    const button = document.createElement('button')
    button.textContent = option
    button.onclick = () => sdk.share.respond(option)
      .then(() => { stage.textContent = '謝謝！' })
      .catch((error) => { stage.textContent = error.code === 'UNAUTHORIZED' ? '登入後才能回答。' : '沒有成功。' })
    stage.append(button)
  }
} else {
  sdk.share.results().then((results) => {
    stage.textContent = results.map(({ context, total }) => `${context}：${total} 個回答`).join('、') || '還沒有分享過連結。'
  }).catch((error) => { stage.textContent = '這裡沒有結果。'; sdk.debug.log('沒有讀到：', error.code) })
}
sdk.stage.open('content')
```

卡片不會知道是誰分享、誰回答。有 3 位朋友回答之後才有 `counts`，每天更新一次。

## 常見錯誤 {#mistakes}

- **點擊之後，在 `await` 完成後才產生連結。** 瀏覽器會拒絕分享。`sdk.share.tallyLink` 的連結必須在點擊之前準備好。
- **用 `innerHTML` 把分享碼放到頁面上，或直接相信它。** 要和卡片自己的列表比較。
- **分享私人的卡片。** 朋友打不開。要讀取 `sdk.share.audience`。

## 參考 {#reference}

### `sdk.share.enabled` {#sdk.share.enabled}

#### 名稱

`sdk.share.enabled` — 查詢分享碼能不能使用

#### 語法

```ts
sdk.share.enabled: boolean
```

#### 說明

連結可以帶分享碼時是 `true`。是 `false` 時，`sdk.share.link` 仍然會傳回連結，只是沒有分享碼。

#### 錯誤

沒有。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 範例

```js
sdk.debug.log(sdk.share.enabled)
```

#### 另見

[`sdk.share.link`](#sdk.share.link)

### `sdk.share.context` {#sdk.share.context}

#### 名稱

`sdk.share.context` — 打開卡片時帶來的分享碼

#### 語法

```ts
sdk.share.context: string | null
```

#### 說明

字串。頁面不是由帶有正確分享碼的連結打開時是 `null`；頁面是為了閱讀舊的對話而打開時也是 `null`。

#### 錯誤

沒有。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 頁面打開期間，這個值不會改變，換到另一段對話之後也一樣。

#### 範例

```js
sdk.debug.log(sdk.share.context)
```

#### 另見

[`sdk.share.link`](#sdk.share.link)、[傳送分享碼](#context)

### `sdk.share.audience` {#sdk.share.audience}

#### 名稱

`sdk.share.audience` — 誰能打開這張卡片的連結

#### 語法

```ts
sdk.share.audience: ShareAudience | null
```

#### 說明

`author` 表示只有作者能打開，`link` 表示有連結的人都能打開，`public` 表示已經公開在網站上。頁面不知道時是 `null`。

#### 錯誤

沒有。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 範例

```js
if (sdk.share.audience === 'author') sdk.debug.log('朋友還不能打開這張卡片')
```

#### 另見

[`sdk.share.link`](#sdk.share.link)

### `sdk.share.poll` {#sdk.share.poll}

#### 名稱

`sdk.share.poll` — 朋友可以回答的問題

#### 語法

```ts
sdk.share.poll: SharePoll | null
```

#### 說明

頁面由 `sdk.share.tallyLink` 的連結打開時，是有 `key` 和 `options` 的物件；其他時候是 `null`，包括頁面是為了閱讀舊的對話而打開時。一個問題最多 12 個選項。

#### 錯誤

沒有。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 範例

```js
sdk.debug.log(sdk.share.poll?.options)
```

#### 另見

[`sdk.share.respond`](#sdk.share.respond)、[收集回答](#answers)

### `sdk.share.link` {#sdk.share.link}

#### 名稱

`sdk.share.link` — 產生分享連結

#### 語法

```ts
sdk.share.link(context?: string): string
```

#### 說明

這是同步呼叫，所以可以在點擊時把連結直接交給 `navigator.share`。

#### 參數

- `context` (`string`, 可省略)：分享碼。省略時，連結以一般的方式打開卡片。

#### 回傳值

卡片的網址，帶有玩家的邀請。

#### 錯誤

- `HOST_DENIED`：這個頁面沒有卡片的網址。
- `SHARE_CONTEXT_INVALID`：分享碼不合規則。

#### 版本

- 2026-10-25 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 玩家的邀請可能在頁面啟動之後才到。需要重新產生連結時，會發出 `share:change`。

#### 範例

```js
try {
  sdk.debug.log(sdk.share.link('wolf'))
} catch (error) {
  sdk.debug.log('沒有連結：', error.code)
}
```

#### 另見

[`share:change`](#share:change)、[`sdk.share.qr`](#sdk.share.qr)、[`sdk.share.tallyLink`](#sdk.share.tallyLink)

### `sdk.share.qr` {#sdk.share.qr}

#### 名稱

`sdk.share.qr` — 畫出 QR code

#### 語法

```ts
sdk.share.qr(text: string): Promise<ShareQr>
```

#### 說明

傳回可以用於 SVG 的路徑。

#### 參數

- `text` (`string`)：QR code 的文字，1 到 1024 個字元。

#### 回傳值

Promise，完成時得到物件。

- `size`：每一邊有幾格。
- `path`：黑色格子的路徑，用於 `viewBox` 是 `0 0 size size` 的 SVG。

#### 錯誤

- `HOST_DENIED`：這個頁面不能畫。
- `INVALID_ARGS`：`text` 不是字串、是空的或太長。
- `NETWORK`：繪製失敗。

#### 版本

- 2026-10-25 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 路徑沒有留白。周圍要留四格白色，手機才能讀取。

#### 範例

```js
async function draw() {
  const { size, path } = await sdk.share.qr(sdk.share.link('wolf'))
  sdk.stage.el().innerHTML = `<svg viewBox="-4 -4 ${size + 8} ${size + 8}" width="200"><rect x="-4" y="-4" width="100%" height="100%" fill="#fff"/><path d="${path}" fill="#000"/></svg>`
  sdk.stage.open('content')
}
draw().catch((error) => sdk.debug.log('沒有 QR code：', error.code))
```

#### 另見

[`sdk.share.link`](#sdk.share.link)

### `sdk.share.tallyLink` {#sdk.share.tallyLink}

#### 名稱

`sdk.share.tallyLink` — 產生會收集回答的分享連結

#### 語法

```ts
sdk.share.tallyLink(context: string, pollKey: string): Promise<string>
```

#### 說明

分享碼和問題都相同時，會傳回同一條連結。一條連結收集回答 90 天。

#### 參數

- `context` (`string`)：分享碼，朋友的卡片用 `sdk.share.context` 讀取。
- `pollKey` (`string`)：`sharedState` 裡帶有 `"share": true` 的投票名稱。

#### 回傳值

Promise，完成時得到網址。

#### 錯誤

- `HOST_DENIED`：這個頁面不能產生連結：卡片從來沒有投稿、玩家正在閱讀舊的對話，或頁面不提供這項功能。
- `LIMIT_REACHED`：玩家在 24 小時內已經為這張卡產生 20 條連結。
- `NETWORK`：請求失敗。
- `NOT_DECLARED`：卡片沒有這個投票，或投票沒有 `"share": true`。
- `NOT_ELIGIBLE`：玩家還沒有玩過這張卡。
- `RATE_LIMITED`：短時間內請求太多次。
- `SHARED_DISABLED`：作者或平台暫停了共用資料。
- `SHARE_CONTEXT_INVALID`：分享碼不合規則。
- `UNAUTHORIZED`：玩家沒有登入。

#### 限制

- 每位玩家在 24 小時內，每張卡最多 20 條新連結。
- 每位玩家每分鐘最多寫入 30 次。全部卡片的投票、計數、新分享連結和回答合併計算。

#### 版本

- 2026-10-25 起提供。

能執行卡片腳本的頁面都有。

#### 範例

```js
let url = ''
sdk.share.tallyLink('chapter-1', 'p1-4')
  .then((made) => { url = made; sdk.debug.log(url) })
  .catch((error) => sdk.debug.log('沒有連結：', error.code))
```

#### 另見

[`sdk.share.results`](#sdk.share.results)、[`sdk.share.poll`](#sdk.share.poll)、[收集回答](#answers)

### `sdk.share.respond` {#sdk.share.respond}

#### 名稱

`sdk.share.respond` — 回答連結帶來的問題

#### 語法

```ts
sdk.share.respond(option: string): Promise<{ ok: true }>
```

#### 說明

儲存朋友的回答。再呼叫一次會改變回答。連結的回答不計入 [`sdk.shared.vote`](shared.md#sdk.shared.vote) 的票數。

#### 參數

- `option` (`string`)：`sdk.share.poll.options` 的其中一個。

#### 回傳值

Promise，完成時得到物件。

- `ok`：`true`。

#### 錯誤

- `HOST_DENIED`：頁面不是由帶有問題的連結打開，或玩家正在閱讀舊的對話。
- `INVALID_ARGS`：`option` 不是字串。
- `LIMIT_REACHED`：朋友今天已經改變回答 10 次。
- `NETWORK`：請求失敗。
- `NOT_DECLARED`：卡片已經沒有這個問題。
- `NOT_ELIGIBLE`：玩家回答的是自己的連結，或還沒有玩過這張卡。
- `OPTION_INVALID`：問題沒有這個選項。
- `RATE_LIMITED`：短時間內請求太多次。
- `SHARED_DISABLED`：作者或平台暫停了共用資料。
- `UNAUTHORIZED`：玩家沒有登入。

#### 限制

- 每條連結每天最多改變 10 次。
- 每位玩家每分鐘最多寫入 30 次。全部卡片的投票、計數、新分享連結和回答合併計算。

#### 版本

- 2026-10-25 起提供。

能執行卡片腳本的頁面都有。

#### 範例

```js
if (sdk.share.poll) {
  sdk.share.respond(sdk.share.poll.options[0]).catch((error) => sdk.debug.log('沒有存成：', error.code))
}
```

#### 另見

[`sdk.share.poll`](#sdk.share.poll)、[`sdk.share.results`](#sdk.share.results)

### `sdk.share.results` {#sdk.share.results}

#### 名稱

`sdk.share.results` — 讀取玩家自己的連結收到的回答

#### 語法

```ts
sdk.share.results(): Promise<ShareResult[]>
```

#### 說明

傳回玩家為這張卡產生的最新 50 條連結，最新的在前。

#### 回傳值

Promise，完成時得到陣列。

- `context`：連結的分享碼。
- `pollKey`：問題的名稱。
- `total`：有幾位朋友回答，一直是最新的。
- `counts`：各選項有幾個人選。回答少於 3 人時是 `null`。
- `updatedAt`：`counts` 是哪一天的，或 `null`。

#### 錯誤

- `HOST_DENIED`：這個頁面不提供這項功能。
- `NETWORK`：請求失敗。
- `RATE_LIMITED`：短時間內請求太多次。
- `SHARED_DISABLED`：作者或平台暫停了共用資料。
- `UNAUTHORIZED`：玩家沒有登入。

#### 版本

- 2026-10-25 起提供。

能執行卡片腳本的頁面都有。

#### 範例

```js
sdk.share.results()
  .then((results) => sdk.debug.log(results.length, '條連結'))
  .catch((error) => sdk.debug.log('沒有讀到：', error.code))
```

#### 另見

[`sdk.share.tallyLink`](#sdk.share.tallyLink)

### `share:change` {#share:change}

#### 名稱

`share:change` — sdk.share 的內容改變了

#### 語法

```ts
sdk.on('share:change', () => void)
```

#### 說明

玩家的邀請在頁面啟動之後才到時發出。在這之前產生的連結沒有邀請。

#### 版本

- 2026-10-25 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- `sdk.share.context` 不會改變。

#### 範例

```js
let url = ''
const make = () => { try { url = sdk.share.link('wolf') } catch (error) { url = '' } }
make()
sdk.on('share:change', make)
```

#### 另見

[`sdk.share.link`](#sdk.share.link)

## 型別 {#types}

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
