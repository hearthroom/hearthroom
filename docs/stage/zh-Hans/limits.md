# 限制总表

全部的大小和数量上限。

## 功能 {#functions}

| 名称 | 限制 |
|---|---|
| [`sdk.archive.fork`](archives.md#sdk.archive.fork) | 60 秒内最多 10 次，`sdk.archive` 全部会改变内容的方法合并计算。平台拒绝的变更也计入。 |
| [`sdk.archive.open`](archives.md#sdk.archive.open) | 60 秒内最多 10 次，`sdk.archive` 全部会改变内容的方法合并计算。平台拒绝的变更也计入。 |
| [`sdk.archive.remove`](archives.md#sdk.archive.remove) | 60 秒内最多 10 次，`sdk.archive` 全部会改变内容的方法合并计算。平台拒绝的变更也计入。 |
| [`sdk.archive.rename`](archives.md#sdk.archive.rename) | 60 秒内最多 10 次，`sdk.archive` 全部会改变内容的方法合并计算。平台拒绝的变更也计入。 |
| [`sdk.archive.save`](archives.md#sdk.archive.save) | 60 秒内最多 10 次，`sdk.archive` 全部会改变内容的方法合并计算。平台拒绝的变更也计入。 |
| [`sdk.archive.start`](archives.md#sdk.archive.start) | 60 秒内最多 10 次，`sdk.archive` 全部会改变内容的方法合并计算。平台拒绝的变更也计入。 |
| [`sdk.batch.open`](context-models.md#sdk.batch.open) | 每位玩家一分钟内的估价与新批次合计 60 次。 |
| [`sdk.cache.set`](saves.md#sdk.cache.set) | 所有值加起来最多 1 MiB，计算方式和 `sdk.save.set` 相同。key 的数量不限。 |
| [`sdk.channel.append`](channel.md#sdk.channel.append) | 每次调用 64 个事件。 |
| [`sdk.channel.append`](channel.md#sdk.channel.append) | 一条事件流 20,000 个事件。 |
| [`sdk.channel.checkpoint`](channel.md#sdk.channel.checkpoint) | 每条事件流 16 个存档点。 |
| [`sdk.context.quote`](context-models.md#sdk.context.quote) | 每位玩家一分钟内的估价与新批次合计 60 次。 |
| [`sdk.context.quoteMany`](context-models.md#sdk.context.quoteMany) | 每次最多 16 项、2 MiB。每一项都计入一分钟 60 次。 |
| [`sdk.context.run`](contexts.md#sdk.context.run) | `vars`：写成 JSON 最多 64 KiB，并受声明里的 `input.maxBytes` 限制，没有写时是 16 KiB。 |
| [`sdk.context.run`](contexts.md#sdk.context.run) | 一段对话最多同时运行 16 个调用，每个实例一个。 |
| [`sdk.context.run`](contexts.md#sdk.context.run) | 一段对话最多 256 个实例，每份声明 64 个。 |
| [`sdk.generation.act`](generation.md#sdk.generation.act) | 60 秒内最多 3 次。 |
| [`sdk.history.list`](history.md#sdk.history.list) | 一页最多 200 条消息。使用 `content: true` 时，文字最多 512 KiB，所以一页可能少于 `limit`。 |
| [`sdk.history.list`](history.md#sdk.history.list) | 同时最多读取 2 次。 |
| [`sdk.history.onChange`](history.md#sdk.history.onChange) | 同时最多 64 个函数。 |
| [`sdk.message.edit`](messages.md#sdk.message.edit) | 60 秒内最多 10 次。 |
| [`sdk.message.send`](messages.md#sdk.message.send) | 60 秒内，点击发送最多 3 条，其他时候最多 3 条。 |
| [`sdk.save.set`](saves.md#sdk.save.set) | 每张卡、每位玩家最多 10 个 key。 |
| [`sdk.save.set`](saves.md#sdk.save.set) | 所有值加起来最多 1 MiB，单个值可以用满。大小是 `JSON.stringify(value)` 的 UTF-8 字节数。 |
| [`sdk.save.set`](saves.md#sdk.save.set) | 同一个页面任何 60 秒内最多 60 次，所有 key 合计。发送后才失败的也算一次；以 `INVALID_ARGS` 拒绝的不算。 |
| [`sdk.share.respond`](share.md#sdk.share.respond) | 每条链接每天最多改变 10 次。 |
| [`sdk.share.respond`](share.md#sdk.share.respond) | 每位玩家每分钟最多写入 30 次。全部卡片的投票、计数、新分享链接和回答合并计算。 |
| [`sdk.share.tallyLink`](share.md#sdk.share.tallyLink) | 每位玩家在 24 小时内，每张卡最多 20 条新链接。 |
| [`sdk.share.tallyLink`](share.md#sdk.share.tallyLink) | 每位玩家每分钟最多写入 30 次。全部卡片的投票、计数、新分享链接和回答合并计算。 |
| [`sdk.shared.add`](shared.md#sdk.shared.add) | 每位玩家每分钟最多写入 30 次。全部卡片的投票、计数、新分享链接和回答合并计算。 |
| [`sdk.shared.vote`](shared.md#sdk.shared.vote) | 每位玩家在每个投票里，每天最多 10 次。选择相同的选项不计算。 |
| [`sdk.shared.vote`](shared.md#sdk.shared.vote) | 每位玩家每分钟最多写入 30 次。全部卡片的投票、计数、新分享链接和回答合并计算。 |
| [`sdk.state.set`](state.md#sdk.state.set) | `patch`：写成 JSON 最多 16 KiB。 |
| [`sdk.workshop.packs.apply`](workshop.md#sdk.workshop.packs.apply) | 一次 1 到 10000 项改变。 |

## 卡片的文件 {#files}

| 部分 | 上限 |
|---|---|
| `card.css` | 512 KiB |
| `opening.html` | 100 MB |
| 扩展包的开场网页 | 512 KiB |
| 一条显示规则，寻找的文字和内容合计 | 512 KiB |
| 全部的显示规则合计 | 32 MiB |
| `rules.json` 的 `sharedState` | 16 个投票和 16 个计数器。参见[投票、计数与排行](shared.md#declare)。 |

大小以 UTF-8 的字节计算，一个中文字是 3 个字节。
