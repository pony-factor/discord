(() => {
  // The ID identifies message headers. Grouped timestamps can omit it.
  const timestampSelector = [
    'time[datetime][id^="message-timestamp-"]',
    ':is([class^="timestampVisibleOnHover_"], [class*=" timestampVisibleOnHover_"]) > time[datetime]',
    'h3:is([class^="header_"], [class*=" header_"]) > :is([class^="timestamp_"], [class*=" timestamp_"]) > time[datetime]',
    '[role="dialog"] :is([class^="carouselModal_"], [class*=" carouselModal_"]) '
      + ':is([class^="topBar_"], [class*=" topBar_"]) :is([class^="timestamp_"], [class*=" timestamp_"]) time[datetime]'
  ].join(', ');
  const compactTimestamp = [
    '[class^="compact_"]', '[class*=" compact_"]',
    '[class^="timestampVisibleOnHover_"]', '[class*=" timestampVisibleOnHover_"]'
  ].join(', ');

  const locale = document.documentElement?.lang || navigator.language;
  const longFormat = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  const shortFormat = new Intl.RelativeTimeFormat(locale, { numeric: 'always', style: 'narrow' });
  const units = [
    ['year', 365 * 86_400],
    ['month', 30 * 86_400],
    ['week', 7 * 86_400],
    ['day', 86_400],
    ['hour', 3_600],
    ['minute', 60]
  ];

  function update(time, now) {
    const sent = Date.parse(time.dateTime);
    if (!Number.isFinite(sent)) return;

    // Leave Discord's separator, accessible labels, and tooltip props in place.
    const label = Array.from(time.childNodes).find(node =>
      node.nodeType === Node.TEXT_NODE && node.data.trim()
    );
    if (!label) return;

    const elapsed = Math.max(0, (now - sent) / 1_000);
    const [unit, unitSeconds] = units.find(([, seconds]) => elapsed >= seconds) ?? ['second', 1];
    const formatter = unit !== 'second' && time.closest(compactTimestamp) ? shortFormat : longFormat;
    const value = unit === 'second' ? 0 : -Math.floor(elapsed / unitSeconds);
    const relative = formatter.format(value, unit);
    if (label.data !== relative) label.data = relative;
  }

  function refresh() {
    if (document.hidden) return;
    const now = Date.now();
    document.querySelectorAll(timestampSelector).forEach(time => update(time, now));
  }

  const observer = new MutationObserver(records => {
    if (document.hidden) return;

    const timestamps = new Set();
    for (const record of records) {
      const target = record.target.nodeType === Node.ELEMENT_NODE ? record.target : record.target.parentElement;
      const time = target?.closest(timestampSelector);
      if (time) timestamps.add(time);

      for (const node of record.addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        if (node.matches(timestampSelector)) timestamps.add(node);
        node.querySelectorAll(timestampSelector).forEach(time => timestamps.add(time));
      }
    }

    const now = Date.now();
    for (const time of timestamps) {
      if (time.isConnected) update(time, now);
    }
  });

  observer.observe(document, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['datetime']
  });
  document.addEventListener('visibilitychange', refresh);
  setInterval(refresh, 15_000);
  refresh();
})();
