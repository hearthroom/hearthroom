# 擴充

讀取對話使用了哪些擴充、開關作者自己的 DLC，以及開關它的世界書分組。

擴充會為卡片加上世界書、顯示規則或開場白。卡片的作者可以發布 DLC，玩家可以從工坊加上其他擴充。卡片可以用 `sdk.workshop` 配合它們。

## 依照章節打開 DLC 的內容 {#packs}

作者 DLC 的世界書可以分成幾組，例如一章一組。DLC 允許時，卡片可以隨著故事開關分組，AI 就不會在開頭知道結局。

```js
async function openChapter(name) {
  const { version, items } = await sdk.workshop.packs.get()
  const changes = []
  for (const { workshopId, canSwitch, packs } of items) {
    if (!canSwitch) continue
    for (const pack of packs) {
      if (pack.name === name && !pack.enabled) changes.push({ workshopId, packId: pack.id, enabled: true })
    }
  }
  if (changes.length) await sdk.workshop.packs.apply(version, changes)
}

sdk.on('message:done', ({ role, content }) => {
  if (role !== 'ai' || !content.includes('[第二章]')) return
  openChapter('第二章').catch((error) => sdk.debug.log('被拒絕：', error.code))
})
```

改變從下一則訊息開始生效，而且只在這段對話有效。呼叫被拒絕時，卡片必須仍然可以玩。

## DLC 列表 {#dlc-list}

頁面不會顯示這些開關的結果，所以要由卡片告訴玩家改變了什麼。

```js
const screen = sdk.stage.el()
const words = { gesture: '請再按一次。', login: '請先登入。', adult: '需要先確認年齡。', reply: '請等回覆結束。' }
const failed = (error) => { screen.textContent = words[error.data?.reason] ?? '沒有成功。' }

const draw = async () => {
  const { items, canChange } = await sdk.workshop.dlc.list()
  screen.replaceChildren()
  for (const item of items) {
    const on = item.enabled ?? item.enabledForNew
    const button = document.createElement('button')
    button.textContent = `${item.name || '擴充'}：${on ? '開' : '關'}`
    button.disabled = !canChange
    button.onclick = () => sdk.workshop.dlc.set(item.workshopId, !on, { beforeReload: () => sdk.save.set('screen', 'dlc') })
      .then(draw)
      .catch(failed)
    screen.append(button)
  }
}
draw().catch(failed)
sdk.stage.open('content')
```

有顯示規則的 DLC，必須重新載入卡片才能加上或移除。開關之後，頁面會自動重新載入。`beforeReload` 是儲存玩家目前畫面的時機。

## 常見錯誤 {#mistakes}

- **沒有 `beforeReload`。** 有顯示規則的 DLC 不會開關。
- **使用舊的 `version`。** 得到 `CONFLICT` 之後，要重新讀取分組，再決定一次。
- **沒有檢查就顯示 `name`。** 玩家還需要確認年齡時，它是空的。

## 參考 {#reference}

### `sdk.workshop.list` {#sdk.workshop.list}

#### 名稱

`sdk.workshop.list` — 列出使用中的擴充

#### 語法

```ts
sdk.workshop.list(): Promise<WorkshopMetadata>
```

#### 說明

傳回作者的 DLC，以及公開在工坊的玩家擴充。不包括玩家的私人擴充。對話開始之前，`items` 是空的，`openingSource` 是 `null`。

#### 回傳值

Promise，完成時得到物件。

- `items`：使用中的擴充。
- `items.workshopId`：擴充的識別碼。
- `items.version`：使用的版本。
- `items.kind`：作者的 DLC 是 `dlc`，玩家的擴充是 `lorebook`。
- `items.order`：玩家排列的順序，從 0 開始，中間可能有缺號。
- `openingSource`：這段對話的開場白來自哪裡：`kind` 是 `base` 時附有卡片開場白的編號 `index`；是 `workshop` 時附有 `workshopId` 和 `openingId`。無法得知時是 `null`。

#### 錯誤

- `HOST_DENIED`：這個頁面不提供這項功能。
- `NETWORK`：請求失敗。

#### 版本

- 2026-11-16 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 呼叫途中玩家換了對話時，要重新讀取。

#### 範例

```js
sdk.workshop.list()
  .then(({ items }) => sdk.debug.log(items.length, '個擴充'))
  .catch((error) => sdk.debug.log('被拒絕：', error.code))
```

#### 另見

[一張卡裡有多個 AI](contexts.md)、[`sdk.workshop.dlc.list`](#sdk.workshop.dlc.list)

### `sdk.workshop.dlc.list` {#sdk.workshop.dlc.list}

#### 名稱

`sdk.workshop.dlc.list` — 列出作者為這張卡發布的 DLC

#### 語法

```ts
sdk.workshop.dlc.list(): Promise<WorkshopDlcList>
```

#### 說明

傳回作者全部已發布的 DLC，不論是否使用中。不包括玩家的擴充。

#### 回傳值

Promise，完成時得到物件。

- `canChange`：玩家可以開關時是 `true`。沒有登入時是 `false`。
- `items`：全部的 DLC。
- `items.workshopId`：DLC 的識別碼。
- `items.name`：標題。`needsConfirmation` 是 `true` 時是空的。
- `items.summary`：簡短的說明。`needsConfirmation` 是 `true` 時是空的。
- `items.coverUrl`：圖片的網址。`needsConfirmation` 是 `true` 時是空的。
- `items.rating`：年齡分級。`needsConfirmation` 是 `true` 時是空的。
- `items.version`：版本。
- `items.kinds`：包含的內容：`lore`（世界書）、`display`（顯示規則）、`opening`（開場白）。
- `items.residentChars`：每次都會送給 AI 的字元數。
- `items.enabled`：這段對話使用中時是 `true`，對話開始之前是 `null`。
- `items.enabledForNew`：新對話會使用時是 `true`。
- `items.loaded`：顯示規則已經在這個頁面上，或沒有顯示規則時，是 `true`。
- `items.defaultAttached`：卡片預設附上時是 `true`。
- `items.needsConfirmation`：玩家必須先確認年齡時是 `true`。

#### 錯誤

- `HOST_DENIED`：這個頁面不提供這項功能。
- `NETWORK`：請求失敗。
- `UNAUTHORIZED`：玩家的登入已經失效。

#### 版本

- 2026-12-24 起提供。

能執行卡片腳本的頁面都有。

#### 範例

```js
sdk.workshop.dlc.list()
  .then(({ items }) => sdk.debug.log(items.filter((item) => item.enabled).length, '個使用中'))
  .catch((error) => sdk.debug.log('被拒絕：', error.code))
```

#### 另見

[`sdk.workshop.dlc.set`](#sdk.workshop.dlc.set)、[DLC 列表](#dlc-list)

### `sdk.workshop.dlc.set` {#sdk.workshop.dlc.set}

#### 名稱

`sdk.workshop.dlc.set` — 開關作者的 DLC

#### 語法

```ts
sdk.workshop.dlc.set(workshopId: string, enabled: boolean, options?: WorkshopDlcSetOptions): Promise<WorkshopDlcResult>
```

#### 說明

在對話裡只改變這段對話。對話開始之前，改變的是新對話的設定。

#### 參數

- `workshopId` (`string`)：來自 `sdk.workshop.dlc.list()` 的識別碼。
- `enabled` (`boolean`)：`true` 是打開，`false` 是關閉。
- `options` (`WorkshopDlcSetOptions`, 可省略)：選項。
  - `beforeReload`：儲存玩家目前畫面的函式，可以傳回 Promise。只在卡片必須重新載入時呼叫，最多 5 秒。

#### 回傳值

Promise，完成時得到物件。

- `items`：改變之後的 DLC，和 `sdk.workshop.dlc.list()` 相同。
- `applied`：每個部分在什麼時候改變。
- `applied.lore`：世界書從下一則訊息改變時是 `next_send`，其他時候是 `none`。
- `applied.display`：卡片現在要重新載入時是 `reload`，其他時候是 `none`。
- `applied.opening`：開場白從下一段對話改變時是 `next_start`，其他時候是 `none`。

#### 錯誤

- `BUSY`：`error.data.reason` 是 `set` 表示另一個開關正在進行，是 `reply` 表示正在回覆，是 `calls` 表示 `sdk.context` 的結果還沒有全部收到。
- `HOST_DENIED`：`error.data.reason` 是 `reload` 表示沒有 `beforeReload`、它失敗了或時間太長；是 `default` 表示卡片預設附上這個 DLC，而對話還沒有開始。沒有原因時，表示沒有這個 DLC，或這個頁面不提供這項功能。
- `INVALID_ARGS`：參數的格式不對。
- `NETWORK`：無法得知結果。要重新讀取列表。
- `UNAUTHORIZED`：`error.data.reason` 是 `gesture` 表示不是在點擊時呼叫，是 `login` 表示玩家沒有登入，是 `adult` 表示玩家沒有確認年齡。

#### 版本

- 2026-12-24 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- `NETWORK` 以外的錯誤，都表示沒有任何改變。
- 開關不扣積分。

#### 範例

```js
sdk.workshop.dlc.list().then(({ items }) => {
  const [first] = items
  if (!first) return
  const button = document.createElement('button')
  button.textContent = `打開${first.name}`
  button.onclick = () => sdk.workshop.dlc.set(first.workshopId, true, { beforeReload: () => sdk.save.set('screen', 'map') })
    .catch((error) => sdk.debug.log('被拒絕：', error.code, error.data?.reason))
  sdk.stage.el().append(button)
  sdk.stage.open('content')
}).catch((error) => sdk.debug.log('被拒絕：', error.code))
```

#### 另見

[`sdk.workshop.dlc.list`](#sdk.workshop.dlc.list)、[存檔與暫存](saves.md)

### `sdk.workshop.packs.get` {#sdk.workshop.packs.get}

#### 名稱

`sdk.workshop.packs.get` — 讀取使用中 DLC 的分組

#### 語法

```ts
sdk.workshop.packs.get(): Promise<WorkshopPacks>
```

#### 說明

傳回分組，不包括條目的文字。

#### 回傳值

Promise，完成時得到物件。

- `version`：分組的狀態，用於 `sdk.workshop.packs.apply`。
- `items`：使用中而且有分組的 DLC。
- `items.workshopId`：DLC 的識別碼。
- `items.canSwitch`：DLC 的作者允許卡片開關分組時是 `true`。
- `items.packs`：分組。
- `items.packs.id`：分組的識別碼。
- `items.packs.name`：標題。
- `items.packs.description`：簡短的說明，可能沒有。
- `items.packs.enabled`：分組在這段對話打開時是 `true`。
- `items.packs.defaultEnabled`：分組在新對話打開時是 `true`。
- `items.packs.residentChars`：每次都會送給 AI 的字元數。

#### 錯誤

- `HOST_DENIED`：這個頁面不提供這項功能，或對話還沒有開始。
- `NETWORK`：請求失敗。

#### 版本

- 2026-11-20 起提供。

能執行卡片腳本的頁面都有。

#### 範例

```js
sdk.workshop.packs.get()
  .then(({ items }) => sdk.debug.log(items.flatMap(({ packs }) => packs.map((pack) => pack.name))))
  .catch((error) => sdk.debug.log('被拒絕：', error.code))
```

#### 另見

[`sdk.workshop.packs.apply`](#sdk.workshop.packs.apply)、[依照章節打開 DLC 的內容](#packs)

### `sdk.workshop.packs.apply` {#sdk.workshop.packs.apply}

#### 名稱

`sdk.workshop.packs.apply` — 開關分組

#### 語法

```ts
sdk.workshop.packs.apply(version: string, changes: WorkshopPackChange[]): Promise<WorkshopPacks>
```

#### 說明

全部的改變一起完成，或全部不完成。從下一則訊息開始生效，只在這段對話有效。

#### 參數

- `version` (`string`)：上一次 `sdk.workshop.packs.get()` 或 `sdk.workshop.packs.apply()` 的 `version`。
- `changes` (`WorkshopPackChange[]`)：陣列，每個分組一個物件。不得有以下三項以外的欄位。
  - `workshopId`：DLC 的識別碼。
  - `packId`：分組的識別碼。
  - `enabled`：`true` 是打開，`false` 是關閉。

#### 回傳值

Promise，完成時得到新的狀態，和 `sdk.workshop.packs.get()` 相同。

- `version`：新的狀態。
- `items`：使用中而且有分組的 DLC。
- `items.workshopId`：DLC 的識別碼。
- `items.canSwitch`：卡片可以開關分組時是 `true`。
- `items.packs`：分組。

#### 錯誤

- `CONFLICT`：分組在 `version` 之後已經改變。要重新讀取。
- `HOST_DENIED`：這個頁面不提供這項功能、對話還沒有開始，或 DLC 不允許。
- `INVALID_ARGS`：參數的格式不對，或改變太多。
- `NETWORK`：無法得知結果。要重新讀取分組。

#### 限制

- 一次 1 到 10000 項改變。

#### 版本

- 2026-11-20 起提供。

能執行卡片腳本的頁面都有。

#### 範例

```js
sdk.workshop.packs.get().then(({ version, items }) => {
  const dlc = items.find((item) => item.canSwitch && item.packs.length)
  if (!dlc) return
  return sdk.workshop.packs.apply(version, [{ workshopId: dlc.workshopId, packId: dlc.packs[0].id, enabled: false }])
}).catch((error) => sdk.debug.log('被拒絕：', error.code))
```

#### 另見

[`sdk.workshop.packs.get`](#sdk.workshop.packs.get)、[依照章節打開 DLC 的內容](#packs)

## 型別 {#types}

```ts
interface WorkshopDlcApplied {
  display: 'reload' | 'none'
  lore: 'next_send' | 'none'
  opening: 'next_start' | 'none'
}
```

```ts
interface WorkshopDlcItem {
  workshopId: string
  name: string
  summary: string
  coverUrl: string
  rating: string
  version: number
  kinds: Array<'lore' | 'display' | 'opening'>
  residentChars: number
  enabled: boolean | null
  enabledForNew: boolean
  loaded: boolean
  defaultAttached: boolean
  needsConfirmation: boolean
}
```

```ts
interface WorkshopDlcList {
  items: WorkshopDlcItem[]
  canChange: boolean
}
```

```ts
interface WorkshopDlcResult {
  items: WorkshopDlcItem[]
  applied: WorkshopDlcApplied
}
```

```ts
interface WorkshopDlcSetOptions {
  beforeReload?: () => unknown
}
```

```ts
interface WorkshopMetadata {
  items: Array<{
    workshopId: string
    version: number
    kind: 'dlc' | 'lorebook'
    order: number
  }>
  openingSource: {
    kind: 'base'
    index: number
  } | {
    kind: 'workshop'
    workshopId: string
    openingId: string
  } | null
}
```

```ts
interface WorkshopPack {
  id: string
  name: string
  description?: string
  enabled: boolean
  defaultEnabled: boolean
  residentChars: number
}
```

```ts
interface WorkshopPackChange {
  workshopId: string
  packId: string
  enabled: boolean
}
```

```ts
interface WorkshopPacks {
  version: string
  items: Array<{
    workshopId: string
    packs: WorkshopPack[]
    canSwitch: boolean
  }>
}
```
