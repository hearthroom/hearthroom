# Card authoring guide

This guide covers what a character card consists of, the difference between the two chat pages, how rules and scripts work, and what to check when importing cards from other platforms.

## Card fields

| Field | Description |
|---|---|
| Name, portrait, optional landscape background | The portrait is also used for PNG export and the chat avatar. |
| Summary | Short description shown on the board card. |
| Persona | Who the character is, how they speak, and the rules of the world. |
| Opening | The first message of a conversation. Multiple alternates can be defined. |
| Lorebook | Additional lore triggered by keywords. |
| Rules | Regular-expression rules that turn specific text in replies into layout, status bars or buttons. |
| Chat page | The chat page the card runs on: sandbox or classic. New cards default to sandbox. |

Once the card is saved, the "Try it out" panel on the right of the editor opens the card directly. On wide screens, drag the handle on the panel's left edge to change the preview width.

## Chat pages

Both chat pages share the same interface (header, messages, composer, panels). They differ in where the card's rules and scripts run.

### Sandbox

The card's page and scripts run in an isolated page, separate from the site.

- Styles and scripts can modify the whole chat screen.
- Scripts cannot access the player's login state.
- Actions that cost credits, such as sending or regenerating, respond only to the player's own clicks.

### Classic

Rules are applied directly onto the site's chat page. Use it only when an existing card misbehaves in the sandbox.

### Switching

Use the "Chat page" option in the "Basics" section of the editor. After switching an existing card to the sandbox, open "Try it out" and check that the function bar, panels inside the opening, floating buttons, menus and panels look the same as before. Most cards need no changes; if an effect is missing, see "Migrating from classic".

### Sidebars

When a fixed button bar pinned to the left or right edge overlaps the messages, the chat page moves the message column inward so nothing is covered. This applies to both sandbox and classic chat pages.

Automatic detection only handles bars flush with the screen edge and about 48px wide or less. Full-screen dialogs, floating panels in the middle, and wider bars are left alone. Set the CSS variable `--lt-dock` on the sidebar's outermost element to override detection. Setting it in the element's `style` attribute works for every card format:

| Value | Effect |
|---|---|
| `left` / `right` | Treated as a sidebar docked on that side. It need not touch the edge, and the width limit rises to 30% of the message column. |
| `none` | No space is made for this element. Set it on `:root` to turn off the adjustment for the whole card (display-rule styles on SillyTavern-format cards apply only inside messages, so `:root` has no effect there). |

```html
<div id="my-sidebar" style="position: fixed; left: 0; top: 30%; --lt-dock: left;">…</div>
```

If making room would leave the column narrower than 75% of its original width, nothing is adjusted. The space actually reserved is exposed on `<html>` as `--lt-canvas-dock-left` and `--lt-canvas-dock-right` (absent when no adjustment is made), so the card can align its own elements to it.

## Rules

Each rule can target AI replies, player messages, system messages, or any mix. New rules default to AI replies; existing rules without a target setting still apply to all three. SillyTavern imports keep the original user/AI placement. Selecting none leaves the rule saved without applying it to messages. The function bar still expands through all enabled rules.

A rule consists of a "find" part and a "replace" part. Reply text passes through all rules, in order, before it is displayed.

### Find

A fixed string (for example `《status》`) or a regular expression (for example `/<status>([\s\S]*?)<\/status>/g`). With a regular expression, `$1`, `$2` in the replacement refer to capture groups.

### Replace

Any HTML, including `<style>` and `<script>`. The `<style>` blocks from all rules are merged into one stylesheet; each `<script>` runs once per card.

### Card styles and priority

The editor's **Card styles** field holds CSS for the whole card. Paste CSS directly, without `<style>` tags or a matching pattern; it is installed once when the chat page opens. In a CLI card folder, put the same CSS in `card.css`. The file can contain up to 512 KiB of UTF-8 text.

Put CSS written for AI Fengyue in **Card styles**; no style-source selection is needed. Only this field automatically maps known Fengyue selectors such as `#customized-answer-content`, `#ai-chat-input` and `#ai-send-button` to the bubbles, input box and send button here. Other selectors in this field apply as written, so one stylesheet can mix Fengyue and site selectors; `.mes` is not treated as a Tavern source marker. Reimport an older Fengyue card to use the latest Fengyue compatibility.

Display-rule `<style>` blocks keep their original policy: existing `cssDialect` values and compiled style markers stay in effect; otherwise the card format applies (Tavern scopes styles to messages, other formats apply them as written). Display rules do not gain automatic Fengyue selector mapping.

Card styles sit above the platform defaults and theme, and below display-rule styles. Use a display rule when a style needs to override the card's base appearance. Existing imported cards keep their saved style settings and priority; opening and saving them does not require choosing a source or changing those settings.

### Common style variables

These variables work on both chat pages. Write them on `.canvas-root` in Card styles to change the base appearance.

| Appearance | Variable |
|---|---|
| AI bubble background | `--lt-canvas-bubble-ai-bg` |
| Bubble text (shared by AI and player) | `--lt-canvas-bubble-fg` |
| Player bubble background | `--lt-canvas-bubble-user-bg` |
| Input field background | `--lt-canvas-composer-field-bg` |
| Send button background | `--lt-canvas-send-bg` |
| Accent colour | `--lt-canvas-accent` |
| Font family (a CSS font-family list) | `--lt-canvas-font` |
| Chat background | `--lt-canvas-bg` |

```css
.canvas-root {
  --lt-canvas-bubble-ai-bg: #243447;
  --lt-canvas-bubble-fg: #f2f2f5;
  --lt-canvas-bubble-user-bg: #37465b;
  --lt-canvas-composer-field-bg: #1e2938;
  --lt-canvas-send-bg: #355a7c;
  --lt-canvas-accent: #8fc9ff;
  --lt-canvas-font: system-ui, sans-serif;
  --lt-canvas-bg: #121b28;
}
```

Existing MMD variables, including `--background-color`, `--primary-font-color` and `--input-background-color`, remain supported. A variable changes the elements that use it; direct CSS from the card can take priority.

### Function bar

The "Function bar" field in the rules editor is content pinned above the message list. It is visible to the player and never sent to the model. The usual pattern is to place trigger words there (for example `【status】【theme】`) and let rules expand them into the actual panels.

### Macros

| Macro | Value |
|---|---|
| `{{user}}` | The player's name |
| `{{char}}` | The character's name |
| `{{random::a::b}}` | One random option (also accepts `{{random:a,b}}` and `\:` inside URLs) |

### Limits

- A single rule is limited to 512 KB.
- When the whole rule set exceeds its limit, the editor shows by how much.

The "Test" box in the rules editor takes a sample reply and shows the result of applying the rules.

## Stage API

A card on the sandbox page can keep saves, send messages, show a screen of its own and use several AIs, all with `sdk`. The [Stage API](/en/developers/stage) describes every method and event with its parameters, errors, limits and an example, and lists the parts of the page whose names do not change.

| To | Read |
|---|---|
| Make a first card with a screen | [First steps](/en/developers/stage/start) |
| Keep a player's progress | [Saves and cache](/en/developers/stage/saves) |
| Show a screen, buttons or a sidebar of your own | [Page layout and the author stage](/en/developers/stage/layout) |
| Change colours and styles | [Styles and colours](/en/developers/stage/styles) |
| Send messages and follow the reply | [Messages](/en/developers/stage/messages) |
| Use several AIs in one card | [Several AIs in one card](/en/developers/stage/contexts) |
| Get answers in fixed fields | [Card tools](/en/developers/stage/tools) |
| Write scripts; play sound, share pictures and copy text | [Scripts](/en/developers/stage/scripts) |
| Make a share link and collect friends' answers | [Share links](/en/developers/stage/share) |
| Add votes, counters and rankings | [Votes, counters and rankings](/en/developers/stage/shared) |
| Read the whole conversation | [Conversation history](/en/developers/stage/history) |
| Move a script here from another platform | [Card formats](/en/developers/stage/card-formats) |
| Handle errors | [Error codes](/en/developers/stage/errors) |

The numbers of votes and counters are under “Player polls and counters” in the editor, where you can also pause and reset them. `hearthroom card state` does the same. An AI agent can read the same text with `hearthroom docs stage`.

## Migrating from classic

On the classic page, rules are applied onto the site's chat page. The selectors authors commonly use are `.mes` (message), `.mes_text` (body), `.mes.Ai` / `.mes.User` (speaker), `#msglistview` (list) and `.chat-scope-box` (chat area). All of them also exist on the sandbox page.

- Cards that only use styles and text replacement need no changes.
- Booting scripts through `<img onerror="…">` works in the sandbox. Engine fragments placed in the function bar or the opening are executed.
- Scripts that read or write other parts of the site page should use `sdk` instead.
- `localStorage` works in the sandbox, but the data lives only under the card's own origin. Use `sdk.save.*` to keep it across devices.

## Importing

| Source | How |
|---|---|
| SillyTavern | Drop a PNG or JSON character card into the "Basics" section. Persona, opening, lorebook and regex scripts are filled in; the embedded image becomes the portrait background; an explicit main background takes precedence. |
| Meimo Island (MMD) three-file set | Import the rules file (with the opening and `chatVersion`), Lorebook JSON and persona TXT; partial sets update only the supplied fields and keep existing draft text. `chatVersion: 1` selects the sandbox page, older files select classic, and an enabled **No auto side spacing** rule is added by default. |

After importing, check the result in "Try it out", then save and publish.

## Troubleshooting

| Symptom | What to do |
|---|---|
| Blank screen for ten-odd seconds after opening the card | The sandbox page's resources load slowly the first time; later opens are served from cache. If it stays blank past 20 seconds a notice appears; reload the page. |
| The card's tour or overlay covers the screen and blocks scrolling | This is the card's own tutorial layer. Press its skip button. |
| Scripts do nothing | Open the chat from **Play draft** and append `?sdkDebug=1` to the URL to open the debug panel, which shows script errors and `sdk.debug.log` output. |
| Saves fail | Check that keys contain only letters, digits, `_` and `-`, that all keys together stay within 1 MB, and that the card has fewer than 10 keys. |
| Messages are narrower than expected, or docked edge buttons overlap text | Add `--lt-dock: none` to decorative edge elements detected as a sidebar. If an imported MMD card has floating side buttons overlapping messages, disable **No auto side spacing** in **Regex rules** and scope `* { padding: 0 }` to your own container. |
| Choice boxes or panels overlap the paragraph above | Newlines between HTML tags do not render as blank lines here, so negative margins written to cancel them (such as `margin-top: -60px`) pull elements into the text above. Remove the negative margin or set `white-space: pre-line` on the card's wrapper. |
| Status panel reverts to raw text when many characters appear at once | A single rule rolls back when its output for one message exceeds 256 KB (or four times the input length). Move shared `<style>`, `<script>` and outer chrome into a rule that runs once, and keep per-item rules to the data rows. |
| Bottom buttons on a panel sit behind the input bar, or scrolling snaps back to the top | Turn off **Lower layer** in **Regex rules** for full-screen panels. Check `!panel.isConnected` instead of `parentNode !== document.body` in mount timers, and give inner scroll lists a height cap plus `overflow-y: auto`. |
| Clicking a link inside the card shows a connection error | Use `<button type="button">` for tabs and disclosures. For external sites, use a full `https://` `<a href>` with `target="_blank" rel="noopener noreferrer"` instead of `window.open`. The opening page cannot open external links. |
| Script misses Simplified fields in Traditional UI, or a side button disappears | Rule search patterns match both Chinese scripts automatically, whereas your own `<script>` reading DOM text must match both scripts (or call `sdk.text.convert` for script-drawn labels). If an imported button disappears, remove any source-site URL check in the script. |
