// Session-owned tabs shared by successive jobs. Never adopt a tab merely
// because its URL matches a job, and never navigate a tab held for user review.
export function createGreetingTabs(browser, limit) {
  const key = 'knowvia-greeting-tabs';
  const leased = new Set();
  let changes = Promise.resolve();

  function edit(action) {
    const result = changes.then(async () => {
      const slots = (await browser.storage.session.get(key))[key] || [];
      for (const slot of [...slots]) {
        if (!await browser.tabs.get(slot.tabId).catch(() => null)) slots.splice(slots.indexOf(slot), 1);
      }
      const value = await action(slots);
      await browser.storage.session.set({ [key]: slots });
      return value;
    });
    changes = result.catch(() => {});
    return result;
  }

  function atWorkPage(tab, slot) {
    if (tab.active || tab.pinned || tab.pendingUrl || tab.windowId !== slot.windowId) return false;
    // Chromium can clear openerTabId when a site popup takes focus. Only
    // recover this relation for the exact tab the pool created and recorded.
    if (tab.openerTabId !== slot.owner && !(tab.openerTabId === undefined && (slot.createdByPool || slot.ownerClosed))) return false;
    try {
      const url = new URL(tab.url);
      return url.origin === 'https://www.zhipin.com' && (url.pathname === slot.path || /^\/web\/geek\/chat\/?$/.test(url.pathname));
    } catch { return false; }
  }

  return {
    async acquire(sender, url, batchId, preferred) {
      return edit(async slots => {
        let slot = preferred ? slots.find(item => item.tabId === preferred.id) : undefined;
        let tab;
        if (slot && slot.owner !== sender.tab.id) throw new Error('核对页属于另一发送任务。');
        if (slot && leased.has(slot.tabId)) return;
        for (const item of [...slots]) {
          if (item === slot || leased.has(item.tabId)) continue;
          const current = await browser.tabs.get(item.tabId).catch(() => null);
          if (item.review || item.owner !== sender.tab.id || !current || !atWorkPage(current, item)) {
            // Hand off pages in use by the user. Keep the separate review binding.
            slots.splice(slots.indexOf(item), 1);
          }
        }
        if (preferred) {
          tab = preferred; // The caller validated the operation, account and job binding.
        } else {
          for (const item of slots) {
            if (item.owner !== sender.tab.id || item.review || leased.has(item.tabId)) continue;
            const current = await browser.tabs.get(item.tabId).catch(() => null);
            if (!current || !atWorkPage(current, item)) continue;
            await browser.storage.session.remove('knowvia-greeting-review:' + item.tabId);
            tab = await browser.tabs.update(item.tabId, { url: url.href });
            slot = item;
            break;
          }
        }
        if (!slot) {
          if (preferred && slots.length >= limit) {
            const idle = slots.find(item => !leased.has(item.tabId));
            if (!idle) return;
            const current = await browser.tabs.get(idle.tabId).catch(() => null);
            if (current && atWorkPage(current, idle)) await browser.tabs.remove(idle.tabId).catch(() => {});
            slots.splice(slots.indexOf(idle), 1);
          }
          if (slots.length >= limit) return;
          const createdByPool = !tab;
          tab ||= await browser.tabs.create({ url: url.href, active: false, openerTabId: sender.tab.id, windowId: sender.tab.windowId });
          slot = { tabId: tab.id, owner: sender.tab.id, windowId: sender.tab.windowId, createdByPool };
          slots.push(slot);
        }
        Object.assign(slot, { batchId, path: url.pathname, review: false });
        leased.add(tab.id);
        return tab;
      });
    },
    release(tabId, review) {
      return edit(async slots => {
        const slot = slots.find(item => item.tabId === tabId);
        if (!slot) return;
        const tab = !review && await browser.tabs.get(tabId).catch(() => null);
        const reusable = tab && atWorkPage(tab, slot);
        if (reusable && !slot.ownerClosed) return;
        slots.splice(slots.indexOf(slot), 1);
        if (reusable && slot.ownerClosed) await browser.tabs.remove(tabId).catch(() => {});
      }).finally(() => leased.delete(tabId));
    },
    finish(owner, batchId) {
      return edit(async slots => {
        for (const slot of [...slots]) {
          if (slot.owner !== owner || (batchId && slot.batchId !== batchId) || leased.has(slot.tabId)) continue;
          const tab = await browser.tabs.get(slot.tabId).catch(() => null);
          if (!slot.review && tab && atWorkPage(tab, slot)) await browser.tabs.remove(slot.tabId).catch(() => {});
          slots.splice(slots.indexOf(slot), 1);
        }
      });
    },
    forget(tabId) {
      leased.delete(tabId);
      return edit(async slots => {
        for (const slot of [...slots]) {
          if (slot.owner === tabId) {
            slot.ownerClosed = true;
            if (leased.has(slot.tabId)) continue;
            const tab = await browser.tabs.get(slot.tabId).catch(() => null);
            if (!slot.review && tab && atWorkPage(tab, slot)) await browser.tabs.remove(tab.id).catch(() => {});
          }
          if (slot.tabId === tabId || slot.owner === tabId) slots.splice(slots.indexOf(slot), 1);
        }
      });
    },
  };
}
