# ⚡ Blip — text expander for Chrome & Brave

Type `;;pr` in any text box on any site and it becomes your saved text.
Works in Gmail, GitHub, ChatGPT, Claude, Jira, Notion, Slack — anywhere you can type.

No account, no server, no network calls. Everything lives in `chrome.storage.local` on your machine.

---

## Install it (30 seconds)

1. Open `chrome://extensions` (or `brave://extensions`)
2. Turn on **Developer mode** — top right
3. Click **Load unpacked**
4. Pick this folder: `C:\Projects\MyCodesBackup\Blip`

The manager opens automatically with six starter snippets.

---

## Using it

| You type | What happens |
| --- | --- |
| `;;pr` | Exact match, nothing else starts with it → expands instantly |
| `;;fi` | Several matches → a picker appears; `↑` `↓` to choose, `Tab` to insert |
| `Esc` | Dismiss the picker |
| `Alt+Shift+B` | Open the snippet manager |
| Right-click selected text | "Save selection as a Blip snippet" |

You don't have to think up snippets — see **Repeat detection** below.

`;;` only fires at a word boundary, so `http;;x` inside a URL never triggers.

### Placeholders

| Token | Becomes |
| --- | --- |
| `{{cursor}}` | Where the caret lands after expanding |
| `{{clipboard}}` | Whatever you last copied |
| `{{date}}` `{{time}}` `{{datetime}}` `{{iso}}` | Now, formatted |
| `{{url}}` `{{domain}}` `{{title}}` | The current page |
| `{{uuid}}` | A random id |

---

## Repeat detection

The reason people abandon text expanders is that creating snippets is a chore you have
to remember to do. So Blip does the noticing for you: type the same thing three times
and a card appears offering to turn it into a snippet.

**This means Blip is watching what you type, so the storage model is built around not
keeping it:**

- What gets written to disk is a **hash and a count**. Never the text.
- On the third sighting the raw text is already in memory — Blip just watched you type
  it — so the card can quote it back without a copy having been stored beforehand.
- Say "Never this" and that hash is muted permanently.
- Counts expire after 30 days; only the 400 most recent are kept.
- **Settings → Forget all** wipes every hash and count instantly.

Nothing is counted at all if it:

- is under 25 characters or over 600 (not worth a shortcut)
- contains a run of 8+ digits (card, account, phone), a 28+ character token
  (API key, JWT), a PEM header, or an email address
- sits in a field whose name, id, label, or placeholder mentions
  password, otp, cvv, card, ssn, pin, token, secret, api, auth, account, iban…
- is on a site in your blocklist
- was pasted rather than typed

It asks at most once every 10 minutes, and the whole feature has an off switch in
Settings. Detection runs only in the top frame.

---

## How it works

```
manifest.json          MV3 config, permissions, content-script registration
src/content.js         the engine — runs on every page
src/background.js      service worker: starter data, context menu, hotkey
src/options.html/css/js  the manager
src/popup.html/css/js    toolbar popup
src/theme.css          shared design system
tools/make-icons.mjs   generates icons/*.png from scratch (node, no deps)
tools/serve.mjs        dev-only static server for previewing the UI
tools/test-harness.html drives content.js in a normal tab for testing
```

The three hard parts, and how each is handled:

**1. Finding the caret.** The web has three kinds of text box and they share no API.
`<input>` and `<textarea>` expose `.value` + `.selectionStart`. Everything else
(Gmail, ChatGPT, Notion, Slack) is a `contenteditable` div where you have to walk the
DOM `Selection` and its text nodes. `editableOf()` and `textBeforeCaret()` in
`content.js` normalise the two.

**2. Typing into React.** Assigning `el.value = x` does not work on a React-controlled
input — React's internal state never learns about it and overwrites your text on the
next render. `document.execCommand('insertText')` is deprecated but is still the only
call that produces the exact event sequence a real keystroke does, so frameworks update
correctly *and* `Ctrl+Z` still undoes it. Manual assignment via the native setter is the
fallback when `execCommand` is refused.

**3. Watching typing without storing it.** See *Repeat detection* above — the trick is
that the third occurrence is observed live, so a hash-and-count store is enough to make
a suggestion that quotes your exact text.

**4. Positioning the picker.** `contenteditable` gives you a caret rectangle straight
from the `Range`. `<input>`/`<textarea>` give you nothing, so `caretRect()` builds an
invisible clone of the field with identical computed styling, drops a zero-width marker
at the caret offset, and reads that marker's position back. This is the standard
"mirror div" trick.

---

## Design

Everything on screen is a physical object on paper: hard black outline, hard shadow with
zero blur. Pressing a button moves it 4px into its own shadow, so a click bottoms out
like a key instead of fading. Five saturated colours, no gradients, no grey-on-grey.
All of it lives in `src/theme.css`.

---

## Working on it

Regenerate icons:

```bash
node tools/make-icons.mjs
```

Preview the manager UI in a normal tab (it falls back to `localStorage` when
`chrome.storage` isn't there):

```bash
node tools/serve.mjs
```

Then open `http://localhost:4321/src/options.html`, or
`http://localhost:4321/tools/test-harness.html` to exercise the expansion engine
against an input, a textarea, and a contenteditable.

After editing any file, hit the reload arrow on the extension card in
`chrome://extensions`, then refresh whatever tab you're testing in — content scripts
are injected at page load.

---

## Known limits

- Doesn't run on `chrome://` pages or the Web Store — Chrome blocks all extensions there.
  The popup falls back to copying the snippet to your clipboard.
- Inside heavily virtualised editors (Google Docs' canvas renderer, Monaco/VS Code web)
  there is no real text node to write into, so expansion won't fire.
- `{{clipboard}}` needs clipboard permission; if the browser refuses, it expands to
  an empty string rather than failing the whole snippet.
# blip
