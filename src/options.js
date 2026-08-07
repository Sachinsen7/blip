/* ============================================================
   Blip — manager
   Plain DOM, no framework. The whole app is two lists of state
   (snippets, settings) rendered into two panels.
   ============================================================ */

const COLORS = ['yellow', 'coral', 'mint', 'sky', 'violet'];
const HEX = { yellow: '#FFD400', coral: '#FF5D3B', mint: '#00D19B', sky: '#4D7CFE', violet: '#B15BFF' };

const TOKENS = [
  ['{{cursor}}', 'where the caret lands'],
  ['{{clipboard}}', 'whatever you last copied'],
  ['{{date}}', "today's date"],
  ['{{time}}', 'current time'],
  ['{{url}}', 'current page URL'],
  ['{{title}}', 'current page title'],
  ['{{uuid}}', 'a random id']
];

const DEFAULT_SETTINGS = { prefix: ';;', enabled: true, autoExpand: true, showToast: true, suggest: true, blocklist: [] };

/* ------------------------------------------------------------
   storage — falls back to localStorage when the page is opened
   outside the extension (handy for previewing the design)
   ------------------------------------------------------------ */
const hasChrome = typeof chrome !== 'undefined' && chrome.storage?.local;

const store = {
  async get() {
    if (hasChrome) {
      return chrome.storage.local.get(['snippets', 'settings', 'pendingBody', 'blipSeen']);
    }
    return JSON.parse(localStorage.getItem('blip') || '{}');
  },
  async set(patch) {
    if (hasChrome) return chrome.storage.local.set(patch);
    const cur = JSON.parse(localStorage.getItem('blip') || '{}');
    localStorage.setItem('blip', JSON.stringify({ ...cur, ...patch }));
  }
};

const $ = (id) => document.getElementById(id);
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 'id' + Date.now() + Math.random());

let snippets = [];
let settings = { ...DEFAULT_SETTINGS };
let selectedId = null;
let draftColor = 'yellow';

/* ============================================================
   render
   ============================================================ */

function renderList() {
  const q = $('search').value.trim().toLowerCase();
  const rows = snippets
    .filter((s) => !q || s.shortcut.toLowerCase().includes(q) ||
      (s.label || '').toLowerCase().includes(q) || (s.body || '').toLowerCase().includes(q))
    .sort((a, b) => (b.uses || 0) - (a.uses || 0) || a.shortcut.localeCompare(b.shortcut));

  const list = $('list');
  list.innerHTML = '';
  $('empty').hidden = rows.length > 0;

  rows.forEach((s, i) => {
    const card = document.createElement('button');
    card.className = 'card';
    card.type = 'button';
    card.style.setProperty('--c', HEX[s.color] || HEX.yellow);
    card.style.animationDelay = Math.min(i * 22, 260) + 'ms';
    if (s.id === selectedId) card.setAttribute('aria-current', 'true');

    const sub = (s.label || s.body || '').replace(/\s+/g, ' ').trim();
    card.innerHTML = '<span class="bar"></span><span class="meta">' +
      '<span class="sc"></span><span class="sub"></span></span>' +
      (s.uses ? '<span class="uses"></span>' : '');
    card.querySelector('.sc').textContent = (settings.prefix || ';;') + s.shortcut;
    card.querySelector('.sub').textContent = sub || '—';
    if (s.uses) card.querySelector('.uses').textContent = '×' + s.uses;

    card.addEventListener('click', () => edit(s.id));
    list.appendChild(card);
  });
}

function renderSwatches() {
  const wrap = $('swatches');
  wrap.innerHTML = '';
  COLORS.forEach((c) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sw';
    b.style.background = HEX[c];
    b.title = c;
    b.setAttribute('aria-pressed', String(c === draftColor));
    b.addEventListener('click', () => { draftColor = c; renderSwatches(); });
    wrap.appendChild(b);
  });
}

function renderTokens() {
  const row = $('tokenRow');
  row.innerHTML = '';
  TOKENS.forEach(([tok, why]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'token';
    b.textContent = tok;
    b.title = why;
    b.addEventListener('click', () => {
      const ta = $('body');
      const s = ta.selectionStart, e = ta.selectionEnd;
      ta.value = ta.value.slice(0, s) + tok + ta.value.slice(e);
      ta.focus();
      ta.setSelectionRange(s + tok.length, s + tok.length);
    });
    row.appendChild(b);
  });
}

/* ============================================================
   panels
   ============================================================ */

function show(which) {
  $('editor').hidden = which !== 'editor';
  $('settings').hidden = which !== 'settings';
  $('zen').hidden = which !== 'zen';
}

function edit(id) {
  const s = snippets.find((x) => x.id === id);
  if (!s) return;
  selectedId = id;
  draftColor = s.color || 'yellow';
  $('editorTitle').textContent = 'Edit snippet';
  $('shortcut').value = s.shortcut;
  $('label').value = s.label || '';
  $('body').value = s.body || '';
  $('deleteBtn').hidden = false;
  renderSwatches();
  show('editor');
  renderList();
}

function blank(prefillBody = '') {
  selectedId = null;
  draftColor = COLORS[Math.floor(Math.random() * COLORS.length)];
  $('editorTitle').textContent = 'New snippet';
  $('shortcut').value = '';
  $('label').value = '';
  $('body').value = prefillBody;
  $('deleteBtn').hidden = true;
  renderSwatches();
  show('editor');
  renderList();
  $('shortcut').focus();
}

function flash(el) {
  el.hidden = false;
  el.classList.remove('pop');
  void el.offsetWidth;
  el.classList.add('pop');
  clearTimeout(el.__t);
  el.__t = setTimeout(() => { el.hidden = true; }, 1600);
}

/* ============================================================
   actions
   ============================================================ */

async function save() {
  const shortcut = $('shortcut').value.trim().replace(/\s+/g, '');
  if (!shortcut) { $('shortcut').focus(); return shake($('shortcut')); }
  if (!$('body').value.trim()) { $('body').focus(); return shake($('body')); }

  const clash = snippets.find(
    (s) => s.id !== selectedId && s.shortcut.toLowerCase() === shortcut.toLowerCase()
  );
  if (clash) { $('shortcut').focus(); return shake($('shortcut')); }

  const payload = {
    shortcut,
    label: $('label').value.trim(),
    body: $('body').value,
    color: draftColor
  };

  if (selectedId) {
    const i = snippets.findIndex((s) => s.id === selectedId);
    snippets[i] = { ...snippets[i], ...payload };
  } else {
    const s = { id: uid(), uses: 0, created: Date.now(), ...payload };
    snippets.push(s);
    selectedId = s.id;
    $('editorTitle').textContent = 'Edit snippet';
    $('deleteBtn').hidden = false;
  }

  await store.set({ snippets });
  renderList();
  flash($('savedFlag'));
}

function shake(el) {
  el.animate(
    [{ transform: 'translateX(0)' }, { transform: 'translateX(-6px)' },
     { transform: 'translateX(6px)' }, { transform: 'translateX(0)' }],
    { duration: 200, easing: 'ease-in-out' }
  );
  el.style.boxShadow = '4px 4px 0 var(--coral)';
  setTimeout(() => { el.style.boxShadow = ''; }, 700);
}

async function remove() {
  if (!selectedId) return;
  snippets = snippets.filter((s) => s.id !== selectedId);
  selectedId = null;
  await store.set({ snippets });
  renderList();
  show('zen');
}

async function saveSettings() {
  settings = {
    ...settings,
    prefix: $('prefix').value.trim() || ';;',
    autoExpand: $('autoExpand').checked,
    showToast: $('showToast').checked,
    suggest: $('suggest').checked,
    blocklist: $('blocklist').value.split('\n').map((s) => s.trim().replace(/^https?:\/\//, '')).filter(Boolean)
  };
  await store.set({ settings });
  paintPrefix();
  renderList();
  flash($('savedSettings'));
}

/* Every one of these is optional — the header and welcome panel are
   meant to be edited freely, so a missing element must never throw. */
function paintPrefix() {
  const p = settings.prefix || ';;';
  ['brandPrefix', 'scPrefix', 'zenPrefix'].forEach((id) => {
    const el = $(id);
    if (el) el.textContent = p;
  });
  if ($('prefix')) $('prefix').value = p;
}

/* ---------- import / export ---------- */
function exportAll() {
  const blob = new Blob([JSON.stringify({ snippets, settings }, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'blip-snippets.json';
  a.click();
  URL.revokeObjectURL(a.href);
}

async function importFile(file) {
  try {
    const data = JSON.parse(await file.text());
    if (!Array.isArray(data.snippets)) throw new Error('bad file');
    const existing = new Set(snippets.map((s) => s.shortcut.toLowerCase()));
    data.snippets.forEach((s) => {
      if (!s.shortcut || existing.has(s.shortcut.toLowerCase())) return;
      snippets.push({
        id: uid(), uses: 0, created: Date.now(),
        shortcut: s.shortcut, label: s.label || '', body: s.body || '',
        color: COLORS.includes(s.color) ? s.color : 'yellow'
      });
      existing.add(s.shortcut.toLowerCase());
    });
    await store.set({ snippets });
    renderList();
    flash($('savedSettings'));
  } catch {
    shake($('blocklist'));
  }
}

/* ============================================================
   the little demo animation on the welcome panel
   ============================================================ */
/* Types the trigger, holds a beat, then snaps to the expanded text —
   the pause before the swap is what makes it read as cause and effect. */
let demoTimer = null;
function playDemo() {
  const field = $('zenInput'), text = $('zenText'), chip = $('zenChip');
  if (!field) return;

  const typed = (settings.prefix || ';;') + 'pr';
  const wait = (ms) => new Promise((r) => { demoTimer = setTimeout(r, ms); });

  (async function loop() {
    while (true) {
      text.textContent = '';
      chip.hidden = true;
      field.classList.remove('flash');
      await wait(600);

      for (let i = 1; i <= typed.length; i++) {
        text.textContent = typed.slice(0, i);
        await wait(i === typed.length ? 0 : 115);
      }

      await wait(380);                    // the beat before it fires
      text.textContent = '## What';
      field.classList.add('flash');
      chip.hidden = false;

      await wait(1600);
      chip.hidden = true;
      await wait(500);
    }
  })();
}

/* ============================================================
   boot
   ============================================================ */

(async function init() {
  const r = await store.get();
  snippets = r.snippets || [];
  settings = { ...DEFAULT_SETTINGS, ...(r.settings || {}) };

  paintPrefix();
  $('enabled').checked = settings.enabled !== false;
  $('autoExpand').checked = settings.autoExpand !== false;
  $('showToast').checked = settings.showToast !== false;
  $('suggest').checked = settings.suggest !== false;
  $('blocklist').value = (settings.blocklist || []).join('\n');
  $('seenCount').textContent = Object.keys(r.blipSeen || {}).length;

  renderTokens();
  renderSwatches();
  renderList();

  const params = new URLSearchParams(location.search);
  if (params.has('new')) {
    blank(r.pendingBody || '');
    if (hasChrome) chrome.storage.local.remove('pendingBody');
  } else {
    show('zen');
    playDemo();
  }

  /* wiring */
  $('newBtn').addEventListener('click', () => blank());
  $('saveBtn').addEventListener('click', save);
  $('cancelBtn').addEventListener('click', () => { selectedId = null; renderList(); show('zen'); });
  $('deleteBtn').addEventListener('click', remove);
  $('settingsBtn').addEventListener('click', () => show($('settings').hidden ? 'settings' : 'zen'));
  $('saveSettings').addEventListener('click', saveSettings);
  $('search').addEventListener('input', renderList);
  $('exportBtn').addEventListener('click', exportAll);
  $('forgetBtn').addEventListener('click', async () => {
    if (hasChrome) await chrome.storage.local.set({ blipSeen: {}, blipMuted: {} });
    $('seenCount').textContent = '0';
    $('seenCount').classList.remove('pop');
    void $('seenCount').offsetWidth;
    $('seenCount').classList.add('pop');
  });
  $('importBtn').addEventListener('click', () => $('importFile').click());
  $('importFile').addEventListener('change', (e) => e.target.files[0] && importFile(e.target.files[0]));

  $('enabled').addEventListener('change', async (e) => {
    settings.enabled = e.target.checked;
    await store.set({ settings });
    document.querySelector('.tgl-label').textContent = e.target.checked ? 'ON' : 'OFF';
  });
  document.querySelector('.tgl-label').textContent = settings.enabled !== false ? 'ON' : 'OFF';

  // Ctrl/Cmd+S saves whichever panel is open
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 's') {
      e.preventDefault();
      if (!$('editor').hidden) save();
      else if (!$('settings').hidden) saveSettings();
    }
  });
})();
