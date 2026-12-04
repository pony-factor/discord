(() => {
  const editorSelector = '[data-slate-editor="true"][contenteditable="true"][role="textbox"]';
  const composerSelector = '[class^="channelTextArea_"], [class*=" channelTextArea_"]';
  const toolbarSelector = '[class^="buttons_"], [class*=" buttons_"]';
  const mountSelector = `${editorSelector}, ${toolbarSelector}`;
  const protectedText = /```[^]*?```|`[^`\n]+`|\[[^\]\n]+\]\([^\s]+\)|https?:\/\/[^\s<>]+|<(?:[@#][!&]?\d+|a?:\w+:\d+|t:\d+(?::\w+)?)>|@(?:everyone|here)\b|DISCORDTOKEN\d+END/gu;
  const tokenPattern = /DISCORDTOKEN(\d+)END/g;
  let active;

  function readDraft(editor) {
    // Slate renders blank lines as zero-width spans with a browser-only break.
    return [...editor.children].map((line) => [...line.querySelectorAll('[data-slate-string]')]
      .map((leaf) => leaf.textContent).join('')).join('\n');
  }

  function stillCurrent(job) {
    return location.href === job.url && job.editor.isConnected && job.button.isConnected
      && !job.editor.querySelector('[data-slate-void], [contenteditable="false"]')
      && readDraft(job.editor) === job.original;
  }

  function show(button, message) {
    const status = button.nextElementSibling;
    clearTimeout(status.hideTimer);
    status.textContent = message;
    if (message) status.hideTimer = setTimeout(() => { status.textContent = ''; }, 6000);
  }

  function finish(job, message) {
    if (active !== job) return;
    active = null;
    clearTimeout(job.timeout);
    job.button.disabled = false;
    job.button.textContent = '✨';
    job.button.removeAttribute('aria-busy');
    show(job.button, message);
  }

  function closeHelper(job) {
    if (job.helperTabId != null) {
      void chrome.runtime.sendMessage({
        type: 'spellcheck:close', jobId: job.id, helperTabId: job.helperTabId,
      }).catch(() => {});
    }
  }

  async function applyCorrection(job, outcome) {
    if (!stillCurrent(job)) return 'Draft changed. Run spellcheck again.';
    if (typeof outcome?.body !== 'string') return outcome?.error || 'Spellcheck failed.';
    const markers = [...outcome.body.matchAll(tokenPattern)];
    if (markers.length !== job.parts.length || markers.some((marker, index) => marker[1] !== String(index))) {
      return 'Spellcheck changed a protected link or code span.';
    }
    const corrected = outcome.body.replace(tokenPattern, (_, index) => job.parts[index]);
    if (corrected === job.original) return 'No spelling changes needed.';
    if (!corrected.trim()) return 'Spellcheck returned an empty draft.';

    const { editor } = job;
    editor.focus({ preventScroll: true });
    const selection = window.getSelection();
    const leaves = editor.querySelectorAll('[data-slate-string], [data-slate-zero-width]');
    const first = leaves[0]?.firstChild;
    const last = leaves[leaves.length - 1]?.firstChild;
    if (!selection || first?.nodeType !== Node.TEXT_NODE || last?.nodeType !== Node.TEXT_NODE) {
      return 'Could not select the Discord draft.';
    }
    const start = leaves[0].hasAttribute('data-slate-zero-width') ? first.length : 0;
    const end = last.length;
    selection.setBaseAndExtent(first, start, last, end);

    // Give Slate's throttled selectionchange handler time to update its editor selection.
    await new Promise((resolve) => setTimeout(resolve, 120));
    if (active !== job) return '';
    if (!stillCurrent(job)) return 'Draft changed. Run spellcheck again.';
    if (document.activeElement !== editor || selection.anchorNode !== first || selection.anchorOffset !== start
      || selection.focusNode !== last || selection.focusOffset !== end) {
      return 'Could not select the Discord draft.';
    }

    // Let Slate handle its normal text paste, including history and line breaks.
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', corrected);
    editor.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
    return { corrected };
  }

  async function start(button, composer) {
    if (active) return show(button, 'Spellcheck is already running.');
    const editor = composer.querySelector(editorSelector);
    if (!editor) return;
    if (editor.querySelector('[data-slate-void], [contenteditable="false"]')) {
      return show(button, 'Spellcheck supports text drafts without inserted mentions or custom emoji.');
    }
    const original = readDraft(editor);
    if (!original.trim()) return show(button, 'Type a message to spellcheck.');
    const parts = [];
    const body = original.replace(protectedText, (part) => `DISCORDTOKEN${parts.push(part) - 1}END`);
    const job = { id: crypto.randomUUID(), url: location.href, original, editor, button, parts, body };
    active = job;
    button.disabled = true;
    button.textContent = '…';
    button.setAttribute('aria-busy', 'true');
    show(button, 'Checking with Spellcheck Only…');
    job.timeout = setTimeout(() => {
      finish(job, 'ChatGPT spellcheck timed out.');
      closeHelper(job);
    }, 180_000);
    try {
      const response = await chrome.runtime.sendMessage({ type: 'spellcheck:open', jobId: job.id });
      if (!response?.ok) throw new Error(response?.error || 'Could not open ChatGPT.');
      job.helperTabId = response.helperTabId;
      if (active !== job) closeHelper(job);
    } catch (error) {
      if (active === job) finish(job, error.message);
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    const job = active;
    if (!job || message?.jobId !== job.id) return;
    if (message.type === 'spellcheck:draft') reply(stillCurrent(job) ? job.body : null);
    if (message.type === 'spellcheck:result') {
      void applyCorrection(job, message.outcome).then((result) => {
        if (typeof result === 'string') finish(job, result);
        else requestAnimationFrame(() => finish(job, readDraft(job.editor) === result.corrected
          ? 'Draft spellchecked.' : 'Discord could not apply the full correction.'));
      }).catch((error) => finish(job, error.message));
      reply(true);
    }
  });

  function scan() {
    for (const editor of document.querySelectorAll(editorSelector)) {
      const composer = editor.closest(composerSelector);
      const toolbar = composer?.querySelector(toolbarSelector);
      if (!toolbar || toolbar.querySelector('.discord-spellcheck')) continue;
      const control = document.createElement('div');
      control.className = 'discord-spellcheck';
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = '✨';
      button.title = 'Spellcheck with ChatGPT';
      button.setAttribute('aria-label', button.title);
      button.addEventListener('click', () => void start(button, composer));
      const status = document.createElement('span');
      status.setAttribute('role', 'status');
      control.append(button, status);
      toolbar.prepend(control);
    }
  }

  let scanQueued = false;
  new MutationObserver((records) => {
    if (scanQueued || !records.some((record) => (record.type === 'attributes'
      && record.target.matches(editorSelector)) || [...record.addedNodes].some((node) =>
      node.nodeType === Node.ELEMENT_NODE && (node.matches(mountSelector)
        || node.querySelector(mountSelector))))) return;
    scanQueued = true;
    requestAnimationFrame(() => { scanQueued = false; scan(); });
  }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['contenteditable'] });
  scan();
})();
