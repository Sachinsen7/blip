/* ============================================================
   Blip — content script
   Runs on every page. Watches what you type into any text box,
   detects the trigger (default ";;"), shows a picker, and swaps
   the trigger for your snippet text.
   ============================================================ */

(() => {
  if (window.__blipLoaded) return;
  window.__blipLoaded = true;

  const DEFAULTS = {
    prefix: ';;',
    enabled: true,
    autoExpand: true,
    showToast: true,
    suggest: true,
    blocklist: []
  };

  const COLORS = {
    yellow: '#FFD400',
    coral: '#FF5D3B',
    mint: '#00D19B',
    sky: '#4D7CFE',
    violet: '#B15BFF'
  };

  let snippets = [];
  let settings = { ...DEFAULTS };

  /* ---------- state for the open picker ---------- */
  let picker = null;      // { host, root, listEl }
  let isOpen = false;
  let activeIdx = 0;
  let matches = [];
  let target = null;      // { el, kind }
  let triggerLen = 0;     // how many chars of trigger text to replace
  let lastEditable = null;

  /* repeat-detector state (see section 9) — declared up here because
     the storage callback below populates it, and a synchronous
     callback would otherwise hit the temporal dead zone */
  const typedCount = new WeakMap();
  let seen = {};
  let muted = {};
  let lastSuggest = 0;

  /* ============================================================
     1. STORAGE — load snippets, stay in sync with the manager
     ============================================================ */

  chrome.storage.local.get(['snippets', 'settings', 'blipSeen', 'blipMuted'], (r) => {
    snippets = r.snippets || [];
    settings = { ...DEFAULTS, ...(r.settings || {}) };
    seen = r.blipSeen || {};
    muted = r.blipMuted || {};
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.snippets) snippets = changes.snippets.newValue || [];
    if (changes.settings) settings = { ...DEFAULTS, ...(changes.settings.newValue || {}) };
    if (changes.blipSeen) seen = changes.blipSeen.newValue || {};
    if (changes.blipMuted) muted = changes.blipMuted.newValue || {};
  });

  function siteBlocked() {
    const host = location.hostname;
    return (settings.blocklist || []).some(
      (d) => d && (host === d || host.endsWith('.' + d))
    );
  }

  /* ============================================================
     2. FIGURING OUT WHERE THE CARET IS
     Three kinds of text box exist on the web and they need
     completely different handling:
       - <input>      -> .value + .selectionStart
       - <textarea>   -> .value + .selectionStart
       - contenteditable (Gmail, ChatGPT, Claude, Notion, Slack)
                      -> DOM Selection + text nodes
     ============================================================ */

  const TEXTY = /^(text|search|url|tel|)$/i;

  function editableOf(el) {
    if (!el || el.dataset?.blipOff !== undefined) return null;
    if (el instanceof HTMLTextAreaElement) return { el, kind: 'value' };
    if (el instanceof HTMLInputElement && TEXTY.test(el.type)) return { el, kind: 'value' };
    if (el.isContentEditable) return { el, kind: 'ce' };
    return null;
  }

  function activeEditable() {
    let el = document.activeElement;
    // walk into shadow roots (Slack, some design systems)
    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
    return editableOf(el);
  }

  /** Text between the start of the line/node and the caret. */
  function textBeforeCaret(t) {
    if (t.kind === 'value') {
      const pos = t.el.selectionStart;
      if (pos === null || pos !== t.el.selectionEnd) return null;
      return t.el.value.slice(0, pos);
    }
    const sel = window.getSelection();
    if (!sel || !sel.isCollapsed || !sel.anchorNode) return null;
    const node = sel.anchorNode;
    if (node.nodeType !== Node.TEXT_NODE) return '';
    return node.data.slice(0, sel.anchorOffset);
  }

  /* ============================================================
     3. TRIGGER DETECTION
     Match  ";;quer"  but only when the ";;" starts at a word
     boundary, so "http;;x" inside a URL never fires.
     ============================================================ */

  function triggerRegex() {
    const p = settings.prefix || ';;';
    const esc = p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('(?:^|[^\\p{L}\\p{N}])' + esc + '([\\p{L}\\p{N}_-]*)$', 'u');
  }

  function findMatches(query) {
    const q = query.toLowerCase();
    return snippets
      .filter((s) => s.shortcut && s.shortcut.toLowerCase().startsWith(q))
      .sort((a, b) => a.shortcut.length - b.shortcut.length || a.shortcut.localeCompare(b.shortcut))
      .slice(0, 8);
  }

  /* ============================================================
     4. PLACEHOLDERS — {{date}}, {{clipboard}}, {{cursor}} ...
     ============================================================ */

  async function resolve(body) {
    let out = body;

    if (out.includes('{{clipboard}}')) {
      let clip = '';
      try { clip = await navigator.clipboard.readText(); } catch { /* denied — leave blank */ }
      out = out.split('{{clipboard}}').join(clip);
    }

    const now = new Date();
    const map = {
      '{{date}}': now.toLocaleDateString(),
      '{{time}}': now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      '{{datetime}}': now.toLocaleString(),
      '{{iso}}': now.toISOString().slice(0, 10),
      '{{url}}': location.href,
      '{{domain}}': location.hostname,
      '{{title}}': document.title,
      '{{uuid}}': (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()))
    };
    for (const [k, v] of Object.entries(map)) {
      if (out.includes(k)) out = out.split(k).join(v);
    }

    // {{cursor}} is handled by the inserter, not here.
    const i = out.indexOf('{{cursor}}');
    if (i === -1) return { text: out, back: 0 };
    return { text: out.replace('{{cursor}}', ''), back: out.length - i - '{{cursor}}'.length };
  }

  /* ============================================================
     5. INSERTION
     execCommand('insertText') is deprecated but it is still the
     only reliable way to type into React / ProseMirror inputs:
     it produces the same events a real keystroke would, so the
     framework's state updates and undo (Ctrl+Z) still works.
     Manual .value assignment is the fallback.
     ============================================================ */

  function setNativeValue(el, value) {
    const proto = el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    setter ? setter.call(el, value) : (el.value = value);
  }

  function insertIntoValue(el, start, end, text, back) {
    el.focus();
    el.setSelectionRange(start, end);
    let ok = false;
    try { ok = document.execCommand('insertText', false, text); } catch { ok = false; }
    if (!ok || el.value.slice(start, start + text.length) !== text) {
      setNativeValue(el, el.value.slice(0, start) + text + el.value.slice(end));
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const caret = start + text.length - back;
    el.setSelectionRange(caret, caret);
  }

  function insertIntoCE(text, back) {
    const sel = window.getSelection();
    const node = sel.anchorNode;
    const off = sel.anchorOffset;
    if (!node || node.nodeType !== Node.TEXT_NODE || off - triggerLen < 0) return false;

    const range = document.createRange();
    range.setStart(node, off - triggerLen);
    range.setEnd(node, off);
    sel.removeAllRanges();
    sel.addRange(range);

    let ok = false;
    try { ok = document.execCommand('insertText', false, text); } catch { ok = false; }
    if (!ok) return false;

    // walk the caret back over the {{cursor}} tail
    if (back > 0 && sel.modify) {
      for (let i = 0; i < Math.min(back, 5000); i++) sel.modify('move', 'backward', 'character');
    }
    return true;
  }

  async function expand(snippet) {
    const t = target;
    if (!t) return;
    close();

    const { text, back } = await resolve(snippet.body || '');

    if (t.kind === 'value') {
      const caret = t.el.selectionStart;
      insertIntoValue(t.el, caret - triggerLen, caret, text, back);
    } else {
      if (!insertIntoCE(text, back)) return;
    }

    bumpUsage(snippet.id);
    if (settings.showToast) toast(snippet.shortcut, snippet.color);
  }

  function bumpUsage(id) {
    const i = snippets.findIndex((s) => s.id === id);
    if (i === -1) return;
    snippets[i].uses = (snippets[i].uses || 0) + 1;
    chrome.storage.local.set({ snippets });
  }

  /* ============================================================
     6. CARET COORDINATES
     For contenteditable the Range gives us a rect directly.
     For <input>/<textarea> there is no such API, so we render an
     invisible clone with identical styling, put a marker span at
     the caret offset, and read the marker's position. Standard
     "mirror div" technique.
     ============================================================ */

  const MIRROR_PROPS = [
    'boxSizing', 'width', 'borderLeftWidth', 'borderRightWidth', 'borderTopWidth',
    'borderBottomWidth', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
    'fontStyle', 'fontVariant', 'fontWeight', 'fontStretch', 'fontSize', 'fontFamily',
    'lineHeight', 'letterSpacing', 'wordSpacing', 'textTransform', 'textIndent'
  ];

  function caretRect(t) {
    if (t.kind === 'ce') {
      const sel = window.getSelection();
      if (sel && sel.rangeCount) {
        const r = sel.getRangeAt(0).getClientRects()[0];
        if (r && (r.width || r.height)) return { left: r.left, top: r.top, height: r.height };
      }
      const b = t.el.getBoundingClientRect();
      return { left: b.left, top: b.top, height: b.height };
    }

    const el = t.el;
    const cs = getComputedStyle(el);
    const mirror = document.createElement('div');
    MIRROR_PROPS.forEach((p) => { mirror.style[p] = cs[p]; });
    Object.assign(mirror.style, {
      position: 'absolute',
      top: '0px',
      left: '-99999px',
      visibility: 'hidden',
      whiteSpace: el.tagName === 'INPUT' ? 'pre' : 'pre-wrap',
      overflowWrap: 'break-word'
    });
    mirror.textContent = el.value.slice(0, el.selectionStart);
    const mark = document.createElement('span');
    mark.textContent = '​';
    mirror.appendChild(mark);
    document.body.appendChild(mirror);

    const box = el.getBoundingClientRect();
    const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.2 || 16;
    const pos = {
      left: box.left + mark.offsetLeft - el.scrollLeft,
      top: box.top + mark.offsetTop - el.scrollTop,
      height: lh
    };
    mirror.remove();

    // if the caret scrolled out of the box, pin to the box
    if (pos.top < box.top - 4 || pos.top > box.bottom) pos.top = box.bottom - lh;
    return pos;
  }

  /* ============================================================
     7. THE PICKER UI
     Rendered inside a shadow root so no page CSS can touch it.
     ============================================================ */

  const CSS = `
    :host { all: initial; }
    .wrap {
      position: fixed; z-index: 2147483647;
      font: 13px/1.4 ui-sans-serif, -apple-system, "Segoe UI", Roboto, sans-serif;
      color: #12100E;
      background: #FFFDF7;
      border: 3px solid #12100E;
      border-radius: 10px;
      box-shadow: 5px 5px 0 #12100E;
      min-width: 260px; max-width: 380px;
      overflow: hidden;
      animation: pop .12s cubic-bezier(.2,.9,.3,1.3);
    }
    @keyframes pop {
      from { transform: translateY(-4px) scale(.96); opacity: 0 }
      to   { transform: none; opacity: 1 }
    }
    .hdr {
      display:flex; align-items:center; gap:6px;
      padding: 5px 10px; border-bottom: 3px solid #12100E;
      background: #FFD400; font-weight: 800; font-size: 11px;
      letter-spacing: .08em; text-transform: uppercase;
    }
    .hdr svg { width: 11px; height: 11px; fill: #12100E; flex: none; }
    .hdr .q { font-family: ui-monospace, Menlo, Consolas, monospace; text-transform:none; letter-spacing:0; opacity:.75 }
    ul { list-style:none; margin:0; padding:4px; max-height: 268px; overflow-y:auto; }
    li {
      display:flex; align-items:center; gap:8px;
      padding:6px 8px; border-radius:6px; cursor:pointer;
      border:2px solid transparent;
    }
    li[data-on="1"] { border-color:#12100E; background: var(--c, #FFD400); }
    .dot { width:10px; height:10px; border-radius:50%; border:2px solid #12100E; flex:none; background:var(--c,#FFD400) }
    li[data-on="1"] .dot { background:#FFFDF7 }
    .sc {
      font-family: ui-monospace, Menlo, Consolas, monospace;
      font-weight:700; font-size:12px; flex:none;
      background:#12100E; color:#FFFDF7; padding:1px 6px; border-radius:4px;
    }
    li[data-on="1"] .sc { background:#12100E }
    .txt { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; opacity:.8 }
    .ftr {
      display:flex; gap:10px; padding:5px 10px; border-top:2px dashed #12100E;
      font-size:10px; font-weight:700; letter-spacing:.04em; opacity:.6;
    }
    kbd { font-family: inherit; border:1.5px solid #12100E; border-radius:3px; padding:0 3px; }
  `;

  function ensurePicker() {
    if (picker) return picker;
    const host = document.createElement('div');
    host.style.cssText = 'all:initial;position:absolute;top:0;left:0;width:0;height:0';
    const root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = CSS;
    const wrap = document.createElement('div');
    wrap.className = 'wrap';
    wrap.innerHTML = `
      <div class="hdr">
        <svg viewBox="0 0 100 100" aria-hidden="true"><path d="M60 6 L25 57 L45 57 L39 94 L76 43 L54 43 Z"/></svg>
        <span>Blip</span><span class="q"></span>
      </div>
      <ul></ul>
      <div class="ftr"><span><kbd>↑↓</kbd> pick</span><span><kbd>Tab</kbd> insert</span><span><kbd>Esc</kbd> close</span></div>`;
    root.append(style, wrap);
    (document.body || document.documentElement).appendChild(host);
    picker = { host, wrap, listEl: wrap.querySelector('ul'), qEl: wrap.querySelector('.q') };
    return picker;
  }

  function render(query) {
    const p = ensurePicker();
    p.qEl.textContent = (settings.prefix || ';;') + query;
    p.listEl.innerHTML = '';
    matches.forEach((s, i) => {
      const li = document.createElement('li');
      li.dataset.on = i === activeIdx ? '1' : '0';
      li.style.setProperty('--c', COLORS[s.color] || COLORS.yellow);
      const preview = (s.label || s.body || '').replace(/\s+/g, ' ').trim().slice(0, 60);
      li.innerHTML = `<span class="dot"></span><span class="sc"></span><span class="txt"></span>`;
      li.querySelector('.sc').textContent = s.shortcut;
      li.querySelector('.txt').textContent = preview;
      li.addEventListener('mousedown', (e) => { e.preventDefault(); expand(s); });
      li.addEventListener('mouseenter', () => { activeIdx = i; paint(); });
      p.listEl.appendChild(li);
    });
  }

  function paint() {
    if (!picker) return;
    [...picker.listEl.children].forEach((li, i) => { li.dataset.on = i === activeIdx ? '1' : '0'; });
  }

  function place() {
    if (!picker || !target) return;
    const r = caretRect(target);
    const wrap = picker.wrap;
    wrap.style.visibility = 'hidden';
    wrap.style.left = '0px';
    wrap.style.top = '0px';
    const w = wrap.offsetWidth, h = wrap.offsetHeight;
    let left = Math.min(r.left, window.innerWidth - w - 12);
    let top = r.top + r.height + 6;
    if (top + h > window.innerHeight - 8) top = r.top - h - 6;
    wrap.style.left = Math.max(8, left) + 'px';
    wrap.style.top = Math.max(8, top) + 'px';
    wrap.style.visibility = 'visible';
  }

  function open(query) {
    isOpen = true;
    render(query);
    place();
  }

  function close() {
    isOpen = false;
    matches = [];
    activeIdx = 0;
    if (picker) { picker.host.remove(); picker = null; }
  }

  /* ---------- little confirmation chip ---------- */
  let toastHost = null, toastTimer = null;
  function toast(shortcut, color) {
    if (!toastHost) {
      toastHost = document.createElement('div');
      toastHost.style.cssText = 'all:initial;position:absolute;top:0;left:0';
      const r = toastHost.attachShadow({ mode: 'closed' });
      r.innerHTML = `<style>
        .t{position:fixed;right:18px;bottom:18px;z-index:2147483647;
           display:flex;align-items:center;gap:6px;
           font:700 12px/1 ui-sans-serif,-apple-system,"Segoe UI",sans-serif;
           color:#12100E;background:#FFD400;border:3px solid #12100E;border-radius:8px;
           padding:8px 12px;box-shadow:4px 4px 0 #12100E;
           animation:in .18s cubic-bezier(.2,.9,.3,1.4)}
        .t svg{width:12px;height:12px;fill:#12100E;flex:none}
        .t.out{animation:out .16s ease-in forwards}
        @keyframes in{from{transform:translateY(10px) scale(.9);opacity:0}to{transform:none;opacity:1}}
        @keyframes out{to{transform:translateY(6px) scale(.95);opacity:0}}
      </style><div class="t"></div>`;
      toastHost.__el = r.querySelector('.t');
      (document.body || document.documentElement).appendChild(toastHost);
    }
    const el = toastHost.__el;
    el.style.background = COLORS[color] || COLORS.yellow;
    el.innerHTML = '<svg viewBox="0 0 100 100" aria-hidden="true">' +
      '<path d="M60 6 L25 57 L45 57 L39 94 L76 43 L54 43 Z"/></svg><span></span>';
    el.querySelector('span').textContent = shortcut;   // textContent, never innerHTML
    el.classList.remove('out');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => { toastHost?.remove(); toastHost = null; }, 180);
    }, 900);
  }

  /* ============================================================
     8. EVENT WIRING
     ============================================================ */

  function evaluate() {
    if (!settings.enabled || siteBlocked() || !snippets.length) return close();

    const t = activeEditable();
    if (!t) return close();
    target = t;
    lastEditable = t;

    const before = textBeforeCaret(t);
    if (before === null) return close();

    const m = before.match(triggerRegex());
    if (!m) return close();

    const query = m[1];
    triggerLen = (settings.prefix || ';;').length + query.length;
    matches = findMatches(query);
    if (!matches.length) return close();

    // Exact hit and nothing longer shares the prefix -> fire immediately.
    const exact = matches.find((s) => s.shortcut.toLowerCase() === query.toLowerCase());
    if (settings.autoExpand && exact && matches.length === 1) {
      expand(exact);
      return;
    }

    activeIdx = Math.min(activeIdx, matches.length - 1);
    open(query);
  }

  document.addEventListener('input', (e) => {
    if (e.isComposing) return;
    const t = editableOf(e.target);
    if (t) typedCount.set(t.el, (typedCount.get(t.el) || 0) + 1);
    evaluate();
  }, true);

  document.addEventListener('keydown', (e) => {
    if (!isOpen) return;
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault(); e.stopPropagation();
        activeIdx = (activeIdx + 1) % matches.length; paint(); break;
      case 'ArrowUp':
        e.preventDefault(); e.stopPropagation();
        activeIdx = (activeIdx - 1 + matches.length) % matches.length; paint(); break;
      case 'Tab':
      case 'Enter':
        e.preventDefault(); e.stopPropagation();
        expand(matches[activeIdx]); break;
      case 'Escape':
        e.preventDefault(); e.stopPropagation();
        close(); break;
    }
  }, true);

  document.addEventListener('keyup', (e) => {
    // caret moved by arrow keys / clicking away
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) close();
  }, true);

  document.addEventListener('mousedown', (e) => {
    if (isOpen && !e.composedPath().includes(picker?.host)) close();
  }, true);

  window.addEventListener('blur', close, true);
  window.addEventListener('scroll', () => { if (isOpen) place(); }, true);
  window.addEventListener('resize', () => { if (isOpen) place(); });

  /* ============================================================
     9. REPEAT DETECTOR
     Notices text you keep retyping and offers to make it a snippet.

     Privacy shape, deliberately:
       - What gets written to disk is a HASH and a COUNT. Never text.
       - On the third match the raw text is already in memory — we
         just watched you type it — so the suggestion can quote it
         without Blip ever having kept a copy beforehand.
       - Decline once and that hash is muted permanently.
       - Anything that smells like a credential is skipped outright
         and never even counted.
     ============================================================ */

  const D = {
    minLen: 25,      // shorter than this isn't worth a shortcut
    maxLen: 600,
    hits: 3,         // suggest on the third sighting
    ttlDays: 30,
    cap: 400,        // most-recent hashes kept
    quiet: 6e5,      // 10 min between suggestions — never nag
    minKeys: 8       // must be actually typed, not pasted
  };

  const today = () => Math.floor(Date.now() / 864e5);

  /** Two cheap non-cryptographic hashes + length. Collisions are
      harmless here — worst case is one odd suggestion. */
  function hash(s) {
    let a = 0x811c9dc5, b = 5381;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      a = Math.imul(a ^ c, 0x01000193) >>> 0;
      b = ((b << 5) + b + c) >>> 0;
    }
    return a.toString(36) + b.toString(36) + s.length.toString(36);
  }

  const RISKY_ATTR = /pass|pwd|otp|cvv|card|ssn|pin|token|secret|api|auth|account|iban|routing|security/i;
  const RISKY_TEXT = /\d[\d\s-]{7,}|[A-Za-z0-9_\-]{28,}|-----BEGIN|@\w+\.\w/;

  function risky(el, text) {
    if (el instanceof HTMLInputElement && !TEXTY.test(el.type)) return true;
    const attrs = [
      el.name, el.id,
      el.getAttribute?.('autocomplete'),
      el.getAttribute?.('aria-label'),
      el.getAttribute?.('placeholder')
    ].join(' ');
    if (RISKY_ATTR.test(attrs)) return true;
    return RISKY_TEXT.test(text);
  }

  let seenTimer = null;
  function persistSeen() {
    clearTimeout(seenTimer);
    seenTimer = setTimeout(() => {
      const cutoff = today() - D.ttlDays;
      let keys = Object.keys(seen).filter((k) => seen[k][1] >= cutoff);
      if (keys.length > D.cap) {
        keys.sort((x, y) => seen[y][1] - seen[x][1] || seen[y][0] - seen[x][0]);
        keys = keys.slice(0, D.cap);
      }
      const next = {};
      keys.forEach((k) => { next[k] = seen[k]; });
      seen = next;
      chrome.storage.local.set({ blipSeen: seen, blipMuted: muted });
    }, 500);
  }

  function alreadyASnippet(text) {
    const t = text.toLowerCase();
    return snippets.some((s) => (s.body || '').replace(/\s+/g, ' ').trim().toLowerCase() === t);
  }

  function capture(t) {
    if (!settings.suggest || !settings.enabled || siteBlocked()) return;
    if (window.top !== window) return;              // top frame owns the UI

    const el = t.el;
    if ((typedCount.get(el) || 0) < D.minKeys) return;
    typedCount.set(el, 0);

    const raw = t.kind === 'value' ? el.value : el.innerText;
    const text = (raw || '').replace(/\s+/g, ' ').trim();
    if (text.length < D.minLen || text.length > D.maxLen) return;
    if (risky(el, text)) return;
    if (alreadyASnippet(text)) return;

    const key = hash(text.toLowerCase());
    if (muted[key]) return;

    const rec = seen[key] || [0, 0];
    rec[0]++;
    rec[1] = today();
    seen[key] = rec;
    persistSeen();

    if (rec[0] >= D.hits && Date.now() - lastSuggest > D.quiet) {
      lastSuggest = Date.now();
      offer(text, key, rec[0]);
    }
  }

  /* ---------- the suggestion card ---------- */
  let offerHost = null;
  let offerTimer = null;

  function dropOffer() {
    clearTimeout(offerTimer);
    if (offerHost) { offerHost.remove(); offerHost = null; }
  }

  function offer(text, key, count) {
    dropOffer();
    offerHost = document.createElement('div');
    offerHost.style.cssText = 'all:initial;position:absolute;top:0;left:0';
    const r = offerHost.attachShadow({ mode: 'closed' });
    r.innerHTML = `
      <style>
        .c{position:fixed;right:18px;bottom:18px;z-index:2147483646;width:300px;
           font:13px/1.45 ui-sans-serif,-apple-system,"Segoe UI",Roboto,sans-serif;color:#12100E;
           background:#FFFDF7;border:3px solid #12100E;border-radius:12px;
           box-shadow:5px 5px 0 #12100E;overflow:hidden;
           animation:up .22s cubic-bezier(.2,.9,.3,1.3)}
        @keyframes up{from{transform:translateY(14px) scale(.96);opacity:0}to{transform:none;opacity:1}}
        .h{display:flex;align-items:center;gap:6px;padding:7px 10px;background:#00D19B;
           border-bottom:3px solid #12100E;font-weight:900;font-size:11px;
           letter-spacing:.07em;text-transform:uppercase}
        .h .x{margin-left:auto;cursor:pointer;font-size:15px;line-height:1;
              background:none;border:none;font-weight:900;padding:0 2px}
        .b{padding:11px 12px}
        .q{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:11.5px;
           background:#F3EFE4;border:2px solid #12100E;border-radius:7px;padding:7px 9px;
           max-height:60px;overflow:hidden;margin:0 0 10px;
           display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical}
        .r{display:flex;gap:7px}
        button.a{font:800 12px/1 inherit;padding:8px 11px;border:2.5px solid #12100E;
           border-radius:8px;background:#FFD400;cursor:pointer;box-shadow:3px 3px 0 #12100E;
           transition:transform 70ms cubic-bezier(.2,.9,.3,1),box-shadow 70ms}
        button.a:active{transform:translate(3px,3px);box-shadow:0 0 0 #12100E}
        button.n{background:#FFFDF7;box-shadow:none;border-style:dashed}
        button.n:active{transform:translate(2px,2px)}
        .f{font-size:10.5px;opacity:.55;margin:9px 0 0;line-height:1.5}
      </style>
      <div class="c">
        <div class="h"><span>Typed ${count}× — snippet?</span><button class="x" title="Dismiss">×</button></div>
        <div class="b">
          <p class="q"></p>
          <div class="r">
            <button class="a" data-go>+ Make a snippet</button>
            <button class="a n" data-never>Never this</button>
          </div>
          <p class="f">Blip stored a hash of this, not the text.</p>
        </div>
      </div>`;

    r.querySelector('.q').textContent = text;
    (document.body || document.documentElement).appendChild(offerHost);

    r.querySelector('[data-go]').addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'blip:new', body: text });
      delete seen[key];
      muted[key] = 1;               // it's a snippet now, stop counting it
      persistSeen();
      dropOffer();
    });

    r.querySelector('[data-never]').addEventListener('click', () => {
      muted[key] = 1;
      delete seen[key];
      persistSeen();
      dropOffer();
    });

    r.querySelector('.x').addEventListener('click', dropOffer);
    offerTimer = setTimeout(dropOffer, 15000);
  }

  /* ---------- when to look ---------- */
  document.addEventListener('blur', (e) => {
    const t = editableOf(e.target);
    if (t) capture(t);
  }, true);

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing || isOpen) return;
    const t = activeEditable();
    if (t) capture(t);          // synchronous: chat apps clear the box immediately
  }, true);

  /* ---------- insert from the toolbar popup ---------- */
  chrome.runtime.onMessage.addListener((msg, _s, send) => {
    if (msg?.type !== 'blip:insert') return;
    const t = activeEditable() || lastEditable;
    if (!t) { send({ ok: false }); return true; }
    target = t;
    triggerLen = 0;
    t.el.focus();
    resolve(msg.body || '').then(({ text, back }) => {
      if (t.kind === 'value') {
        const c = t.el.selectionStart ?? t.el.value.length;
        insertIntoValue(t.el, c, c, text, back);
      } else {
        insertIntoCE(text, back);
      }
      send({ ok: true });
    });
    return true;
  });
})();
