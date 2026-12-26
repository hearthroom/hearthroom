# Card formats

What the format of a card changes, and how to move a card here from another platform.

The format of a card says for which platform its styles were written. It changes how styles in [display rules](rules.md) are applied and whether the page can be light. It does not change what the AI reads.

An import sets the format. A new card needs one only when its page has to follow the light or dark setting of the player.

## The formats {#formats}

`cardFormat` in `rules.json`:

| `cardFormat` | Styles in display rules | Light and dark | A whole HTML document in a code block |
|---|---|---|---|
| empty, or `mmd` | Apply to the whole page | Always dark | Its content is drawn in the message |
| `tavern` | Apply only inside messages | Follows the player | Runs in a frame of its own |
| `fengyue` | Apply to the whole page | Follows the player | Its content is drawn in the message |

- Any other value is treated as `mmd`.
- With `tavern`, the page puts `.mes_text ` before every selector. `p { … }` changes the paragraphs of messages, and `body { … }` changes nothing.
- With `fengyue`, a tap on an opening choice sends it. See [opening choices](opening.md#choices).
- [Card styles](styles.md#card-css) apply to the whole page in every format.

For a new card that is light for some players and dark for others, set `"cardFormat": "tavern"` in `rules.json` and write all styles for the page into the [card styles](styles.md#card-css). A card that always looks the same needs no format and sets its [own colours](styles.md).

## Cards from SillyTavern {#tavern}

Import the PNG or JSON file of the card in the editor or with the [command line tool](https://cli.hearthroom.club). The persona, the openings, the lorebook and the regex scripts are taken over, and the format becomes `tavern`.

A document in a code block runs in its own frame with jQuery, jQuery UI, Lodash and Font Awesome loaded. `sdk` is not defined in it.

## Cards from Meimo Island (MMD) {#mmd}

Import the rules file, the lorebook and the persona. In the rules file:

| Key | Becomes |
|---|---|
| `chatVersion: 1` | A card on the sandbox page. Older files use the classic page. |
| `statusbar` | The [function bar](rules.md#function-bar) |
| `beginning` | The opening message |
| `regex_scripts` | Display rules. `trimStrings`, `markdownOnly`, `promptOnly`, `runOnEdit`, `substituteRegex`, `minDepth` and `maxDepth` are not taken over. |
| `pageDepth` | The layer of the function bar on the classic page. The sandbox page does not use it. |

Scripts written for the sandbox page of MMD run here with the same `sdk` and the same `data-chat` names. These parts of the input area differ:

- The shortcuts, the send button, the model button and the "more" button are `div` elements with `role="button"`. `button[data-chat="send"]` and `:disabled` match nothing.
- The name of a shortcut is in `data-shortcut`. `[data-action="model"]` is only the model button.
- The model button and the send button exist twice, for the low and the tall input box. `document.querySelector` returns the first one.
- There are more levels between the elements. A selector with `>` or `+` that worked on MMD can match nothing.
- `instruction-bar`, `instruction-chip`, `instruction-back` and `assistant-tip` do not exist.

## Cards from AI Fengyue {#fengyue}

Import the card in the editor. Its own page styles go to the [card styles](styles.md#card-css), and its introduction page becomes the [opening page](opening.md).

Card styles know the names of the parts of that platform and apply them to the parts here:

| Selector | Part |
|---|---|
| `#customized-answer-content` | Bubble of an AI message |
| `#customized-question-content` | Bubble of a player message |
| `#ai-chat-input` | Input box |
| `#ai-send-button` | Send button |

Only the card styles do this. In a display rule these selectors match nothing, except when the rule has `"cssDialect": "fengyue"`.

## A format for one rule {#dialect}

A display rule can have a field `cssDialect` with the value `tavern`, `mmd` or `fengyue`. The styles of that rule are then treated as written for that platform, whatever the format of the card is. Imports set it. A new rule does not need it.

With `fengyue`, `!important` is removed, `.dark` means the dark page, and rules for `body`, `html` and `:root` are left out.

## Selectors of other platforms {#selectors}

These class names and ids of other platforms also exist on the page, so that styles written for them keep working: `.mes`, `.mes_text`, `#msglistview`, `#scrollview`, `.chat-scope-box`, `#chat`.

New cards use the [`data-chat` names](layout.md#nodes).

## Common mistakes {#mistakes}

- **Styling the page from a display rule of a `tavern` card.** Those styles reach only messages. Use the card styles.
- **Setting `data-theme` on the page.** The platform sets it and changes it back. Choose the format or set colours.
- **Changing the format of a card that already looks right.** Its styles are then applied in another way. Change it only when the card looks wrong.
