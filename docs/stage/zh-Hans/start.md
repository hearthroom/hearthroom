# 开始

卡片可以为聊天页加上什么、第一张有画面和存档的卡片，以及接下来读哪一页。

舞台是玩家和卡片对话的页面。卡片可以改变它：颜色、回复的样子、按钮，以及卡片自己的整个画面。做法是使用 HTML、CSS 和 JavaScript。

## 各部分写在哪里 {#parts}

| 部分 | 文件 | 编辑器里的位置 | 说明 |
|---|---|---|---|
| 颜色与外观 | `card.css` | 卡片样式 | [样式与颜色](styles.md) |
| 把 AI 写的文字变成面板和按钮 | `rules.json` | 显示规则 | [显示规则](rules.md) |
| 行为 | 显示规则里的 `<script>` | 显示规则 | [脚本](scripts.md) |
| 一直看得到的按钮 | `rules.json` 的 `mountTrigger` | 功能栏 | [功能栏](rules.md#function-bar) |
| 第一条消息之前的页面 | `opening.html` | 开场网页 | [开场网页与开场选项](opening.md) |

这些文件属于卡片文件夹，由[命令行工具](https://cli.hearthroom.club)读写。网页上的编辑器修改的是同一份内容。

## 第一张卡片 {#first-card}

这张卡片在顶部的栏有一个按钮，按下后打开一个画面，玩家可以收集金币。重新加载或换一台设备之后，金币仍然在。

1. 创建卡片，写好人设和开场白。
2. 添加一条显示规则，寻找的文字是 `[coins-script]`，内容如下：

```html
<script>
sdk.on('ready', () => {
  let coins
  try {
    coins = sdk.save.get('coins') ?? 0
  } catch (error) {
    return sdk.debug.log('这个页面没有存档：', error.code)
  }

  document.getElementById('open-coins')?.remove()
  const open = document.createElement('button')
  open.id = 'open-coins'
  open.textContent = '金币'
  open.onclick = () => { draw(); sdk.stage.open('content') }
  document.querySelector('[data-slot="header-extra"]').append(open)

  const draw = () => {
    sdk.stage.el().innerHTML = `
      <h2>${coins} 枚金币</h2>
      <button id="collect">收集一枚</button>
      <button id="tell">告诉角色</button>
      <button id="close">关闭</button>
    `
    document.getElementById('collect').onclick = async () => {
      coins += 1
      draw()
      try {
        await sdk.save.set('coins', coins)
      } catch (error) {
        coins -= 1
        draw()
        sdk.debug.log('保存失败：', error.code)
      }
    }
    document.getElementById('tell').onclick = () => {
      sdk.stage.close()
      sdk.message.send(`我拿出 ${coins} 枚金币。`).catch((error) => sdk.debug.log('没有发送：', error.code))
    }
    document.getElementById('close').onclick = () => sdk.stage.close()
  }
})
</script>
```

3. 保存卡片，用“试玩草稿”打开。

使用卡片文件夹时，同一条规则写在 `rules.json`。`replace` 是一段 JSON 文字，换行写成 `\n`：

```json
{
  "pageMode": "sandbox",
  "rules": [
    {
      "name": "coins",
      "find": "[coins-script]",
      "replace": "<script>\nsdk.on('ready', () => sdk.debug.log('Card started'))\n</script>"
    }
  ]
}
```

样式写在同一个文件夹的 `card.css`。人设与其他文件见[卡片文件夹说明](https://cli.hearthroom.club/guides/card-folder/)。

这段脚本用[固定的名称](layout.md#nodes)找到页面上的位置，在[作者舞台](layout.md#stage)画出画面，用 [`sdk.save`](saves.md) 保留数值，用 [`sdk.message.send`](messages.md) 替玩家说话。

## 依照要做的事找页面 {#tasks}

| 要做的事 | 页面 |
|---|---|
| 保留进度 | [存档与缓存](saves.md) |
| 让 AI 改变金钱、地点或好感 | [卡片数值](state.md) |
| 让 AI 依固定的字段回答 | [卡片工具](tools.md) |
| 让几个角色各自思考 | [一张卡里有多个 AI](contexts.md) |
| 显示卡片自己的画面 | [作者舞台](layout.md#stage) |
| 读取之前说过的话 | [对话历史](history.md) |
| 显示 AI 正在做什么，或回复为什么失败 | [模型与回复状态](generation.md) |
| 让玩家保留几段故事 | [对话存档](archives.md) |
| 让朋友回答、投票或比赛 | [分享链接](share.md)、[投票、计数与排行](shared.md) |

## 两种聊天页 {#page-kinds}

在编辑器创建的卡片使用沙箱页。自己写 `rules.json` 时，要设置 `"pageMode": "sandbox"`。这个字段就是编辑器的“聊天页”，决定卡片使用哪一种页面：

| `pageMode` | 页面 |
|---|---|
| `sandbox` | 这份文档说明的页面。 |
| `classic`，或没有值 | 较早的页面。那里没有这份文档的 `sdk` 和 `data-chat` 名称。 |
| `immersive` | 较早的值，新卡片不使用。 |

传统页的脚本可以使用下列功能，和 `sdk` 的同名功能相同：

| 传统页 | 说明 |
|---|---|
| `window.stage.share`、`window.stage.shared` | [分享链接](share.md)、[投票、计数与排行](shared.md) |
| `window.stage.history` | [对话历史](history.md) |
| `window.stage.workshop` | [扩展包](workshop.md) |
| `window.stage.state.get`、`window.stage.state.of` | [卡片数值](state.md) |
| `window.stage.archive.start` | [对话存档](archives.md) |

在 `sdk.share.link` 会抛出错误的情形下，`window.stage.share.link` 返回 `null`。

## 常见错误 {#mistakes}

- **出现 `sdk is not defined`。** 卡片使用传统页，或脚本写在[开场网页](opening.md)里。
- **用预览检查存档和 AI 调用。** 编辑器的预览没有提供每一项功能。要用“试玩草稿”测试。
- **一次写完全部。** 从上面的示例开始，一次改一个地方，并查看[调试面板](scripts.md#debug)。
