(() => {
  function diff(before, after, limit) {
    if (!before.length || !after.length || before.length * after.length > limit) {
      return [...before.map((text) => ['-', text]), ...after.map((text) => ['+', text])];
    }
    const rows = Array.from({ length: before.length + 1 }, () => new Uint16Array(after.length + 1));
    for (let i = before.length - 1; i >= 0; i -= 1) {
      for (let j = after.length - 1; j >= 0; j -= 1) {
        rows[i][j] = before[i] === after[j]
          ? rows[i + 1][j + 1] + 1 : Math.max(rows[i + 1][j], rows[i][j + 1]);
      }
    }

    const changes = [];
    let i = 0;
    let j = 0;
    while (i < before.length || j < after.length) {
      if (i < before.length && j < after.length && before[i] === after[j]) {
        changes.push([' ', before[i]]);
        i += 1;
        j += 1;
      } else if (i < before.length && (j === after.length || rows[i + 1][j] >= rows[i][j + 1])) {
        changes.push(['-', before[i++]]);
      } else {
        changes.push(['+', after[j++]]);
      }
    }
    return changes;
  }

  function snippets(before, after) {
    const tokens = (text) => text.match(/\s+|\S+/gu) || [];
    const words = diff(tokens(before), tokens(after), 200000);
    const groups = [];
    for (const [index, [prefix]] of words.entries()) {
      if (prefix === ' ') continue;
      const last = groups[groups.length - 1];
      if (last && index - last.end <= 8) last.end = index;
      else groups.push({ start: index, end: index });
    }
    return groups.map(({ start, end }) => {
      const from = Math.max(0, start - 4);
      const to = Math.min(words.length, end + 5);
      const context = words.slice(from, to);
      const read = (excluded) => (from ? '… ' : '')
        + context.filter(([prefix]) => prefix !== excluded).map(([, text]) => text).join('')
        + (to < words.length ? ' …' : '');
      return [read('+'), read('-')];
    });
  }

  function renderPair(container, before, after) {
    const pair = document.createElement('div');
    pair.className = 'discord-spellcheck-pair';
    const changes = diff(Array.from(before ?? ''), Array.from(after ?? ''), 250000);
    for (const [prefix, value, label] of [['-', before, 'Removed'], ['+', after, 'Added']]) {
      if (value === undefined) continue;
      const row = document.createElement('div');
      row.className = prefix === '-' ? 'discord-spellcheck-removed' : 'discord-spellcheck-added';
      const sign = document.createElement('span');
      sign.setAttribute('aria-label', label);
      sign.textContent = prefix === '-' ? '− ' : '+ ';
      row.append(sign);
      let text = '';
      let marked = false;
      const flush = () => {
        if (!text) return;
        const segment = document.createElement(marked ? 'mark' : 'span');
        segment.textContent = text;
        row.append(segment);
        text = '';
      };
      for (const [kind, character] of changes) {
        if (kind !== prefix && kind !== ' ') continue;
        const changed = kind === prefix;
        if (marked !== changed) flush();
        marked = changed;
        text += character;
      }
      flush();
      pair.append(row);
    }
    container.append(pair);
  }

  globalThis.renderDiscordSpellcheckDiff = (container, original, corrected) => {
    const changes = diff(original.split('\n'), corrected.split('\n'), 40000);
    for (let start = 0; start < changes.length;) {
      if (changes[start][0] === ' ') {
        start += 1;
        continue;
      }
      const removed = [];
      const added = [];
      while (start < changes.length && changes[start][0] !== ' ') {
        const [prefix, text] = changes[start++];
        (prefix === '-' ? removed : added).push(text);
      }
      for (let i = 0; i < Math.max(removed.length, added.length); i += 1) {
        const before = removed[i];
        const after = added[i];
        const pairs = before !== undefined && after !== undefined ? snippets(before, after) : [[before, after]];
        for (const pair of pairs) renderPair(container, ...pair);
      }
    }
  };
})();
