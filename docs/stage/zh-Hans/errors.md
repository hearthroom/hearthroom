# 错误代码

`sdk` 可能返回的每一个 `error.code`、它的意思，以及哪些值得再试一次。

`sdk` 的调用失败时，错误的 `name` 是 `SdkError`，并有以下字段：

| 字段 | 说明 |
|---|---|
| `code` | 下面的其中一个代码。程序只能依这个字段判断。 |
| `message` | 只供调试的文字。文字未保证，随时可能改变。 |
| `data` | 部分代码附带的补充数据，可能没有。 |

同步的方法会直接抛出错误；异步的方法返回 Promise，并以这个错误拒绝。每个条目会列出适用的原因。

## 处理错误 {#handle}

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
  .then((list) => sdk.debug.log(list ? list.items.length : '稍后再试'))
  .catch((error) => sdk.debug.log('被拒绝：', error.code))
```

同一个代码可能有几种原因。需要分辨时，要在调用之前检查，例如存档之前先读 `sdk.save.limits()` 和 `sdk.save.keys()`，而不是事后读 `error.message`。

## 代码 {#codes}

| 名称 | 说明 |
|---|---|
| `BATCH_CLOSED` | 批次已经关闭、过期或不存在。要打开新的批次。 |
| `BUSY` | 有别的动作还在进行，结束之后可以再试。 |
| `CHARGE_LIMIT` | 估价高于卡片允许一次调用使用的积分。 |
| `CONFLICT` | `idempotencyKey` 之前用在不同的值，或扩展包的分组在读取之后改变了。要使用新的 key，或重新读取。 |
| `CONTEXT_UNAVAILABLE` | 这里没有这个 context、调用、存档点或对话，或它不能使用。 |
| `HISTORY_CURSOR_INVALID` | `sdk.history` 的参数不合规则。不带 cursor 重新开始。 |
| `HISTORY_LIMIT` | `limit` 超出范围，或同时读取、注册的处理函数太多。 |
| `HISTORY_STALE` | 读取途中对话改变了。从第一页重新开始。 |
| `HISTORY_UNAVAILABLE` | 这里不能读取对话，或玩家换到另一段对话。 |
| `HOST_DENIED` | 这个页面不提供这项功能，或目前的状态不允许。状态改变之后再试才有用，例如玩家登录之后。 |
| `INSUFFICIENT` | 玩家或批次的积分不足。 |
| `INVALID_ARGS` | 参数不合规则，卡片必须修正。 |
| `LIMIT_REACHED` | 数量或大小已经到达上限。`error.data` 可能附有 `count` 与 `limit`，或 `reason`。 |
| `MODEL_UNSUPPORTED` | 选择的模型做不到这个 context 需要的事。请玩家换一个模型。 |
| `NETWORK` | 请求失败，或无法得知结果。可以再试一次；方法有 `idempotencyKey` 时要用同一个 key。重复保存同一个值没有影响。 |
| `NOT_DECLARED` | 卡片没有声明这个共享的 key。 |
| `NOT_ELIGIBLE` | 玩家不能参加，例如还没有玩过这张卡。 |
| `NOT_SUPPORTED` | 这个页面没有这项功能。要先检查 `sdk.capabilities()`。 |
| `OPTION_INVALID` | 选项不在声明的选项里。 |
| `OUTDATED` | 内容已经在别处改变，没有写入。 |
| `PAUSED` | 卡片长时间调用得太频繁。等 `error.data.retryAfter` 秒。 |
| `RATE_LIMITED` | 短时间内调用太多次。有 `error.data.retryAfter` 时，等那个秒数。 |
| `SHARED_DISABLED` | 作者或平台关闭了这张卡的共享数据。 |
| `SHARE_CONTEXT_INVALID` | 分享码不合规则。 |
| `UNAUTHORIZED` | 不是在玩家点击时调用、玩家拒绝，或玩家没有登录。 |
| `UNKNOWN_CAPABILITY` | 页面不认得这个请求，因为页面比卡片需要的版本旧。 |
