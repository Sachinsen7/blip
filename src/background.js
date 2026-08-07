/* ============================================================
   Blip — service worker
   Seeds starter snippets, owns the right-click menu, and opens
   the manager. Service workers in MV3 sleep when idle, so all
   real state lives in chrome.storage, never in variables here.
   ============================================================ */

const STARTERS = [
  {
    shortcut: 'pr', color: 'sky', label: 'Pull request description',
    body: '## What\n{{cursor}}\n\n## Why\n\n## How to test\n1. \n\n## Screenshots\n'
  },
  {
    shortcut: 'fix', color: 'coral', label: 'Ask an LLM to fix code',
    body: 'Fix this and explain what was wrong in two lines. Keep my style, change nothing else.\n\n{{clipboard}}\n{{cursor}}'
  },
  {
    shortcut: 'rev', color: 'violet', label: 'Code review prompt',
    body: 'Review this for correctness, edge cases and readability. Point at real bugs only — no style nitpicks.\n\n{{clipboard}}'
  },
  {
    shortcut: 'why', color: 'mint', label: 'Explain this error',
    body: 'Explain this error in plain English, then give the smallest fix:\n\n{{clipboard}}'
  },
  {
    shortcut: 'ty', color: 'yellow', label: 'Thanks reply',
    body: 'Thanks a lot — really appreciate the quick turnaround.{{cursor}}'
  },
  {
    shortcut: 'today', color: 'mint', label: "Today's date",
    body: '{{date}}'
  }
];

chrome.runtime.onInstalled.addListener(async (details) => {
  const { snippets, settings } = await chrome.storage.local.get(['snippets', 'settings']);

  if (!snippets) {
    await chrome.storage.local.set({
      snippets: STARTERS.map((s, i) => ({
        id: crypto.randomUUID(),
        uses: 0,
        created: Date.now() + i,
        ...s
      }))
    });
  }

  if (!settings) {
    await chrome.storage.local.set({
      settings: { prefix: ';;', enabled: true, autoExpand: true, showToast: true, suggest: true, blocklist: [] }
    });
  }

  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'blip-save',
      title: 'Save selection as a Blip snippet',
      contexts: ['selection']
    });
  });

  if (details.reason === 'install') {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/options.html?welcome=1') });
  }
});

chrome.contextMenus.onClicked.addListener(async (info) => {
  if (info.menuItemId !== 'blip-save') return;
  await chrome.storage.local.set({ pendingBody: info.selectionText || '' });
  chrome.tabs.create({ url: chrome.runtime.getURL('src/options.html?new=1') });
});

/* A page's repeat-detector card asking to open the editor prefilled.
   Content scripts can't open tabs, so it comes through here. */
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type !== 'blip:new') return;
  chrome.storage.local.set({ pendingBody: msg.body || '' }, () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/options.html?new=1') });
  });
});

chrome.commands.onCommand.addListener((cmd) => {
  if (cmd === 'open-manager') {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/options.html') });
  }
});
