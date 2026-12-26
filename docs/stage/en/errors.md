# Error codes

Every `error.code` that `sdk` gives, what it means, and which ones are worth another try.

When a call of `sdk` fails, the error has the name `SdkError` and these fields:

| Field | Meaning |
|---|---|
| `code` | One of the codes below. A program must decide by this field only. |
| `message` | A text for debugging. Its wording is not guaranteed and can change at any time. |
| `data` | More about the error, for some codes. It can be missing. |

A synchronous method throws the error. An asynchronous method returns a Promise that rejects with it. Each entry in the reference says which causes apply to it.

## Handle an error {#handle}

```js
async function load() {
  try {
    return await sdk.archive.list()
  } catch (error) {
    if (error.code === 'NETWORK') return null
    if (error.code === 'HOST_DENIED') return { items: [] }
    throw error
  }
}

load()
  .then((list) => sdk.debug.log(list ? list.items.length : 'Try again later'))
  .catch((error) => sdk.debug.log('Refused:', error.code))
```

To tell causes with the same code apart, check before the call. For example, read `sdk.save.limits()` and `sdk.save.keys()` before a save instead of reading `error.message` after it.

## Codes {#codes}

| Name | Meaning |
|---|---|
| `BATCH_CLOSED` | The batch is closed, has expired or does not exist. Open a new one. |
| `BUSY` | Something else is still in progress. Try again when it has ended. |
| `CHARGE_LIMIT` | The estimate is higher than the card allows for one call. |
| `CONFLICT` | The `idempotencyKey` was used with other values, or the packs of an extension changed since they were read. Use a new key, or read again. |
| `CONTEXT_UNAVAILABLE` | The context, call, checkpoint or conversation does not exist here or cannot be used. |
| `HISTORY_CURSOR_INVALID` | An argument of `sdk.history` does not follow the rules. Start again without a cursor. |
| `HISTORY_LIMIT` | `limit` is out of range, or there are too many reads or handlers at the same time. |
| `HISTORY_STALE` | The conversation changed during the read. Start again from the first page. |
| `HISTORY_UNAVAILABLE` | The conversation cannot be read here, or the player changed to another one. |
| `HOST_DENIED` | This page does not offer the function, or refuses it in its present state. Trying again helps only after that state has changed, for example after the player has signed in. |
| `INSUFFICIENT` | The player or the batch does not have enough credits. |
| `INVALID_ARGS` | An argument does not follow the rules. The card must correct it. |
| `LIMIT_REACHED` | A number or a size is at its limit. `error.data` can hold `count` and `limit`, or `reason`. |
| `MODEL_UNSUPPORTED` | The chosen model cannot do what the context needs. Let the player choose another. |
| `NETWORK` | The request failed, or its result is not known. Try again, with the same `idempotencyKey` where the method has one. Saving the same value again does no harm. |
| `NOT_DECLARED` | The card does not declare this shared key. |
| `NOT_ELIGIBLE` | The player cannot take part, for example because they have not played this card yet. |
| `NOT_SUPPORTED` | This page does not have the function. Check `sdk.capabilities()` first. |
| `OPTION_INVALID` | The option is not one of those declared. |
| `OUTDATED` | The value was changed elsewhere, and nothing was written. |
| `PAUSED` | The card called too often for too long. Wait `error.data.retryAfter` seconds. |
| `RATE_LIMITED` | Too many calls in a short time. When `error.data.retryAfter` is there, wait that many seconds. |
| `SHARED_DISABLED` | The author or the platform has switched off the shared data of this card. |
| `SHARE_CONTEXT_INVALID` | The name for a share link does not follow the rules. |
| `UNAUTHORIZED` | The call was not made from a click or a tap, or the player refused it or is not signed in. |
| `UNKNOWN_CAPABILITY` | The page does not know this request, because it is older than the card needs. |
