# Display rules

Turn what the AI writes into panels, buttons and pictures. The AI still reads its own text.

A display rule finds a piece of text in a message and shows something else in its place. Only the player sees the result. The message itself, and what the AI reads, do not change.

## Write a rule {#write}

Rules are in `rules.json`, or under "Display rules" in the editor:

```json
{
  "rules": [
    {
      "name": "mood",
      "find": "/\\[mood:(\\w+)\\]/",
      "replace": "<span class=\"mood\">$1</span>",
      "targets": ["ai"]
    }
  ]
}
```

With this rule, `[mood:calm]` in a reply is shown as the word "calm" in an element of the class `mood`. Tell the AI in the persona to write such a marker.

| Field | Meaning |
|---|---|
| `find` | What to look for. Must not be empty. |
| `replace` | The HTML to show. It can contain `<style>` and `<script>`. When it is empty, the text that was found is not shown. |
| `targets` | The messages the rule applies to: `ai`, `user`, `system`. Without it, all of them. |
| `enabled` | `false` turns the rule off. |
| `name` | A name for the author. |

`find` has two forms:

- Plain text, for example `[map]`. Every occurrence is found.
- A regular expression between slashes, for example `/\[mood:(\w+)\]/i`. The flags gimsuy are allowed, and `g` is always on.

Chinese characters in `find` match their Traditional and Simplified forms.

`replace` can contain:

| Written | Shown |
|---|---|
| `$1` to `$99` | The text of that group. A group that does not exist stays as written. |
| `$hp` | The value of `hp`, when group 1 has the form `hp::85;;mood::shy` |
| `{{user}}`, `{{char}}` | The names of the player and the character |
| `{{random::red::blue}}` | One of the options |

Inside `<style>` and `<script>`, none of these is replaced. A script reads names with [`sdk.user` and `sdk.role`](player.md), and finds the text of a group in an element of the same rule.

Rules run from top to bottom, each on the result of the one before. They also run while the AI is still writing.

## Limits {#limits}

- `find`, `replace` and `name` of one rule: at most 512 KiB together, in UTF-8.
- All rules of a card: at most 32 MiB.
- The result of one rule in one message: at most 256 KiB, or 4 times the length of the text when that is more.

A rule is skipped in a message, and the text stays as it was, when:

- its regular expression is not valid;
- it can match an empty text;
- its result is over the limit;
- it takes too long.

`hearthroom card render` shows for a sample text which rules apply and which are skipped.

## What the HTML can contain {#html}

After the rules, the text is treated as Markdown and then cleaned.

| Content | Result |
|---|---|
| Ordinary HTML elements, `<svg>`, `<canvas>`, `<video>`, `<audio>` | Kept |
| Unknown tags such as `<mood>` or `<status>` | The tag is removed, its text stays |
| `onclick` and other handlers | Kept. Inside `<svg>` they are removed. |
| Addresses that begin with `javascript:` | Removed |
| `data-*`, `aria-*` and `role` attributes | Not guaranteed. Use `class`. |
| `<iframe>` of another site | Not shown |
| Picture with a relative address, `<img src="x">` | Shows nothing and does not load, but `onerror` runs |
| Text in quotation marks | In a colour of its own |

Because unknown tags are removed only after the rules, a rule can still find them. A marker in square brackets is safer: when no rule finds it, the player sees it and the mistake is noticed.

The styles of all rules are put together when the page opens. What a `<script>` in a rule does is described in [scripts](scripts.md).

## Function bar {#function-bar}

The function bar stands above the messages all the time. It is for buttons and values that the player always needs. Its content is `mountTrigger` in `rules.json`:

```json
{
  "mountTrigger": "[bar]",
  "rules": [
    { "name": "bar", "find": "[bar]", "replace": "<div class=\"bar\">Gold: <b id=\"gold\">0</b></div>" }
  ]
}
```

All rules apply to this text, whatever their `targets` are. The function bar is drawn once, when the page opens. A script changes it later:

```js
const show = (now) => {
  const gold = document.getElementById('gold')
  if (gold && now) gold.textContent = now.data.money
}
show(sdk.state.get())
sdk.on('state:change', show)
```

The AI does not read the function bar. When the text is empty, the page has no function bar. A script belongs in a rule, not in the text of the function bar.

## Status panel and choice buttons {#blocks}

The page draws two blocks by itself, without a rule. The AI only has to write them at the end of a reply:

```text
[status]
Health: 30/100
Mood: calm, curious
Lina: Friend|40/100
Place: Harbour > Lighthouse
[/status]
[choices]
Climb the stairs
Call out
[/choices]
```

`[status]` has one `name: value` per line. The form of the value decides how it looks:

| Value | Shown as |
|---|---|
| `12` | Number |
| `30%`, `30/100` | Bar |
| `Friend\|40/100` | Name with a bar |
| `Strength:3\|Speed:5` | List |
| `Strength:3 Speed:5` | Values side by side |
| `Lina=3, Theo=5` | Labels with numbers |
| `calm, curious` | Labels |
| `Harbour > Lighthouse` | Path |
| anything else | Text |

`[choices]` has one option per line, at most 8. A tap puts the option into the input box and does not send it. A ✎ button after the options only places the cursor in the input box.

Both are drawn in messages of the AI only. When a rule of the card finds the marker first, the rule wins. The colours are in [colours for your own elements](styles.md#chat-vars); the classes `lt-status` and `lt-choices` find the two blocks, `lt-status__row` one line and `lt-choice` one option. The last marker, `[/status]` or `[/choices]`, can be missing.

## Common mistakes {#mistakes}

- **A rule for the AI that also changes the lines of the player.** Set `targets` to `["ai"]`.
- **Expecting line breaks to survive.** Markdown can join lines. Read fields by their name, not by their line.
- **A pattern that needs the closing tag.** The AI can leave it out. Allow the end of the text as well.
- **Large styles in a rule that applies many times.** The result goes over the limit and the rule is skipped. Put shared styles in the [card styles](styles.md#card-css).
- **Hiding a secret with a rule.** The player can still read the message in other ways, and the AI reads it in any case.
