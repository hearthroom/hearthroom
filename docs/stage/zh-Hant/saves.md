# 存檔與暫存

用 `sdk.save` 保留玩家的進度，換裝置也接得上；用 `sdk.cache` 暫存這次開啟頁面才需要的值。

## 該用哪一個 {#which-one}

| 要保留的東西 | 使用 | 保留多久 |
|---|---|---|
| 進度、設定、已解鎖的內容 | `sdk.save` | 直到卡片自己刪除。玩家換裝置、你更新卡片之後都還在。 |
| 可以重新算出來的值 | `sdk.cache` | 直到頁面重新整理或關閉。 |
| AI 在回覆裡改動的數值 | `sdk.state` | 跟著每一則訊息，重寫或分支時會一起變。 |
| 對話本身 | `sdk.archive` | 平台會保存。`sdk.archive` 用來列出、複製和開啟對話。 |

每張卡、每位玩家的 `sdk.save` 最多 10 個 key，全部加起來 1 MiB，單一 key 可以用滿。

## 打開卡片時讀進度，每次改動後存檔 {#keep-progress}

腳本開始執行時，存檔已經準備好，第一行就能讀。不能使用存檔時，讀取會丟出錯誤，所以要放在 `try` 裡。

```js
const START = { level: 1, coins: 0 }

function load() {
  try {
    return { ...START, ...sdk.save.get('progress') }
  } catch (error) {
    return { ...START }
  }
}

let progress = load()
let saving = Promise.resolve()

function earn(coins) {
  const next = { ...progress, coins: progress.coins + coins }
  progress = next
  saving = saving
    .then(() => sdk.save.set('progress', next))
    .catch((error) => sdk.debug.log('沒有存成：', error.code))
}

earn(10)
```

每次存檔都等前一次完成，因為同一個 key 重疊存檔時平台留下哪一個值[未保證](#sdk.save.set)。每次改變都建立新的物件，因為 `sdk.save` 會保留傳入的那個物件；直接修改它，等於在存檔之前就改了已存的值。以 `START` 為底再疊上存檔，之後新增欄位時，舊存檔也會有預設值。

## 經常存檔又不超過次數上限 {#save-often}

`sdk.save.set` 在 60 秒內最多呼叫 60 次。一秒內會變很多次的內容，等它停下來再存一次；玩家離開時則立刻存。

```js
let draft = null
let timer = 0
let saving = false
let due = false

async function saveNow() {
  clearTimeout(timer)
  if (saving) {
    due = true
    return
  }
  if (draft === null) return
  const value = draft
  let retry = false
  draft = null
  due = false
  saving = true
  try {
    await sdk.save.set('sketch', value)
  } catch (error) {
    sdk.debug.log('沒有存成：', error.code)
    if (['NETWORK', 'RATE_LIMITED'].includes(error.code)) {
      draft ??= value
      retry = true
    }
  }
  saving = false
  if (retry) {
    clearTimeout(timer)
    timer = setTimeout(saveNow, 10000)
  } else if (due) {
    saveNow()
  }
}

function saveSoon(value) {
  draft = value
  clearTimeout(timer)
  timer = setTimeout(saveNow, 1500)
}

sdk.on('back', saveNow)
document.addEventListener('visibilitychange', () => {
  if (document.hidden) saveNow()
})

saveSoon({ strokes: 3 })
```

同一個 key 的兩次存檔不會重疊。上一次還沒完成時呼叫 `saveNow`，只會記下還要再存一次，等上一次完成就立刻送出最新的值。玩家在存檔途中離開時也是這樣處理。

因為網路或次數上限而失敗時，10 秒後會用最新的內容再存一次。其他錯誤再試也一樣會失敗，所以不重試。

玩家離開時，頁面可能在存檔送達之前就關閉；還在等上一次完成的值，這時就不會送出。重要的步驟做完就存，離開時的兩個處理只用來補上剩下的部分。

## 每段對話各有自己的進度 {#per-conversation}

玩家可以用同一張卡開好幾段對話，這些對話共用同一份存檔。要讓每段對話各有進度，就把它們放在同一個 key 裡，用對話的 id 區分。

對話不一定會一直留著：玩家可以刪掉它，沒有留下內容的對話也不會出現在清單裡。如果進度很重要，例如一座農場或一場戰役，就改存成固定的幾格（像 `slot-1`、`slot-2`），每格記下玩家認得的資訊，讓玩家自己選要接哪一格。以對話區分，適合丟了也不可惜的進度。

```js
let saving = Promise.resolve()

async function write(value) {
  const { items } = await sdk.archive.list()
  const current = items.find((item) => item.isCurrent)
  if (!current) return
  const all = sdk.save.get('by-conversation') || {}
  await sdk.save.set('by-conversation', { ...all, [current.id]: value })
}

function saveHere(value) {
  saving = saving
    .then(() => write(value))
    .catch((error) => sdk.debug.log('沒有存成：', error.code))
}

saveHere({ chapter: 2 })
```

`saveHere` 也會等前一次存完，因為兩次重疊的呼叫各自讀寫同一個 key，會弄丟其中一次的改動。這裡先保留既有的紀錄，不照 `sdk.archive.list()` 自動刪掉不在清單裡的項目——對話一旦沒出現在清單裡，自動清理就會把進度一起刪掉；等存檔接近單一 key 的 1 MiB 上限時，再列出紀錄讓玩家選要刪哪一格。

玩家送出第一則訊息之前，對話可能還沒建立，這時不會存檔。收到 `conversation:switch` 時，要改讀新對話的進度。

## 常見錯誤 {#mistakes}

- **改了 `get` 拿到的物件，卻沒有存回去。** `get` 傳回的就是存檔裡的那個物件，所以畫面看起來已經改好，下次進來卻不見了。每次改完都要呼叫 `set`。
- **在 `dispose` 裡存檔。** 這時頁面已經在關閉，存檔會遺失。改用 `back` 和 `visibilitychange`。
- **沒有處理 `set` 失敗。** 存檔失敗後，`get` 會回到最後存成功的值；若是 `NETWORK` 而之後查到其實存成了，`get` 會換成那個值。要接住錯誤，需要時稍後再存一次。
- **把 `get` 丟出錯誤當成沒有存檔。** 那代表存檔沒有載入成功，不是玩家沒玩過。這時平台也不會讓卡片寫入，應該告訴玩家這次的進度不會保留。
- **以為訪客的進度會留下。** 玩家沒有登入時，存檔一開始是空的，`set` 也會成功，但關閉頁面後就不會保留。`sdk` 沒有功能可以得知玩家是否登入。
- **同時在兩台裝置上玩。** 存檔只在開啟頁面時讀一次，別的裝置改過的內容要重新整理才看得到。兩台裝置都存同一個 key 時，後存的會蓋掉先存的。

## 參考 {#reference}

### `sdk.save.get` {#sdk.save.get}

#### 名稱

`sdk.save.get` — 讀取一個存檔值

#### 語法

```ts
sdk.save.get(key: string): unknown
```

#### 說明

傳回這位玩家在這張卡的 `key` 底下存的值。這是同步呼叫，不會送出請求。

頁面在卡片腳本執行之前，會把這張卡的全部存檔讀進來一次，`get` 讀的是這一份。這個頁面之後呼叫的 `sdk.save.set` 與 `sdk.save.remove` 都會反映在裡面；頁面開著時，別的裝置或分頁存的內容不會。

#### 參數

- `key` (`string`)：要讀取的 key，1 到 64 個英文字母、數字、`_` 或 `-`。

#### 回傳值

存檔的值；這個 key 沒有值時是 `undefined`。傳回的是存檔裡的那個物件本身，不是複本。

#### 錯誤

- `HOST_DENIED`：頁面沒有成功載入存檔，或這個頁面不提供存檔。在重新整理頁面之前，這個狀態不會改變。
- `INVALID_ARGS`：`key` 不是字串。
- `INVALID_ARGS`：`key` 含有其他字元，或長度不是 1 到 64。

#### 版本

- 2026-10-06 起提供。

呼叫 `sdk.save.keys()`；丟出 `HOST_DENIED` 時，這個頁面不能使用存檔。

#### 注意

- 改動傳回的物件，之後 `get` 傳回的內容也會跟著變，但不會存檔。卡片必須呼叫 `sdk.save.set` 才會存下改動。
- 玩家沒有登入時，存檔是空的，`get` 傳回 `undefined`，不會丟出錯誤。
- `HOST_DENIED` 不代表玩家沒有存檔，卡片不得把它當成第一次遊玩。

#### 範例

```js
let settings
try {
  settings = sdk.save.get('settings') ?? { sound: true }
} catch (error) {
  settings = { sound: true }
  sdk.debug.log('不能使用存檔：', error.code)
}
```

#### 另見

[`sdk.save.set`](#sdk.save.set)、[`sdk.save.keys`](#sdk.save.keys)、[打開卡片時讀進度，每次改動後存檔](#keep-progress)、[每段對話各有自己的進度](#per-conversation)

### `sdk.save.set` {#sdk.save.set}

#### 名稱

`sdk.save.set` — 把一個值存進指定的 key

#### 語法

```ts
sdk.save.set(key: string, value: unknown): Promise<void>
```

#### 說明

把 `value` 存進這位玩家在這張卡的 `key`，取代原本的值。其他 key 不受影響。這張卡的所有對話共用同一份存檔。

這是非同步呼叫，依序做三件事：

1. 檢查參數與限制。沒有通過時，Promise 會被拒絕，不會送出任何內容，存檔維持原樣。
2. 更新這個頁面的存檔內容。從這一刻起，`sdk.save.get(key)` 傳回 `value`。
3. 把值送到平台，等待結果。

平台拒絕，或沒有收到回應時，Promise 會被拒絕，`get(key)` 傳回最後存成功的值。沒有收到回應時，頁面會在背景核對；查到其實存成了，`get(key)` 會換成那個值。

不同 key 的呼叫互不影響。同一個 key 在前一次完成之前再次呼叫，平台留下哪一個值未保證；頁面上 `get(key)` 最後會傳回最後存成功的值，見「注意」。

#### 參數

- `key` (`string`)：要寫入的 key，1 到 64 個英文字母、數字、`_` 或 `-`。key 不存在時會建立。
- `value` (`unknown`)：要存的值。必須是純 JSON 資料：物件、陣列、字串、有限的數字、布林值或 `null`。

#### 回傳值

Promise。平台存好之後完成，不帶值。

#### 錯誤

- `HOST_DENIED`：頁面沒有成功載入存檔，或這個頁面不提供存檔。
- `INVALID_ARGS`：`key` 不是字串。
- `INVALID_ARGS`：`key` 含有其他字元，或長度不是 1 到 64。
- `INVALID_ARGS`：`value` 超過 1 MiB，或不能寫成 JSON，例如包含自己的物件。
- `INVALID_ARGS`：`key` 是新的，而這張卡已經有 10 個 key。
- `INVALID_ARGS`：所有值加起來會超過 1 MiB。
- `INVALID_ARGS`：別的裝置存了更多內容，平台上已經到達上限，而這個頁面還沒有。
- `NETWORK`：請求失敗，或沒有收到回應。這時無法得知值有沒有存成，卡片可以再存一次。如果之後查到其實存成了，`get` 會換成那個值。
- `RATE_LIMITED`：這個頁面在最近 60 秒內已經存了 60 次。沒有送出。
- `RATE_LIMITED`：這位玩家在所有卡片與裝置合計存得太頻繁，平台拒絕了這一次。

#### 限制

- 每張卡、每位玩家最多 10 個 key。
- 所有值加起來最多 1 MiB，單一值可以用滿。大小是 `JSON.stringify(value)` 的 UTF-8 位元組數。
- 同一個頁面任何 60 秒內最多 60 次，所有 key 合計。送出後才失敗的也算一次；以 `INVALID_ARGS` 拒絕的不算。

#### 版本

- 2026-10-06 起提供。
- 2026-12-20：單一值可以用滿 1 MiB。在這之前，每個值最多 64 KiB。

呼叫 `sdk.save.keys()`；丟出 `HOST_DENIED` 時，這個頁面不能使用存檔。

#### 注意

- 程式不得依 `error.message` 判斷原因，它的文字未保證。要避開 `INVALID_ARGS`，存檔前先用 `sdk.save.keys()` 和 `sdk.save.limits()` 檢查 key 的數量與值的大小。
- 卡片必須等前一次完成，才再存同一個 key。否則平台留下哪一個值未保證；即使有幾次失敗，這個頁面上 `get` 最後會傳回最後存成功的那一個值。
- 玩家沒有登入時，Promise 會完成，`get` 也會傳回新的值，但關閉頁面後值就不存在。
- 兩台裝置存同一個 key 時，後到平台的會取代先到的，兩個頁面都不會收到通知。
- 重新整理之前，`get` 傳回當初傳入的那個物件；重新整理之後，傳回 JSON 保留下來的內容：`Date` 會變成字串，值是 `undefined` 的屬性會消失，`undefined` 本身會變成 `null`。
- `value` 含有函式時，Promise 會以瀏覽器的 `DataCloneError` 拒絕，它的 `code` 不是上面列的代碼。不會存檔。
- 頁面在 Promise 有結果之前關閉時，存檔有沒有送達未保證。

#### 範例

```js
async function saveSettings(settings) {
  try {
    await sdk.save.set('settings', settings)
    return true
  } catch (error) {
    sdk.debug.log('沒有存成：', error.code, error.message)
    return false
  }
}

saveSettings({ sound: false, speed: 2 })
```

#### 另見

[`sdk.save.get`](#sdk.save.get)、[`sdk.save.remove`](#sdk.save.remove)、[`sdk.save.limits`](#sdk.save.limits)、[經常存檔又不超過次數上限](#save-often)、[常見錯誤](#mistakes)

### `sdk.save.remove` {#sdk.save.remove}

#### 名稱

`sdk.save.remove` — 刪除一個存檔值

#### 語法

```ts
sdk.save.remove(key: string): Promise<void>
```

#### 說明

刪除這位玩家在這張卡的 `key` 和它的值。key 沒有值時也算成功。

這是非同步呼叫。Promise 完成之前，`sdk.save.get(key)` 仍傳回原本的值；完成之後傳回 `undefined`（除非期間又有較新的 `set`）。失敗時，退回最後存成功的值。

#### 參數

- `key` (`string`)：要刪除的 key，1 到 64 個英文字母、數字、`_` 或 `-`。

#### 回傳值

Promise。平台刪除之後完成，不帶值。

#### 錯誤

- `HOST_DENIED`：頁面沒有成功載入存檔，或這個頁面不提供存檔。
- `INVALID_ARGS`：`key` 不是字串。
- `INVALID_ARGS`：`key` 含有其他字元，或長度不是 1 到 64。
- `NETWORK`：請求失敗，或沒有收到回應。這時無法得知有沒有刪除，卡片可以再刪一次。如果之後查到其實刪掉了，`get` 會換成 `undefined`。

#### 版本

- 2026-10-06 起提供。

呼叫 `sdk.save.keys()`；丟出 `HOST_DENIED` 時，這個頁面不能使用存檔。

#### 注意

- Promise 有結果之前，卡片不得再存同一個 key，否則平台留下哪一個結果未保證。刪除完成時，若中間又呼叫了較新的 `set`，這個頁面上 `get(key)` 仍傳回新的值。
- 刪除不計入 `sdk.save.set` 的次數限制。

#### 範例

```js
async function startOver() {
  try {
    await sdk.save.remove('progress')
  } catch (error) {
    sdk.debug.log('沒有刪除：', error.code)
  }
}

startOver()
```

#### 另見

[`sdk.save.set`](#sdk.save.set)、[`sdk.save.keys`](#sdk.save.keys)

### `sdk.save.keys` {#sdk.save.keys}

#### 名稱

`sdk.save.keys` — 列出有值的 key

#### 語法

```ts
sdk.save.keys(): string[]
```

#### 說明

傳回這位玩家在這張卡的所有存檔的 key。這是同步呼叫，不會送出請求，讀的內容和 `sdk.save.get` 是同一份。

#### 回傳值

字串陣列；沒有存檔時是空陣列。順序未保證。

#### 錯誤

- `HOST_DENIED`：頁面沒有成功載入存檔，或這個頁面不提供存檔。在重新整理頁面之前，這個狀態不會改變。

#### 版本

- 2026-10-06 起提供。

直接呼叫這個方法；丟出 `HOST_DENIED` 時，這個頁面不能使用存檔。

#### 範例

```js
let canSave = true
try {
  sdk.debug.log(sdk.save.keys())
} catch (error) {
  canSave = false
}
```

#### 另見

[`sdk.save.get`](#sdk.save.get)、[`sdk.save.limits`](#sdk.save.limits)

### `sdk.save.limits` {#sdk.save.limits}

#### 名稱

`sdk.save.limits` — 讀取存檔的限制

#### 語法

```ts
sdk.save.limits(): { maxKeys: number; maxValueBytes: number; maxTotalBytes: number; writesPerMinute: number }
```

#### 說明

傳回 `sdk.save.set` 使用的限制。這是同步呼叫，在不能使用存檔的頁面上也能呼叫。

#### 回傳值

各項限制：

- `maxKeys`：key 的數量，10。
- `maxValueBytes`：單一值的上限，1048576 位元組。
- `maxTotalBytes`：所有值合計的上限，1048576 位元組。
- `writesPerMinute`：任何 60 秒內 `sdk.save.set` 的次數上限，60。平台按玩家計算，同一位玩家開著的所有卡片與裝置合用。`sdk.save.remove` 不計。

#### 錯誤

沒有。

#### 版本

- 2026-12-20 起提供。
- 2026-12-31：增加 `writesPerMinute`。

檢查 `typeof sdk.save.limits === 'function'`。沒有這個方法的頁面，每個值最多 65,536 位元組。傳回值沒有 `writesPerMinute`，不代表沒有次數上限。

#### 範例

```js
const { maxTotalBytes } = sdk.save.limits()
const bytes = new TextEncoder().encode(JSON.stringify({ level: 3 })).length
sdk.debug.log(`${bytes} / ${maxTotalBytes} 位元組`)
```

#### 另見

[`sdk.save.set`](#sdk.save.set)

### `sdk.cache.get` {#sdk.cache.get}

#### 名稱

`sdk.cache.get` — 讀取一個暫存值

#### 語法

```ts
sdk.cache.get(key: string): unknown
```

#### 說明

傳回開啟這個頁面之後，`sdk.cache.set` 存進 `key` 的值。這是同步呼叫。

#### 參數

- `key` (`string`)：要讀取的 key，任何字串。

#### 回傳值

暫存的值本身，不是複本；這個 key 沒有值時是 `undefined`。

#### 錯誤

- `INVALID_ARGS`：`key` 不是字串。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 範例

```js
const names = sdk.cache.get('names') ?? []
sdk.debug.log(names.length)
```

#### 另見

[`sdk.cache.set`](#sdk.cache.set)、[`sdk.save.get`](#sdk.save.get)

### `sdk.cache.set` {#sdk.cache.set}

#### 名稱

`sdk.cache.set` — 保留一個值，直到頁面關閉

#### 語法

```ts
sdk.cache.set(key: string, value: unknown): void
```

#### 說明

把 `value` 存進頁面記憶體裡的 `key`，取代原本的值。這是同步呼叫，不會送到平台。頁面重新整理或關閉後，值就不存在。

#### 參數

- `key` (`string`)：要寫入的 key，任何字串。
- `value` (`unknown`)：要保留的值。必須是 `JSON.stringify` 能處理的值，因為大小是這樣計算的。

#### 錯誤

- `INVALID_ARGS`：`key` 不是字串。
- `INVALID_ARGS`：所有值加起來會超過 1 MiB，或 `value` 不能寫成 JSON。原本的值保留不變。

#### 限制

- 所有值加起來最多 1 MiB，計算方式和 `sdk.save.set` 相同。key 的數量不限。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 注意

- 暫存不計入 `sdk.save` 的限制。

#### 範例

```js
try {
  sdk.cache.set('names', ['莉娜', '西奧'])
} catch (error) {
  sdk.debug.log('沒有暫存：', error.message)
}
```

#### 另見

[`sdk.cache.get`](#sdk.cache.get)、[`sdk.cache.remove`](#sdk.cache.remove)、[該用哪一個](#which-one)

### `sdk.cache.remove` {#sdk.cache.remove}

#### 名稱

`sdk.cache.remove` — 刪除一個暫存值

#### 語法

```ts
sdk.cache.remove(key: string): void
```

#### 說明

刪除 `key`，並空出它的值占用的空間。這是同步呼叫。key 沒有值時也算成功。

#### 參數

- `key` (`string`)：要刪除的 key，任何字串。

#### 錯誤

- `INVALID_ARGS`：`key` 不是字串。

#### 版本

- 2026-10-06 起提供。

能執行卡片腳本的頁面都有。

#### 範例

```js
sdk.cache.remove('names')
```

#### 另見

[`sdk.cache.set`](#sdk.cache.set)
