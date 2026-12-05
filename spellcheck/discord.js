(() => {
  const editorSelector = '[data-slate-editor="true"][contenteditable="true"][role="textbox"]';
  const composerSelector = '[class^="channelTextArea_"], [class*=" channelTextArea_"]';
  const toolbarSelector = '[class^="buttons_"], [class*=" buttons_"]';
  const mountSelector = `${editorSelector}, ${toolbarSelector}`;
  const protectedText = /```[^]*?```|`[^`\n]+`|\[[^\]\n]+\]\([^\s]+\)|https?:\/\/[^\s<>]+|<(?:[@#][!&]?\d+|a?:\w+:\d+|t:\d+(?::\w+)?)>|@(?:everyone|here)\b|DISCORDTOKEN\d+END/gu;
  const tokenPattern = /DISCORDTOKEN(\d+)END/g;
  let active;
  let review;
  let wrapDiff = true;
  const reloadMessage = 'Extension reloaded. Refresh Discord and run spellcheck again.';

  function runtimeAvailable() {
    try {
      return Boolean(chrome.runtime?.id);
    } catch {
      return false;
    }
  }

  function isInvalidated(error) {
    return !runtimeAvailable() || /extension context invalidated/i.test(error?.message || '');
  }

  function readDraft(editor) {
    // Slate renders blank lines as zero-width spans with a browser-only break.
    return [...editor.children].map((line) => [...line.querySelectorAll('[data-slate-string]')]
      .map((leaf) => leaf.textContent).join('')).join('\n');
  }

  function sameComposer(job) {
    return location.href === job.url && job.editor.isConnected && job.button.isConnected;
  }

  function stillCurrent(job, expected = job.original) {
    return runtimeAvailable() && sameComposer(job)
      && !job.editor.querySelector('[data-slate-void], [contenteditable="false"]')
      && readDraft(job.editor) === expected;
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
    clearInterval(job.contextTimer);
    job.button.disabled = false;
    job.button.textContent = '✨';
    job.button.removeAttribute('aria-busy');
    show(job.button, message);
  }

  async function closeHelper(job) {
    if (job.helperTabId == null || !runtimeAvailable()) return;
    try {
      await chrome.runtime.sendMessage({
        type: 'spellcheck:close', jobId: job.id, helperTabId: job.helperTabId,
      });
    } catch {
      // Closing is best effort; an invalidated script cannot access tabs.
    }
  }

  async function applyCorrection(job, outcome) {
    if (!runtimeAvailable()) return reloadMessage;
    if (!stillCurrent(job)) return 'Draft changed. Run spellcheck again.';
    if (typeof outcome?.body !== 'string') return outcome?.error || 'Spellcheck failed.';
    const markers = [...outcome.body.matchAll(tokenPattern)];
    if (markers.length !== job.parts.length || markers.some((marker, index) => marker[1] !== String(index))) {
      return 'Spellcheck changed a protected link or code span.';
    }
    const corrected = outcome.body.replace(tokenPattern, (_, index) => job.parts[index]);
    if (corrected === job.original) return 'No spelling changes needed.';
    if (!corrected.trim()) return 'Spellcheck returned an empty draft.';

    const error = await replaceDraft(job.editor, () => active === job && stillCurrent(job), corrected);
    return error || { corrected };
  }

  function waitForDraft(editor, replacement) {
    return new Promise((resolve) => {
      const finish = (matched) => {
        observer.disconnect();
        clearTimeout(timeout);
        resolve(matched);
      };
      const check = () => {
        if (readDraft(editor) === replacement) finish(true);
      };
      const observer = new MutationObserver(check);
      observer.observe(editor, { childList: true, subtree: true, characterData: true });
      const timeout = setTimeout(() => finish(readDraft(editor) === replacement), 1000);
      check();
    });
  }

  async function replaceDraft(editor, isCurrent, replacement) {
    if (!isCurrent()) return 'The draft has changed.';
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
    if (!isCurrent()) return 'The draft has changed.';
    if (document.activeElement !== editor || selection.anchorNode !== first || selection.anchorOffset !== start
      || selection.focusNode !== last || selection.focusOffset !== end) {
      return 'Could not select the Discord draft.';
    }

    // Let Slate handle its normal text paste, including history and line breaks.
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', replacement);
    editor.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
    return await waitForDraft(editor, replacement) ? '' : 'Discord could not replace the draft text.';
  }

  function clearReview() {
    if (!review) return;
    const { panel, trigger } = review;
    review = null;
    panel.remove();
    trigger.popoverTargetElement = null;
    trigger.hidden = true;
  }

  function checkReviewContext() {
    if (review && (!sameComposer(review.job) || !readDraft(review.job.editor).trim())) clearReview();
  }

  function showReview(job, corrected) {
    clearReview();
    const trigger = job.button.parentElement.querySelector('.discord-spellcheck-diff-button');
    const panel = document.createElement('section');
    panel.className = 'discord-spellcheck-review';
    panel.setAttribute('popover', 'auto');
    panel.setAttribute('aria-label', 'Spellcheck changes');
    panel.innerHTML = `
      <div class="discord-spellcheck-review-header">
        <strong>Spellcheck changes</strong>
        <label><input type="checkbox"> Wrap lines</label>
        <button type="button" class="discord-spellcheck-close" aria-label="Close spellcheck changes">×</button>
      </div>
      <div class="discord-spellcheck-review-actions">
        <span role="status">Draft spellchecked.</span>
        <button type="button" title="Restore the draft as it was before spellcheck">Undo</button>
      </div>
      <div class="discord-spellcheck-diff" role="region" aria-label="Draft diff" tabindex="0"></div>`;
    const wrap = panel.querySelector('input');
    const status = panel.querySelector('[role="status"]');
    const undo = panel.querySelector('.discord-spellcheck-review-actions button');
    const currentReview = { job, panel, trigger };
    wrap.checked = wrapDiff;
    panel.classList.toggle('wrap-lines', wrapDiff);
    wrap.addEventListener('change', () => {
      wrapDiff = wrap.checked;
      panel.classList.toggle('wrap-lines', wrapDiff);
    });
    panel.querySelector('.discord-spellcheck-close').addEventListener('click', () => {
      panel.hidePopover();
      trigger.focus();
    });
    undo.addEventListener('click', async () => {
      const isCurrent = () => review === currentReview && !active && stillCurrent(job, corrected);
      if (active) {
        status.textContent = 'Wait for spellcheck to finish before undoing.';
        return;
      }
      if (!isCurrent()) {
        status.textContent = 'The draft has changed since spellcheck.';
        return;
      }
      undo.disabled = true;
      try {
        const error = await replaceDraft(job.editor, isCurrent, job.original);
        if (error) status.textContent = error;
        else if (review === currentReview) {
          clearReview();
          show(job.button, 'Original draft restored.');
        }
      } catch (error) {
        status.textContent = error.message;
      } finally {
        undo.disabled = false;
      }
    });
    globalThis.renderDiscordSpellcheckDiff(panel.querySelector('.discord-spellcheck-diff'), job.original, corrected);
    document.body.append(panel);
    review = currentReview;
    trigger.hidden = false;
    trigger.popoverTargetElement = panel;
    panel.showPopover();
  }

  async function start(button, composer) {
    if (!runtimeAvailable()) return show(button, reloadMessage);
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
    job.contextTimer = setInterval(() => {
      if (!runtimeAvailable()) finish(job, reloadMessage);
    }, 1000);
    job.timeout = setTimeout(() => {
      finish(job, 'ChatGPT spellcheck timed out.');
      void closeHelper(job);
    }, 180_000);
    try {
      const response = await chrome.runtime.sendMessage({ type: 'spellcheck:open', jobId: job.id });
      if (!response?.ok) throw new Error(response?.error || 'Could not open ChatGPT.');
      job.helperTabId = response.helperTabId;
      if (active !== job) void closeHelper(job);
    } catch (error) {
      if (active === job) finish(job, isInvalidated(error) ? reloadMessage : error.message);
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    const job = active;
    if (!job || message?.jobId !== job.id) return;
    if (!runtimeAvailable()) {
      finish(job, reloadMessage);
      return;
    }
    if (message.type === 'spellcheck:draft') reply(stillCurrent(job) ? job.body : null);
    if (message.type === 'spellcheck:result') {
      void applyCorrection(job, message.outcome).then((result) => {
        if (typeof result === 'string') return finish(job, result);
        if (active !== job) return;
        if (stillCurrent(job, result.corrected)) showReview(job, result.corrected);
        finish(job, '');
      }).catch((error) => finish(job, error.message));
      reply(true);
    }
  });

  function scan() {
    checkReviewContext();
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
      const diffButton = document.createElement('button');
      diffButton.className = 'discord-spellcheck-diff-button';
      diffButton.type = 'button';
      diffButton.hidden = true;
      diffButton.title = 'View spellcheck changes';
      diffButton.setAttribute('aria-label', diffButton.title);
      diffButton.addEventListener('click', checkReviewContext);
      diffButton.innerHTML = `<svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
        <path d="M5 2.75h6l4 4v9.5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V3.75a1 1 0 0 1 1-1Z"/>
        <path d="M11 2.75v4h4M7 9.5h4M9 7.5v4M7 14h4"/>
      </svg>`;
      control.append(button, status, diffButton);
      toolbar.prepend(control);
    }
  }

  let scanQueued = false;
  new MutationObserver((records) => {
    if (review && !sameComposer(review.job)) clearReview();
    if (scanQueued || !records.some((record) => (record.type === 'attributes'
      && record.target.matches(editorSelector)) || [...record.addedNodes].some((node) =>
      node.nodeType === Node.ELEMENT_NODE && (node.matches(mountSelector)
        || node.querySelector(mountSelector))))) return;
    scanQueued = true;
    requestAnimationFrame(() => { scanQueued = false; scan(); });
  }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['contenteditable'] });
  document.addEventListener('input', (event) => {
    if (event.target === review?.job.editor) checkReviewContext();
  });
  window.navigation?.addEventListener('currententrychange', checkReviewContext);
  scan();
})();
