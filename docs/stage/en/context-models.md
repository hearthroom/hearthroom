# Models and cost of a context

Let the player choose the model for a context, show what a call costs, and set one budget for several calls.

A context runs on the player's chat model until the player chooses another one for it. The model decides the price. This page is about both; [Several AIs in one card](contexts.md) explains contexts themselves.

## Let the player choose the model {#model}

```js
const button = document.createElement('button')
button.textContent = 'Model for Lina'
button.hidden = !sdk.capabilities().modelPicker
button.onclick = async () => {
  try {
    const choice = await sdk.context.pickModel('npc')
    if (choice) button.textContent = choice.model ? choice.name : 'Same as chat'
  } catch (error) {
    sdk.debug.log('Refused:', error.code)
  }
}
sdk.stage.el().append(button)
sdk.stage.open('content')
```

The platform draws the picker, checks which models can run this context and remembers the choice for this player, this card and this context. All instances and conversations use it. To draw your own list, use [`models`](#sdk.context.models) and [`setModel`](#sdk.context.setModel).

## Show the cost, or set one budget for several calls {#cost}

`quote` estimates a call without running it. `batch.open` reserves one budget that several calls share.

```js
async function council(turn) {
  const calls = ['lina', 'theo'].map((who) => ({ id: 'npc', instance: who, vars: { who, line: `Turn ${turn}` } }))
  const quotes = await sdk.context.quoteMany(calls)
  if (quotes.some((q) => !q.ok)) return
  const maxCharge = quotes.reduce((sum, q) => sum + q.quote.maxCharge, 0)
  const { batchId } = await sdk.batch.open({ maxCharge })
  try {
    return await Promise.allSettled(calls.map((c) => sdk.context.run(c.id, c.vars, { instance: c.instance, batch: batchId })))
  } finally {
    await sdk.batch.close(batchId)
  }
}

council(1).catch((error) => sdk.debug.log('Refused:', error.code))
```

All amounts are whole credits. When you need an estimate, check it when opening the input, switching models, or submitting — never while the player is typing.

Do not show estimated credits by default; if you offer them, put the toggle in settings (off by default) and show `expectedCharge` when enabled. Use `maxCharge` to fund a batch. The final charge follows what was really used. Do not ask for confirmation before every turn: call `run` and handle `INSUFFICIENT` if it comes.

A stop before any thinking or text appears is free, and so is an answer that hit its limit before any text. When a forced tool call ends with `reasonCode: 'forced_tool_missing'`, a reply with text, the wrong tool or several calls is charged for what the model used; an empty reply shares the player's daily free blank replies (`blankReply`); other outcomes follow `charged`. When the model finishes without writing anything, `blankReply` says whether it was free and how many free ones the player has left today.

## Reference {#reference}

### `sdk.context.quote` {#sdk.context.quote}

#### Name

`sdk.context.quote` - estimate the credits of a call

#### Synopsis

```ts
sdk.context.quote(id: string, vars: Record<string, unknown>, options?: { instance?: string; source?: string; worldbooks?: string[]; messages?: ClientMessage[] }): Promise<ContextQuote>
```

#### Description

Calculates what `sdk.context.run` with the same arguments would cost with the player's current model. The call is asynchronous, uses no AI, is free, and does not create the instance.

#### Parameters

- `id` (`string`): The `id` in the declaration.
- `vars` (`Record<string, unknown>`): The values you would pass to `run`.
- `options` (optional): What the call would use.
  - `instance`: The key of the instance: 1 to 64 letters, digits, `_` or `-`. Left out: the default instance of this context.
  - `source`: The `workshopId` of the DLC that declares the context. Left out: the card itself.
  - `worldbooks`: As in `run`.
  - `messages`: As in `run`. Left out for a context declared with `"assembly": "client"`: the estimate assumes a full `contextBudget`.

#### Return value

A Promise with the estimate.

- `model`: The `id` and `name` of the model that would answer.
- `expectedCharge`: The estimated credits. Hidden by default; show it only when an opt-in estimate setting is enabled or the player asks to see the cost.
- `maxCharge`: The most the call can use. Use it to fund a batch.
- `requestMaxCharge`: The part of `maxCharge` for the answer itself.
- `compactionMaxCharge`: The part of `maxCharge` for summarizing a long history first.
- `generatedAt`: When the estimate was made.
- `expiresAt`: When the estimate stops being valid.
- `effective`: The `thinking` and `maxOutputTokens` the model would really use, when known.
- `warnings`: Declared settings the model would not follow, as in `run`.

#### Errors

- `CHARGE_LIMIT`: The estimate is higher than `maxChargePerCall` in the declaration.
- `CONTEXT_UNAVAILABLE`: The card declares no such context, or the DLC in `source` is not enabled.
- `CONTEXT_UNAVAILABLE`: The page has no conversation yet.
- `INVALID_ARGS`: `id`, `instance` or `source` does not match its pattern, or `options` has a name that does not exist, for example `instnace`.
- `INVALID_ARGS`: `vars` does not match `input.schema`.
- `LIMIT_REACHED`: The instructions and this call do not fit into `contextBudget`.
- `MODEL_UNSUPPORTED`: The player's model cannot use the tool this context needs.
- `NETWORK`: The request failed or its answer did not arrive.
- `NOT_SUPPORTED`: The page has no contexts, or the platform has switched them off.
- `RATE_LIMITED`: More than 60 estimates and new batches in a minute. Try again after `error.data.retryAfter` seconds.

#### Limits

- 60 estimates and new batches in a minute for each player.

#### Versions

- Available since 2026-11-17.

Check `sdk.capabilities().contexts`. When it is `false`, the page has no contexts and the method rejects with `NOT_SUPPORTED`.

#### Notes

- The final charge follows what was really used. It can be lower or higher than `expectedCharge`.

#### Examples

```js
sdk.context.quote('npc', { who: 'Lina', line: 'Good morning.' })
  .then((quote) => sdk.debug.log(`About ${quote.expectedCharge} credits with ${quote.model.name}`))
  .catch((error) => sdk.debug.log('Refused:', error.code))
```

#### See also

[`sdk.context.quoteMany`](#sdk.context.quoteMany), [`sdk.batch.open`](#sdk.batch.open), [Show the cost, or set one budget for several calls](#cost)

### `sdk.context.quoteMany` {#sdk.context.quoteMany}

#### Name

`sdk.context.quoteMany` - estimate several calls at once

#### Synopsis

```ts
sdk.context.quoteMany(items: Array<{ id: string; vars: Record<string, unknown>; instance?: string; source?: string; worldbooks?: string[]; messages?: ClientMessage[] }>): Promise<Array<{ ok: true; quote: ContextQuote } | { ok: false; code: string }>>
```

#### Description

Estimates up to 16 calls in one request, each as `sdk.context.quote` does. One item that cannot be estimated does not affect the others.

#### Parameters

- `items`: The calls to estimate.
  - `id`: The `id` in the declaration.
  - `vars`: The values you would pass to `run`.
  - `instance`: As in `run`.
  - `source`: As in `run`.
  - `worldbooks`: As in `run`.
  - `messages`: As in `run`.

#### Return value

A Promise with one result for each item, in the same order.

- `ok`: Whether this item could be estimated.
- `quote`: The estimate, when `ok` is `true`. Its fields are those of `sdk.context.quote`.
- `code`: The error code, when `ok` is `false`. It has the meaning it has for `sdk.context.quote`.

#### Errors

- `CONTEXT_UNAVAILABLE`: The page has no conversation yet.
- `INVALID_ARGS`: There are no items, more than 16, or more than 2 MiB in all.
- `INVALID_ARGS`: An argument of one item does not match its pattern. Nothing is estimated.
- `NETWORK`: The request failed or its answer did not arrive.
- `NOT_SUPPORTED`: The page has no contexts, or the platform has switched them off.
- `RATE_LIMITED`: The items do not fit into what is left of this minute's 60 estimates. Nothing is estimated.

#### Limits

- 16 items and 2 MiB for each call. Each item counts as one of the 60 estimates in a minute.

#### Versions

- Available since 2026-11-17.

Check `sdk.capabilities().contexts`. When it is `false`, the page has no contexts and the method rejects with `NOT_SUPPORTED`.

#### Examples

```js
sdk.context.quoteMany([
  { id: 'npc', instance: 'lina', vars: { who: 'Lina', line: 'Hello.' } },
  { id: 'npc', instance: 'theo', vars: { who: 'Theo', line: 'Hello.' } },
])
  .then((list) => sdk.debug.log(list.filter((item) => item.ok).map((item) => item.quote.expectedCharge)))
  .catch((error) => sdk.debug.log('Refused:', error.code))
```

#### See also

[`sdk.context.quote`](#sdk.context.quote), [`sdk.batch.open`](#sdk.batch.open), [Show the cost, or set one budget for several calls](#cost)

### `sdk.context.models` {#sdk.context.models}

#### Name

`sdk.context.models` - list the models a context can use

#### Synopsis

```ts
sdk.context.models(id: string, options?: { source?: string }): Promise<{ models: ContextModelInfo[]; selected: string | null; selectedThinkingDepth: string; selectedThinkingDepthLabel: string; selectedContextTier: number; contextTokens: number }>
```

#### Description

Returns the models on which this context can run, and the player's choice. A model that cannot use a tool the context needs is left out. The call is asynchronous, uses no AI and is free.

If the page has no conversation yet, the call waits up to 10 seconds for one.

#### Parameters

- `id` (`string`): The `id` in the declaration.
- `options` (optional): Which declaration.
  - `source`: The `workshopId` of the DLC that declares the context. Left out: the card itself.

#### Return value

A Promise with the list and the choice.

- `models`: The models. Each has the `id` for `setModel`, the `name` and `lane` the player knows from the model picker, and `family`, `series` and `vendor` when known. `contextOptions` lists the context capacitys to choose from: `value`, `tokens` and `label`.
- `selected`: The `id` of the chosen model, or `null` while the context follows the chat.
- `selectedThinkingDepth`: The chosen thinking depth. Empty: as declared.
- `selectedThinkingDepthLabel`: Its name in the player's language.
- `selectedContextTier`: The chosen context capacity. 0: the default.
- `contextTokens`: The context capacity in tokens for the chosen model. 0 while the context follows the chat.

#### Errors

- `CONTEXT_UNAVAILABLE`: The card declares no such context, or the DLC in `source` is not enabled.
- `CONTEXT_UNAVAILABLE`: There is still no conversation after 10 seconds.
- `INVALID_ARGS`: `id` or `source` does not match its pattern, or `options` has a name that does not exist, for example `souce`.
- `NETWORK`: The request failed or its answer did not arrive.
- `NOT_SUPPORTED`: The page has no contexts, or the platform has switched them off.
- `RATE_LIMITED`: Too many calls in a short time. Nothing was done. When `error.data.retryAfter` is there, wait that many seconds.

#### Versions

- Available since 2026-11-17.

Check `sdk.capabilities().contexts`. When it is `false`, the page has no contexts and the method rejects with `NOT_SUPPORTED`.

#### Notes

- The list changes when the platform adds or removes models. The card must not save it or write model ids into its code.

#### Examples

```js
sdk.context.models('npc')
  .then(({ models, selected }) => sdk.debug.log(models.map((model) => (model.id === selected ? '* ' : '') + model.name)))
  .catch((error) => sdk.debug.log('Refused:', error.code))
```

#### See also

[`sdk.context.setModel`](#sdk.context.setModel), [`sdk.context.pickModel`](#sdk.context.pickModel)

### `sdk.context.setModel` {#sdk.context.setModel}

#### Name

`sdk.context.setModel` - save the model for a context

#### Synopsis

```ts
sdk.context.setModel(id: string, modelId: string, options?: { source?: string; thinkingDepth?: string; contextTier?: number }): Promise<{ selected: string | null; thinkingDepth: string; thinkingDepthLabel: string; contextTier: number; contextTokens: number }>
```

#### Description

Saves which model this context uses, for this player and this card. The choice applies to every instance and every conversation, from the next `run` on. A call that is already running does not change.

The call is asynchronous. If the page has no conversation yet, it waits up to 10 seconds for one.

#### Parameters

- `id` (`string`): The `id` in the declaration.
- `modelId` (`string`): An `id` from `sdk.context.models`, or `''` to follow the chat again.
- `options` (optional): Settings for the model.
  - `source`: The `workshopId` of the DLC that declares the context. Left out: the card itself.
  - `thinkingDepth`: A thinking depth the model offers. Left out: as declared.
  - `contextTier`: A `value` from the model's `contextOptions`, or 100 for the largest size the card allows. Left out or 0: the default size.

#### Return value

A Promise with what was saved.

- `selected`: The `id` of the model, or `null` when the context follows the chat.
- `thinkingDepth`: The saved thinking depth. Empty: as declared.
- `thinkingDepthLabel`: Its name in the player's language.
- `contextTier`: The saved context capacity. 0: the default.
- `contextTokens`: The context capacity in tokens. 0 when the context follows the chat.

#### Errors

- `CHARGE_LIMIT`: With this context capacity, a call can cost more than `maxChargePerCall`.
- `CONTEXT_UNAVAILABLE`: The card declares no such context, or the DLC in `source` is not enabled.
- `CONTEXT_UNAVAILABLE`: `modelId` is not in the list of `sdk.context.models`.
- `CONTEXT_UNAVAILABLE`: There is still no conversation after 10 seconds.
- `INVALID_ARGS`: `id` or `source` does not match its pattern, or `options` has a name that does not exist, for example `souce`.
- `INVALID_ARGS`: The model does not offer this thinking depth or context capacity, or one of them was given without a model.
- `MODEL_UNSUPPORTED`: The model, or this thinking depth, cannot be used with the tool the context needs.
- `NETWORK`: The request failed or its answer did not arrive.
- `NOT_SUPPORTED`: The page has no contexts, or the platform has switched them off.
- `RATE_LIMITED`: Too many calls in a short time. Nothing was done. When `error.data.retryAfter` is there, wait that many seconds.

#### Versions

- Available since 2026-11-17.

Check `sdk.capabilities().contexts`. When it is `false`, the page has no contexts and the method rejects with `NOT_SUPPORTED`.

#### Notes

- Every call replaces the whole choice. A thinking depth or context capacity that is left out returns to the default.
- The card must change the model only when the player asks for it, because the model decides the price.

#### Examples

```js
const list = document.createElement('select')
list.onchange = () => sdk.context.setModel('npc', list.value).catch((error) => sdk.debug.log('Refused:', error.code))
sdk.stage.el().append(list)
sdk.stage.open('content')

sdk.context.models('npc').then(({ models, selected }) => {
  list.append(new Option('Same as chat', ''))
  for (const model of models) list.append(new Option(model.name, model.id, false, model.id === selected))
}).catch((error) => sdk.debug.log('Refused:', error.code))
```

#### See also

[`sdk.context.models`](#sdk.context.models), [`sdk.context.pickModel`](#sdk.context.pickModel), [Let the player choose the model](#model)

### `sdk.context.pickModel` {#sdk.context.pickModel}

#### Name

`sdk.context.pickModel` - open the player's model picker for a context

#### Synopsis

```ts
sdk.context.pickModel(id: string, options?: { source?: string }): Promise<ContextModelPick | null>
```

#### Description

Opens the model picker of the page for this context. When the player confirms, the choice is saved as `sdk.context.setModel` does. The call is asynchronous and waits until the picker is closed.

The card must call it from a click or a tap of the player.

#### Parameters

- `id` (`string`): The `id` in the declaration.
- `options` (optional): Which declaration.
  - `source`: The `workshopId` of the DLC that declares the context. Left out: the card itself.

#### Return value

A Promise that fulfils when the picker is closed: `null` when the player cancelled, otherwise the choice.

- `model`: The `id` of the model, or `null` when the player chose the same model as the chat.
- `name`: The name of the model.
- `lane`: The lane the player sees next to the name.
- `thinkingDepth`: The chosen thinking depth. Empty: as declared.
- `thinkingDepthLabel`: Its name in the player's language.
- `contextTier`: The chosen context capacity. 0: the default.
- `contextTokens`: The context capacity in tokens.

#### Errors

- `BUSY`: The picker is already open.
- `CONTEXT_UNAVAILABLE`: The card declares no such context, or the DLC in `source` is not enabled.
- `INVALID_ARGS`: `id` or `source` does not match its pattern, or `options` has a name that does not exist, for example `souce`.
- `NETWORK`: The request failed or its answer did not arrive.
- `NOT_SUPPORTED`: `sdk.capabilities().modelPicker` is `false`.
- `UNAUTHORIZED`: It was not called from a click or a tap.

#### Versions

- Available since 2026-12-20.

Check `sdk.capabilities().modelPicker`. When it is `false`, draw a list with `sdk.context.models` and `sdk.context.setModel`.

#### Notes

- The page counts a click for a short time only. The card must call `pickModel` in the click handler, before any `await`.

#### Examples

```js
const pick = document.createElement('button')
pick.textContent = 'Choose a model'
pick.onclick = async () => {
  try {
    const choice = await sdk.context.pickModel('npc')
    if (choice) pick.textContent = choice.model ? choice.name : 'Same as chat'
  } catch (error) {
    sdk.debug.log('Refused:', error.code)
  }
}
sdk.stage.el().append(pick)
sdk.stage.open('content')
```

#### See also

[`sdk.context.models`](#sdk.context.models), [`sdk.context.setModel`](#sdk.context.setModel), [Let the player choose the model](#model)

### `sdk.batch.open` {#sdk.batch.open}

#### Name

`sdk.batch.open` - reserve one budget for several calls

#### Synopsis

```ts
sdk.batch.open(options: { maxCharge: number; idempotencyKey?: string }): Promise<{ batchId: string; maxCharge: number; expiresAt: string }>
```

#### Description

Reserves up to `maxCharge` credits of the player. Calls that get the `batchId` are paid from this budget, and a call that does not fit into what is left is refused with `INSUFFICIENT`. The batch belongs to the conversation in which it was opened.

The call is asynchronous. The reserved credits return to the player when the batch is closed or expires. A batch expires when no call has used it for some minutes; each accepted call moves that time further away.

#### Parameters

- `options`: The budget.
  - `maxCharge`: The most that all calls together can use: a whole number of credits from 1.
  - `idempotencyKey`: 1 to 128 letters, digits, `.`, `:`, `_` or `-`. Opening again with the same key and the same `maxCharge` returns the same batch. Left out: a new key.

#### Return value

A Promise with the batch.

- `batchId`: The value for `batch` in `sdk.context.run` and `sdk.message.send`.
- `maxCharge`: The reserved credits.
- `expiresAt`: When the batch expires if no call uses it. How long that is, is not guaranteed.

#### Errors

- `BATCH_CLOSED`: The batch opened with this `idempotencyKey` is closed or has expired.
- `CONFLICT`: `idempotencyKey` was used with another `maxCharge`.
- `CONTEXT_UNAVAILABLE`: The page has no conversation yet.
- `INSUFFICIENT`: The player does not have `maxCharge` credits.
- `INVALID_ARGS`: `maxCharge` is not a whole number from 1, or `idempotencyKey` does not match its pattern.
- `NETWORK`: The request failed or its answer did not arrive. Open it again with the same `idempotencyKey`.
- `NOT_SUPPORTED`: The page has no contexts, or the platform has switched them off.
- `RATE_LIMITED`: More than 60 estimates and new batches in a minute. Try again after `error.data.retryAfter` seconds.

#### Limits

- 60 estimates and new batches in a minute for each player.

#### Versions

- Available since 2026-11-17.

Check `sdk.capabilities().contexts`. When it is `false`, the page has no contexts and the method rejects with `NOT_SUPPORTED`.

#### Notes

- The card must close every batch it opens, also when a call failed. Until then the credits stay reserved.

#### Examples

```js
async function round() {
  const { batchId } = await sdk.batch.open({ maxCharge: 50 })
  try {
    return await sdk.context.run('npc', { who: 'Lina', line: 'Your turn.' }, { instance: 'lina', batch: batchId })
  } finally {
    await sdk.batch.close(batchId)
  }
}

round().catch((error) => sdk.debug.log('Refused:', error.code))
```

#### See also

[`sdk.batch.close`](#sdk.batch.close), [`sdk.context.quoteMany`](#sdk.context.quoteMany), [Show the cost, or set one budget for several calls](#cost)

### `sdk.batch.close` {#sdk.batch.close}

#### Name

`sdk.batch.close` - close a budget

#### Synopsis

```ts
sdk.batch.close(batchId: string): Promise<{ batchId: string; status: 'closing' | 'closed'; charged: number; settled: boolean }>
```

#### Description

Closes a batch and returns the unused credits to the player. New calls with this `batchId` are refused. Calls that are already running finish and are still paid from the batch; until then its `status` is `closing`.

The call is asynchronous. Closing a closed batch again succeeds and returns its current numbers.

#### Parameters

- `batchId` (`string`): The `batchId` from `sdk.batch.open`.

#### Return value

A Promise with the numbers of the batch.

- `batchId`: The same id.
- `status`: `closing` while a call is running or settling, `closed` after that.
- `charged`: The credits used so far.
- `settled`: `true` when `charged` is final.

#### Errors

- `BATCH_CLOSED`: There is no such batch in this conversation.
- `CONTEXT_UNAVAILABLE`: The page has no conversation yet.
- `INVALID_ARGS`: `batchId` is empty or not a string.
- `NETWORK`: The request failed or its answer did not arrive. The card can close it again.
- `NOT_SUPPORTED`: The page has no contexts, or the platform has switched them off.
- `RATE_LIMITED`: Too many calls in a short time. Nothing was done. When `error.data.retryAfter` is there, wait that many seconds.

#### Versions

- Available since 2026-11-17.

Check `sdk.capabilities().contexts`. When it is `false`, the page has no contexts and the method rejects with `NOT_SUPPORTED`.

#### Examples

```js
async function spent(batchId) {
  const { charged, settled } = await sdk.batch.close(batchId)
  return settled ? `${charged} credits` : `${charged} credits so far`
}

sdk.batch.open({ maxCharge: 50 })
  .then(({ batchId }) => spent(batchId))
  .then((text) => sdk.debug.log(text))
  .catch((error) => sdk.debug.log('Refused:', error.code))
```

#### See also

[`sdk.batch.open`](#sdk.batch.open)

## Types {#types}

```ts
interface ClientMessage {
  role: 'user' | 'assistant'
  content: string
}
```

```ts
interface ContextEffectiveSettings {
  thinking: 'off' | 'on'
  maxOutputTokens: number
}
```

```ts
interface ContextModelInfo {
  id: string
  name: string
  lane?: string
  family?: string
  series?: string
  vendor?: string
  contextOptions?: ContextTierOption[]
  contextTokens?: number
}
```

```ts
interface ContextModelPick {
  model: string | null
  name: string
  lane: string
  thinkingDepth: string
  thinkingDepthLabel: string
  contextTier: number
  contextTokens: number
}
```

```ts
interface ContextQuote {
  model: {
    id: string
    name: string
  }
  expectedCharge: number
  maxCharge: number
  requestMaxCharge: number
  compactionMaxCharge: number
  generatedAt: string
  expiresAt: string
  effective?: ContextEffectiveSettings
  warnings?: ContextSettingWarning[]
}
```

```ts
interface ContextSettingWarning {
  code: ContextSettingWarningCode
  field: 'thinking' | 'maxOutputTokens'
  requested: string | number
  applied: string | number
  reason: ContextSettingWarningReason
}
```

```ts
type ContextSettingWarningCode = 'thinking_fallback' | 'max_output_tokens_adjusted'
```

```ts
type ContextSettingWarningReason = 'unprobed_off_tools' | 'off_tools_unsupported' | 'adaptive_model' | 'no_off_mode' | 'thinking_allowance' | 'model_ceiling'
```

```ts
interface ContextTierOption {
  value: number
  tokens: number
  label: string
}
```
