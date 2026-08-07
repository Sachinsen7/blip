/* ============================================================
   Blip — toolbar popup
   Clicking a row asks the content script to type the snippet
   into whatever text box the page had focused. If the page
   won't take it (chrome:// pages, PDFs), we copy instead so
   the click is never a dead end.
   ============================================================ */

const HEX = { yellow: '#FFD400', coral: '#FF5D3B', mint: '#00D19B', sky: '#4D7CFE', violet: '#B15BFF' };
const $ = (id) => document.getElementById(id);

let snippets = [];
let settings = { prefix: ';;', enabled: true };

function flash(text) {
  const old = document.querySelector('.p-flash');
  if (old) old.remove();
  const el = document.createElement('div');
  el.className = 'p-flash';
  el.textContent = text;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 1100);
}

async function insert(s) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  try {
    const res = await chrome.tabs.sendMessage(tab.id, { type: 'blip:insert', body: s.body });
    if (res?.ok) { window.close(); return; }
  } catch { /* no content script on this page */ }
  await navigator.clipboard.writeText(s.body);
  flash('copied to clipboard');
}

function render() {
  const q = $('search').value.trim().toLowerCase();
  const rows = snippets
    .filter((s) => !q || s.shortcut.toLowerCase().includes(q) ||
      (s.label || '').toLowerCase().includes(q) || (s.body || '').toLowerCase().includes(q))
    .sort((a, b) => (b.uses || 0) - (a.uses || 0) || a.shortcut.localeCompare(b.shortcut));

  const list = $('list');
  list.innerHTML = '';
  $('empty').hidden = rows.length > 0;

  rows.forEach((s, i) => {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'p-row';
    row.style.setProperty('--c', HEX[s.color] || HEX.yellow);
    row.style.animationDelay = Math.min(i * 18, 200) + 'ms';
    row.innerHTML = '<span class="dot"></span><span class="sc"></span><span class="sub"></span>';
    row.querySelector('.sc').textContent = (settings.prefix || ';;') + s.shortcut;
    row.querySelector('.sub').textContent =
      (s.label || s.body || '').replace(/\s+/g, ' ').trim();
    row.addEventListener('click', () => insert(s));
    list.appendChild(row);
  });
}

(async function init() {
  const r = await chrome.storage.local.get(['snippets', 'settings']);
  snippets = r.snippets || [];
  settings = { prefix: ';;', enabled: true, ...(r.settings || {}) };

  $('enabled').checked = settings.enabled !== false;
  render();

  $('search').addEventListener('input', render);
  $('enabled').addEventListener('change', async (e) => {
    settings.enabled = e.target.checked;
    await chrome.storage.local.set({ settings });
    flash(e.target.checked ? 'Blip is on' : 'Blip is off');
  });
  $('newBtn').addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/options.html?new=1') });
    window.close();
  });
  $('manageBtn').addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/options.html') });
    window.close();
  });

  // Enter fires the first result
  $('search').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const first = document.querySelector('.p-row');
    if (first) first.click();
  });
})();
