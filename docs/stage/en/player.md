# Names and languages

Read the names and pictures of the player and the character, and show Chinese text in the form the player reads, Traditional or Simplified.

A screen of the card can greet the player by name and follow the language of the page.

## Greet the player {#names}

```js
const user = sdk.user.get()
const role = sdk.role.get()
const line = document.createElement('p')
line.textContent = `${role.name} bows to ${user.nickname || 'the traveller'}.`
sdk.stage.el().append(line)
sdk.stage.open('content')
```

The player chooses the name. It can contain any characters, so put it on the page with `textContent` and not with `innerHTML`. In persona, opening and display rules, write `{{user}}` and `{{char}}` instead.

## Follow the language {#language}

`locale` is the language of the page, not of the card. Prepare the texts of the screen for the languages the card supports:

```js
const words = { en: 'Bag', ja: '持ち物', ko: '가방', 'zh-Hant': '背包', 'zh-Hans': '背包' }
const { locale } = sdk.user.get()
sdk.stage.el().textContent = words[locale] ?? words.en
sdk.stage.open('content')
```

## Traditional and Simplified Chinese {#chinese}

The page shows the replies of the AI in the Chinese script of the player. Text that a script writes is not changed by itself. `sdk.text.convert` does the same for it:

```js
const label = document.createElement('p')
sdk.stage.el().append(label)
sdk.stage.open('content')
sdk.text.ready().then(() => {
  label.textContent = sdk.text.convert('后来，雨停了。')
})
```

The page does not change these parts of a reply:

- attributes such as `title`, and `content` in CSS;
- elements with `translate="no"` or the class `notranslate`, and everything in them;
- text that a script puts on the page.

A script that searches the text of a message has to look for both forms, or compare with text that went through `sdk.text.convert`.

## Reference {#reference}

### `sdk.user.get` {#sdk.user.get}

#### Name

`sdk.user.get` - read the player's name, picture and language

#### Synopsis

```ts
sdk.user.get(): { nickname: string; avatarUrl: string; locale: string }
```

#### Description

The call is synchronous. The values can change while the page is open.

#### Return value

an object.

- `nickname`: the name the player uses in this conversation. It can be empty.
- `avatarUrl`: the address of the picture. It can be empty.
- `locale`: the language of the page: `en`, `ja`, `ko`, `zh-Hant` or `zh-Hans`. It can be empty.

#### Errors

None.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Examples

```js
const { nickname, locale } = sdk.user.get()
sdk.debug.log(nickname, locale)
```

#### See also

[`sdk.role.get`](#sdk.role.get), [Follow the language](#language)

### `sdk.role.get` {#sdk.role.get}

#### Name

`sdk.role.get` - read the character's name and picture

#### Synopsis

```ts
sdk.role.get(): { name: string; avatarUrl: string }
```

#### Description

The call is synchronous.

#### Return value

an object.

- `name`: the name of the character.
- `avatarUrl`: the address of the picture. It can be empty.

#### Errors

None.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Examples

```js
sdk.stage.el().textContent = sdk.role.get().name
sdk.stage.open('content')
```

#### See also

[`sdk.user.get`](#sdk.user.get)

### `sdk.text.convert` {#sdk.text.convert}

#### Name

`sdk.text.convert` - change a text to the Chinese script of the player

#### Synopsis

```ts
sdk.text.convert(text: string): string
```

#### Description

Returns the text in Traditional or Simplified Chinese, as the page shows the replies. The call is synchronous. The text comes back unchanged when the language of the card already fits the player, when the player does not read Chinese, and as long as the dictionary is not loaded.

#### Parameters

- `text` (`string`): the text. Any other value is turned into a text.

#### Return value

the text.

#### Errors

None.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Examples

```js
sdk.text.ready().then(() => sdk.debug.log(sdk.text.convert('头发')))
```

#### See also

[`sdk.text.ready`](#sdk.text.ready), [Traditional and Simplified Chinese](#chinese)

### `sdk.text.ready` {#sdk.text.ready}

#### Name

`sdk.text.ready` - wait for the dictionary of sdk.text.convert

#### Synopsis

```ts
sdk.text.ready(): Promise<void>
```

#### Description

The dictionary is loaded once for the page. Every call returns the same Promise.

#### Return value

a Promise. It is fulfilled when `sdk.text.convert` can change text, and at once when nothing has to be changed.

#### Errors

None.

#### Versions

- Available since 2026-10-06.

Every page that runs card scripts has it.

#### Examples

```js
sdk.text.ready().then(() => sdk.debug.log('Ready to convert'))
```

#### See also

[`sdk.text.convert`](#sdk.text.convert)
