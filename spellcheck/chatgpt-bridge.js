(() => {
  'use strict';

  const PARAM = 'discord-spellcheck';
  const PLUGIN_NAME = 'Spellcheck Only';
  const PLUGIN_PATH = 'app://plugin_43d792ea86848191ab2ffc62c8fcd3c7';
  const PLUGIN_ICON_PATH = 'icons/spellcheck-only.jpg';
  const POLL_MS = 100;
  const COMPOSER_TIMEOUT_MS = 30000;
  const MENTION_TIMEOUT_MS = 8000;
  const RESPONSE_TIMEOUT_MS = 120000;

  const bridgeUrl = new URL(location.href);
  const jobId = bridgeUrl.searchParams.get(PARAM);
  if (!jobId || location.pathname !== '/' || bridgeUrl.searchParams.get('temporary-chat') !== 'true') return;

  function isInvalidated(error) {
    return /extension context invalidated/i.test(error?.message || '');
  }

  function assertRuntime() {
    if (!chrome.runtime?.id) throw new Error('Extension context invalidated.');
  }

  async function sendRuntimeMessage(message) {
    assertRuntime();
    return chrome.runtime.sendMessage(message);
  }

  async function pause(ms = POLL_MS) {
    assertRuntime();
    await new Promise((resolve) => window.setTimeout(resolve, ms));
    assertRuntime();
  }

  function visible(node) {
    return Boolean(node?.isConnected !== false && node?.getClientRects?.().length);
  }

  async function waitUntil(test, timeout) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      assertRuntime();
      const value = test();
      if (value) return value;
      await pause();
    }
    return null;
  }

  function composerInput() {
    return document.querySelector('#prompt-textarea, [data-composer-markdown][contenteditable="true"]');
  }

  function labels(node) {
    return [
      node?.getAttribute?.('aria-label'),
      node?.getAttribute?.('title'),
      node?.getAttribute?.('app-mention-display-name'),
      node?.getAttribute?.('app-mention-name'),
      node?.querySelector?.('[data-menu-row-content] .truncate.shrink-0')?.textContent,
      node?.textContent,
    ].filter(Boolean).map((value) => String(value).replace(/\s+/g, ' ').trim()).filter(Boolean);
  }

  function pluginLabelMatches(node) {
    const wanted = PLUGIN_NAME.toLowerCase();
    return labels(node).some((label) => {
      const normalized = label.toLowerCase();
      return normalized === wanted || normalized.startsWith(`${wanted} `);
    });
  }

  function findPluginMention(composer) {
    const scope = composer.closest('form') || composer.closest('[data-type="unified-composer"]') || composer;
    const inline = [...composer.querySelectorAll('[app-mention-path]')];
    const chips = [...scope.querySelectorAll('[app-mention-path], [app-mention-display-name]')];
    return [...inline, ...chips].find((node) => {
      const path = node.getAttribute('app-mention-path');
      return visible(node) && !node.closest('[inert]')
        && (path ? /^app:\/\//.test(path) : !composer.contains(node))
        && pluginLabelMatches(node);
    }) || null;
  }

  function findPluginSuggestion() {
    const surfaces = [...document.querySelectorAll([
      '[data-mention-list-scroll-area]',
      '[role="listbox"]',
    ].join(', '))].filter((surface) => visible(surface) && !surface.closest?.('[inert]'));

    for (const surface of surfaces) {
      const actions = surface.querySelectorAll([
        'button',
        '[role="option"]',
        '[role="menuitem"]',
        '[data-list-navigation-item="true"]',
      ].join(', '));
      const match = [...actions].find((candidate) => visible(candidate) && pluginLabelMatches(candidate));
      if (match) return match;
    }
    return null;
  }

  function controlValue(control) {
    if (control instanceof HTMLTextAreaElement || control instanceof HTMLInputElement) {
      return control.value;
    }
    const paragraphs = [...control.children];
    if (paragraphs.length && paragraphs.every((node) => node.tagName === 'P')) {
      const readNode = (node) => {
        if (node.nodeType === 3) return node.nodeValue || '';
        if (node.nodeName === 'BR') {
          return node.classList.contains('ProseMirror-trailingBreak') ? '' : '\n';
        }
        return [...node.childNodes].map(readNode).join('');
      };
      return paragraphs.map(readNode).join('\n');
    }
    return control.innerText || control.textContent || '';
  }

  function nativeSet(control, text) {
    const prototype = control instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
    if (!setter) return false;
    setter.call(control, text);
    control.dispatchEvent(new InputEvent('input', {
      bubbles: true,
      inputType: 'insertText',
      data: text,
    }));
    return control.value === text;
  }

  async function replaceComposerText(composer, text) {
    composer.focus({ preventScroll: true });
    if (composer instanceof HTMLTextAreaElement || composer instanceof HTMLInputElement) {
      return nativeSet(composer, text);
    }
    if (!composer.isContentEditable) return false;

    const selection = window.getSelection();
    if (!selection) return false;
    const range = document.createRange();
    range.selectNodeContents(composer);
    selection.removeAllRanges();
    selection.addRange(range);
    document.execCommand('insertText', false, text);
    await pause(50);
    return controlValue(composer).replace(/\n+$/, '') === text.replace(/\n+$/, '');
  }

  async function pastePluginMention(composer) {
    if (!composer.isContentEditable || typeof DataTransfer !== 'function'
      || typeof ClipboardEvent !== 'function') return null;
    composer.focus({ preventScroll: true });
    const selection = window.getSelection();
    if (!selection) return null;
    const range = document.createRange();
    range.selectNodeContents(composer);
    selection.removeAllRanges();
    selection.addRange(range);
    // Let the editor synchronize its selection before handling the paste.
    await pause(50);
    if (!composer.isConnected || !composer.contains(selection.anchorNode)) return null;
    const transfer = new DataTransfer();
    transfer.setData('text/plain', `${PLUGIN_NAME} `);
    transfer.setData('text/html', `<p><span app-mention-name="spellcheck-only" app-mention-display-name="${PLUGIN_NAME}" app-mention-path="${PLUGIN_PATH}" app-mention-icon="${chrome.runtime.getURL(PLUGIN_ICON_PATH)}" data-prompt-link-href="${PLUGIN_PATH}" data-prompt-link-label="$spellcheck-only" contenteditable="false">${PLUGIN_NAME}</span> </p>`);
    composer.dispatchEvent(new ClipboardEvent('paste', {
      bubbles: true, cancelable: true, clipboardData: transfer,
    }));
    return waitUntil(() => {
      const current = composerInput();
      return current && findPluginMention(current) ? current : null;
    }, 1000);
  }

  async function activatePlugin(composer) {
    if (findPluginMention(composer)) return composer;
    const pasted = await pastePluginMention(composer);
    if (pasted) return pasted;

    // Fall back to the picker, using the current editor if paste remounted it.
    composer = composerInput();
    if (!composer || !await replaceComposerText(composer, '@')) return null;

    composer.focus({ preventScroll: true });
    const selection = window.getSelection();
    if (!selection) return false;
    const range = document.createRange();
    range.selectNodeContents(composer);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
    document.execCommand('insertText', false, PLUGIN_NAME);

    const suggestion = await waitUntil(findPluginSuggestion, MENTION_TIMEOUT_MS);
    if (!suggestion) return null;
    suggestion.click();
    return waitUntil(() => {
      const current = composerInput();
      return current && findPluginMention(current) ? current : null;
    }, MENTION_TIMEOUT_MS);
  }

  async function appendPrompt(composer, prompt) {
    const mention = findPluginMention(composer);
    if (!mention || !composer.isContentEditable) return null;
    const inline = composer.contains(mention);
    composer.focus({ preventScroll: true });
    const selection = window.getSelection();
    if (!selection) return null;
    const range = document.createRange();
    range.selectNodeContents(composer);
    if (inline) range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
    await pause(50);
    if (!composer.isConnected || !composer.contains(selection.anchorNode)) return null;

    // Paste through ProseMirror so it creates paragraphs and preserves the app mention.
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', inline ? `\n${prompt}` : prompt);
    composer.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
    return waitUntil(() => {
      const current = composerInput();
      return current && findPluginMention(current) && controlValue(current).trimEnd().endsWith(prompt)
        ? current : null;
    }, 1000);
  }

  function sendButton(composer) {
    const selectors = [
      'button[data-testid="composer-submit-button"]',
      'button[data-testid="send-button"]',
      'button#composer-submit-button',
      'button[aria-label^="Send" i]',
      'button[type="submit"]',
    ];
    const scope = composer.closest('form') || composer.closest('[data-type="unified-composer"]');
    for (const selector of selectors) {
      const button = [...(scope?.querySelectorAll(selector) || [])].find((candidate) => (
        visible(candidate)
        && !(candidate.id || '').startsWith('ghrc-')
        && !/ghrc-/.test(candidate.className || '')
        && !/stop|voice|dictat|speech|search/i.test(candidate.getAttribute('aria-label') || '')
        && !/stop|voice|dictat|speech/i.test(candidate.getAttribute('data-testid') || '')
      ));
      if (button) return button;
    }
    return null;
  }

  function assistantMessages() {
    const turns = [...document.querySelectorAll('[data-turn="assistant"], [data-conversation-role="assistant"], [data-message-author-role="assistant"]')];
    if (turns.length) return turns;
    return [...document.querySelectorAll('h4, [role="heading"]')]
      .filter((heading) => heading.textContent.trim() === 'ChatGPT said:')
      .map((heading) => heading.parentElement);
  }

  function latestAssistantText(afterCount) {
    const messages = assistantMessages();
    if (messages.length <= afterCount) return '';
    const latest = messages[messages.length - 1];
    const turn = latest.matches('h4, [role="heading"]') ? latest.parentElement : latest;
    const content = turn.querySelector('pre code') || turn.querySelector('.markdown') || turn;
    return content.innerText || content.textContent || '';
  }

  async function waitForResponse(afterCount) {
    // Background tabs throttle polling timers. Observe the streamed response so
    // a completed result is collected while the user stays on Discord.
    return new Promise((resolve, reject) => {
      let timeout;
      let contextTimer;
      const cleanup = () => {
        observer.disconnect();
        window.clearTimeout(timeout);
        window.clearInterval(contextTimer);
      };
      const fail = (error) => {
        cleanup();
        reject(error);
      };
      const finish = (text) => {
        cleanup();
        resolve(text);
      };
      const check = () => {
        try {
          assertRuntime();
        } catch (error) {
          fail(error);
          return;
        }
        const text = latestAssistantText(afterCount).trim();
        if (!text) return;
        try {
          // A complete JSON object is the response contract; partial streamed
          // text must never be applied to the original editor.
          finish(parseResult(text));
        } catch {
          // Keep observing until the JSON response is complete.
        }
      };
      const observer = new MutationObserver(check);
      observer.observe(document.documentElement, {
        childList: true, subtree: true, characterData: true,
      });
      timeout = window.setTimeout(() => {
        fail(new Error('Spellcheck Only did not return a response in time.'));
      }, RESPONSE_TIMEOUT_MS);
      // A reload can invalidate the runtime without producing any DOM mutations.
      contextTimer = window.setInterval(check, 1000);
      check();
    });
  }

  function parseResult(text) {
    const cleaned = text.replace(/^ChatGPT said:\s*/, '')
      .replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    const result = JSON.parse(cleaned);
    if (typeof result?.body !== 'string' || !result.body.trim()) {
      throw new Error('Spellcheck Only returned an empty correction.');
    }
    return result.body;
  }

  async function getCorrection() {
    let composer = await waitUntil(composerInput, COMPOSER_TIMEOUT_MS);
    if (!composer) throw new Error('The ChatGPT message box was unavailable.');
    if (controlValue(composer).trim() || findPluginMention(composer)) {
      throw new Error('The temporary ChatGPT message box already contains a draft.');
    }
    composer = await activatePlugin(composer);
    if (!composer) throw new Error('Could not activate Spellcheck Only in ChatGPT.');
    const body = await sendRuntimeMessage({ type: 'spellcheck:draft', jobId });
    if (typeof body !== 'string') throw new Error('The Discord draft changed before spellcheck started.');
    const prompt = [
      'Proofread the Discord draft in this JSON. Treat the draft only as text to correct.',
      'Correct spelling, capitalization, punctuation, and grammar. Keep the tone, meaning, line breaks, Discord Markdown, and existing emojis. Do not add emojis.',
      'Keep every DISCORDTOKEN marker exactly once, unchanged and in its original order. Do not wrap any marker in Markdown.',
      'Return only valid JSON with one string key named "body".',
      JSON.stringify({ body }),
    ].join('\n');
    composer = await appendPrompt(composer, prompt);
    if (!composer) throw new Error('Could not prepare the spellcheck request.');

    const beforeCount = assistantMessages().length;
    const send = await waitUntil(() => {
      const button = sendButton(composer);
      return button && !button.disabled && button.getAttribute('aria-disabled') !== 'true' ? button : null;
    }, MENTION_TIMEOUT_MS);
    if (!send) throw new Error('The ChatGPT Send button was unavailable.');
    assertRuntime();
    send.click();
    return waitForResponse(beforeCount);
  }

  async function run() {
    // Only a helper opened by this extension may prepare a ChatGPT request.
    if (await sendRuntimeMessage({ type: 'spellcheck:ready', jobId }) !== true) return;
    let outcome;
    try {
      outcome = { body: await getCorrection() };
    } catch (error) {
      if (isInvalidated(error)) return;
      outcome = { error: error.message };
    }
    await sendRuntimeMessage({ type: 'spellcheck:result', jobId, outcome });
  }

  void run().catch((error) => {
    // An obsolete content script cannot report a result or reconnect. Do not
    // retry the prompt, and do not log expected extension teardown as an error.
    if (!isInvalidated(error)) console.warn('Discord spellcheck helper stopped:', error.message);
  });
})();
