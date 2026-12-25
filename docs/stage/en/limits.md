# Limits

All sizes and numbers in one place.

## Functions {#functions}

| Name | Limits |
|---|---|
| [`sdk.archive.fork`](archives.md#sdk.archive.fork) | 10 changes in 60 seconds, for all changing methods of `sdk.archive` together. A change that the platform refuses counts too. |
| [`sdk.archive.open`](archives.md#sdk.archive.open) | 10 changes in 60 seconds, for all changing methods of `sdk.archive` together. A change that the platform refuses counts too. |
| [`sdk.archive.remove`](archives.md#sdk.archive.remove) | 10 changes in 60 seconds, for all changing methods of `sdk.archive` together. A change that the platform refuses counts too. |
| [`sdk.archive.rename`](archives.md#sdk.archive.rename) | 10 changes in 60 seconds, for all changing methods of `sdk.archive` together. A change that the platform refuses counts too. |
| [`sdk.archive.save`](archives.md#sdk.archive.save) | 10 changes in 60 seconds, for all changing methods of `sdk.archive` together. A change that the platform refuses counts too. |
| [`sdk.archive.start`](archives.md#sdk.archive.start) | 10 changes in 60 seconds, for all changing methods of `sdk.archive` together. A change that the platform refuses counts too. |
| [`sdk.batch.open`](context-models.md#sdk.batch.open) | 60 estimates and new batches in a minute for each player. |
| [`sdk.cache.set`](saves.md#sdk.cache.set) | Up to 1 MiB for all values together, measured in the same way as `sdk.save.set`. The number of keys is not limited. |
| [`sdk.channel.append`](channel.md#sdk.channel.append) | 64 events for each call. |
| [`sdk.channel.append`](channel.md#sdk.channel.append) | 20,000 events in one stream. |
| [`sdk.channel.checkpoint`](channel.md#sdk.channel.checkpoint) | 16 checkpoints for each stream. |
| [`sdk.context.quote`](context-models.md#sdk.context.quote) | 60 estimates and new batches in a minute for each player. |
| [`sdk.context.quoteMany`](context-models.md#sdk.context.quoteMany) | 16 items and 2 MiB for each call. Each item counts as one of the 60 estimates in a minute. |
| [`sdk.context.run`](contexts.md#sdk.context.run) | `vars`: 64 KiB as JSON, and `input.maxBytes` of the declaration, which is 16 KiB when it is left out. |
| [`sdk.context.run`](contexts.md#sdk.context.run) | 16 calls at the same time in one conversation, one for each instance. |
| [`sdk.context.run`](contexts.md#sdk.context.run) | 256 instances in one conversation, 64 for each declaration. |
| [`sdk.generation.act`](generation.md#sdk.generation.act) | 3 calls in 60 seconds. |
| [`sdk.history.list`](history.md#sdk.history.list) | A page has at most 200 messages. With `content: true` it has at most 512 KiB of text, so it can be shorter than `limit`. |
| [`sdk.history.list`](history.md#sdk.history.list) | 2 reads at the same time. |
| [`sdk.history.onChange`](history.md#sdk.history.onChange) | 64 functions at the same time. |
| [`sdk.message.edit`](messages.md#sdk.message.edit) | 10 calls within 60 seconds. |
| [`sdk.message.send`](messages.md#sdk.message.send) | 3 messages from clicks and 3 others within 60 seconds. |
| [`sdk.save.set`](saves.md#sdk.save.set) | Up to 10 keys for each player of each card. |
| [`sdk.save.set`](saves.md#sdk.save.set) | Up to 1 MiB for all values together. One value can use all of it. The size of a value is the number of UTF-8 bytes of `JSON.stringify(value)`. |
| [`sdk.save.set`](saves.md#sdk.save.set) | Up to 60 calls in any 60 seconds on one page, counted over all keys. A call that fails after it was sent counts. A call refused with `INVALID_ARGS` does not. |
| [`sdk.share.respond`](share.md#sdk.share.respond) | 10 changes a day for each link. |
| [`sdk.share.respond`](share.md#sdk.share.respond) | 30 writes a minute for each player. Votes, counters, new share links and answers of all cards count together. |
| [`sdk.share.tallyLink`](share.md#sdk.share.tallyLink) | 20 new links for each player and card in 24 hours. |
| [`sdk.share.tallyLink`](share.md#sdk.share.tallyLink) | 30 writes a minute for each player. Votes, counters, new share links and answers of all cards count together. |
| [`sdk.shared.add`](shared.md#sdk.shared.add) | 30 writes a minute for each player. Votes, counters, new share links and answers of all cards count together. |
| [`sdk.shared.vote`](shared.md#sdk.shared.vote) | 10 votes a day for each player and poll. The same option again does not count. |
| [`sdk.shared.vote`](shared.md#sdk.shared.vote) | 30 writes a minute for each player. Votes, counters, new share links and answers of all cards count together. |
| [`sdk.state.set`](state.md#sdk.state.set) | `patch`: 16 KiB as JSON. |
| [`sdk.workshop.packs.apply`](workshop.md#sdk.workshop.packs.apply) | 1 to 10000 changes for each call. |

## Files of the card {#files}

| Part | Limit |
|---|---|
| `card.css` | 512 KiB |
| `opening.html` | 100 MB |
| Opening page of an extension | 512 KiB |
| One display rule, search text and content | 512 KiB |
| All display rules together | 32 MiB |
| `sharedState` in `rules.json` | 16 polls and 16 counters. See [Votes, counters and rankings](shared.md#declare). |

A size counts the bytes of the text in UTF-8. A Chinese character has 3 bytes.
