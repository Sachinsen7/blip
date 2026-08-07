<div align="center">

# ⚡ Blip

**Type `;;pr` in any text box, on any site. It becomes your saved text.**

Works in Gmail, GitHub, ChatGPT, Claude, Jira, Notion, Slack — anywhere you can type.

![Manifest V3](https://img.shields.io/badge/Manifest-V3-FFD400?style=flat-square&labelColor=12100E)
![Zero dependencies](https://img.shields.io/badge/dependencies-0-00D19B?style=flat-square&labelColor=12100E)
![Local only](https://img.shields.io/badge/network%20calls-none-4D7CFE?style=flat-square&labelColor=12100E)
![License](https://img.shields.io/badge/license-MIT-B15BFF?style=flat-square&labelColor=12100E)

<img src="docs/picker.png" alt="Blip's snippet picker open on a live page" width="760">

</div>

---

---

## Why

You retype the same text dozens of times a day and never notice it. The same LLM prompt.
The same PR template. The same "can you share the console output and steps to reproduce?"

Blip removes that. Two keystrokes instead of two sentences — and it **notices what you
retype and offers to save it for you**, so your library builds itself.

No account. No server. No network calls anywhere in the codebase. Everything lives in
`chrome.storage.local` on your machine.

## Install

Chrome, Brave, and Edge:

```bash
git clone [https://github.com/Sachinsen7/blip.git](https://github.com/Sachinsen7/blip)
```

1. Open `chrome://extensions` (or `brave://extensions`, `edge://extensions`)
2. Turn on **Developer mode** — top right
3. Click **Load unpacked** and select the cloned folder

The manager opens with six starter snippets. Pin the toolbar icon while you're there.

> Extensions cannot run on the New Tab page, the address bar, or `chrome://` pages —
> that's a browser rule, not a Blip limitation. Test it on any `https://` site.

## Screenshots

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/manager.png" alt="The Blip snippet manager" width="100%"><br>
      <sub><b>The manager</b> — every snippet, colour-coded, with a live editor.</sub>
    </td>
    <td width="50%" valign="top">
      <img src="docs/suggest.png" alt="Blip offering to save repeated text as a snippet" width="100%"><br>
      <sub><b>It notices for you</b> — the third time you retype something.</sub>
    </td>
  </tr>
</table>

## Use

| Action | Result |
| --- | --- |
| `;;pr` | Exact, unambiguous match → expands instantly |
| `;;fi` | Several matches → picker appears; `↑` `↓` to choose, `Tab` to insert |
| `;;` | Shows every snippet — browse mode |
| `Esc` | Dismiss the picker |
| `Alt` + `Shift` + `B` | Open the snippet manager |
| Right-click selected text | *Save selection as a Blip snippet* |

`;;` only fires at a word boundary, so `http;;x` inside a URL never triggers.

### Placeholders

| Token | Becomes |
| --- | --- |
| `{{cursor}}` | Where the caret lands after expanding |
| `{{clipboard}}` | Whatever you last copied |
| `{{date}}` `{{time}}` `{{datetime}}` `{{iso}}` | Now, formatted |
| `{{url}}` `{{domain}}` `{{title}}` | The current page |
| `{{uuid}}` | A random id |

**The best trick:** copy some broken code, then type `;;fix` in ChatGPT or Claude. Your
prompt *and* the code both land in the box.

## It finds snippets for you

People abandon text expanders because creating snippets is a chore you have to remember.
So Blip does the noticing: type the same thing three times and a card offers to save it.

That means Blip observes what you type — so the storage model is built around **not
keeping it**:

- What reaches disk is a **hash and a count**. Never the text.
- On the third sighting the raw text is already in memory — Blip just watched you type
  it — so the card can quote you without a copy ever having been stored.
- "Never this" mutes that hash permanently.
- Counts expire after 30 days; only the 400 most recent survive.
- **Settings → Forget all** wipes everything instantly.

Nothing is counted at all if it:

- is under 25 or over 600 characters
- contains 8+ consecutive digits (card, account, phone), a 28+ character token
  (API key, JWT), a PEM header, or an email address
- sits in a field whose name, id, label or placeholder mentions
  `password` `otp` `cvv` `card` `ssn` `pin` `token` `secret` `api` `auth` `account` `iban`
- is on a site in your blocklist, or was pasted rather than typed

It asks at most once every 10 minutes, runs only in the top frame, and has an off switch.

## How it works

```
manifest.json             MV3 config, permissions, content-script registration
src/content.js            the engine — runs on every page
src/background.js         service worker: starter data, context menu, hotkey
src/options.*             the snippet manager
src/popup.*               toolbar popup
src/theme.css             shared design system
tools/make-icons.mjs      generates icons/*.png from scratch (node, no deps)
tools/serve.mjs           dev-only static server for previewing the UI
tools/test-harness.html   drives content.js in a normal tab for testing
```

Four problems worth reading about:

**1. There is no single "text box" on the web.** `<input>` and `<textarea>` expose
`.value` and `.selectionStart`. Everything else — Gmail, ChatGPT, Notion, Slack — is a
`contenteditable` div where you walk the DOM `Selection` and its text nodes instead.
`editableOf()` and `textBeforeCaret()` normalise both into one shape.

**2. You cannot type into React by assignment.** Setting `el.value = x` on a controlled
input does nothing lasting: React holds its own copy of the state and overwrites yours on
the next render. `document.execCommand('insertText')` is deprecated but remains the only
call that produces the exact event sequence a real keystroke does — so frameworks update
correctly *and* `Ctrl+Z` still works. The native property setter is the fallback.

**3. Nothing tells you where the caret is on screen** inside an `<input>`. So
`caretRect()` builds an invisible clone of the field with identical computed styling,
drops a zero-width marker at the caret offset, and reads that marker's position back.
The "mirror div" technique — it's why the picker appears at your cursor.

**4. Watching typing without storing it.** See above: because the third occurrence is
observed live, a hash-and-count ledger is enough to make a suggestion that quotes your
exact words.

## Design

Everything on screen is a physical object on paper — hard outline, hard shadow, zero
blur. Pressing a button moves it 4px into its own shadow, so a click bottoms out like a
key instead of fading out. Five saturated colours, no gradients, no grey-on-grey.

It all lives in `src/theme.css`. `--snap` is the press timing; change that one value and
the whole app's feel changes.

## Development

```bash
node tools/make-icons.mjs   # regenerate icons/*.png
node tools/serve.mjs        # preview the UI at localhost:4321
```

- `http://localhost:4321/src/options.html` — the manager (falls back to `localStorage`
  when `chrome.storage` isn't present)
- `http://localhost:4321/tools/test-harness.html` — drives the expansion engine against
  an input, a textarea and a contenteditable

After editing any file: hit **reload ↻** on the extension card in `chrome://extensions`,
then refresh the tab you're testing in. Content scripts only inject at page load.

## Limits

- **Browser-internal pages** (`chrome://`, New Tab, the Web Store, the address bar) are
  off limits to every extension. The popup falls back to copying instead.
- **Canvas-rendered editors** — Google Docs, Monaco / VS Code for Web — have no real text
  node to write into, so expansion won't fire.
- **`{{clipboard}}`** expands to an empty string rather than failing the whole snippet if
  the browser denies clipboard access.
- Snippets are stored locally and don't sync across devices yet.

## License

MIT
