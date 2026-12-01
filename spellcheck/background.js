const discordOrigins = new Set([
  'https://discord.com', 'https://ptb.discord.com', 'https://canary.discord.com',
]);
const keyFor = (tabId) => `spellcheck:${tabId}`;

async function openHelper(sender, jobId) {
  const tab = await chrome.tabs.create({ active: false, url: 'about:blank', windowId: sender.tab.windowId });
  const key = keyFor(tab.id);
  const target = new URL('https://chatgpt.com/');
  target.searchParams.set('temporary-chat', 'true');
  target.searchParams.set('discord-spellcheck', jobId);
  try {
    await chrome.storage.session.set({
      [key]: { jobId, tabId: sender.tab.id, documentId: sender.documentId },
    });
    await chrome.tabs.update(tab.id, { url: target.href });
  } catch (error) {
    await chrome.tabs.remove(tab.id).catch(() => {});
    throw error;
  }
  return { ok: true, helperTabId: tab.id };
}

async function route(message, sender) {
  if (typeof message?.jobId !== 'string' || sender.tab?.id == null || sender.frameId !== 0) return null;
  if (message.type === 'spellcheck:open' && discordOrigins.has(sender.origin)) {
    return openHelper(sender, message.jobId);
  }
  if (message.type === 'spellcheck:close' && discordOrigins.has(sender.origin)
    && Number.isInteger(message.helperTabId)) {
    const key = keyFor(message.helperTabId);
    const { [key]: job } = await chrome.storage.session.get(key);
    if (job?.jobId === message.jobId && job.documentId === sender.documentId) {
      await chrome.tabs.remove(message.helperTabId).catch(() => {});
    }
    return null;
  }
  if (sender.origin !== 'https://chatgpt.com') return null;
  const key = keyFor(sender.tab.id);
  const { [key]: job } = await chrome.storage.session.get(key);
  if (!job || job.jobId !== message.jobId) return null;
  if (message.type === 'spellcheck:ready') return true;

  const destination = { documentId: job.documentId };
  if (message.type === 'spellcheck:draft') {
    return chrome.tabs.sendMessage(job.tabId, { type: message.type, jobId: job.jobId }, destination);
  }
  if (message.type === 'spellcheck:result') {
    try {
      await chrome.tabs.sendMessage(job.tabId, message, destination);
    } finally {
      await chrome.tabs.remove(sender.tab.id).catch(() => {});
    }
  }
  return null;
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (typeof message?.type !== 'string' || !message.type.startsWith('spellcheck:')) return;
  route(message, sender).then(reply, (error) => reply({ error: error.message }));
  return true;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void chrome.storage.session.remove(keyFor(tabId));
});
