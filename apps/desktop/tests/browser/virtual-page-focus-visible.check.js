// Run on an actual built product demo in a synthetic-only browser context.
// The Settings secret control is only focused, never activated.
async page => {
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const origin = new URL(page.url()).origin;
  const results = [];
  const visibleControls = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex="0"]';
  for (const [width, height, direction, theme] of [
    [820, 558, 'Tab', 'default-dark'],
    [820, 558, 'Shift+Tab', 'default-light'],
    [620, 420, 'Tab', 'default-dark'],
    [620, 420, 'Shift+Tab', 'default-light'],
  ]) {
    await page.setViewportSize({ width, height });
    await page.goto(origin + '/product-demo/demo/index.html?locale=zh-CN&theme=' + theme + '#/settings');
    await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
    const host = page.locator('main .scroll-shadow-top:visible').first();
    await host.waitFor();
    await page.evaluate(() => document.fonts.ready);
    const read = () => host.evaluate((el, selector) => {
      const vp = [...el.children].find(node => getComputedStyle(node).overflowY === 'auto');
      const bounds = el.getBoundingClientRect();
      const fadeEnd = parseFloat(getComputedStyle(vp).getPropertyValue('--oa-scrollbar-inset-top')) ||
        parseFloat(getComputedStyle(vp).scrollPaddingTop);
      // --app-content-top may still be a CSS calc expression; measure its
      // resolved pixel length through the existing scroll track's top inset.
      const track = [...el.children].find(node => node !== vp && getComputedStyle(node).position === 'absolute');
      const inset = parseFloat(getComputedStyle(track).top) || fadeEnd;
      const rows = [...el.querySelectorAll(selector)].filter(node => node.tabIndex >= 0 && node.getClientRects().length)
        .map((node, index) => {
          const r = node.getBoundingClientRect();
          return { index, label: node.getAttribute('aria-label') || node.innerText || node.placeholder || '', top: r.top,
            bottom: r.bottom, active: node === document.activeElement, focusVisible: node.matches(':focus-visible') };
        });
      return { top: vp.scrollTop, hostTop: bounds.top, hostBottom: bounds.bottom, inset,
        mask: getComputedStyle(el).maskImage, rows };
    }, visibleControls);
    const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const bounding = await host.boundingBox();
    await page.mouse.move(bounding.x + bounding.width - 45, bounding.y + bounding.height * 0.6);
    let entry = null;
    for (let i = 0; i < 25 && !entry; i++) {
      await page.mouse.wheel(0, 95);
      await frames();
      await page.waitForTimeout(120);
      let state = await read();
      check(state.inset > 0, 'Expected a real top toolbar inset');
      if (state.top <= 0) continue;
      // Look for a real visible input reveal toggle near the faded region.
      const targets = state.rows.filter(row => row.label === '显示敏感内容' &&
        row.top >= state.hostTop && row.bottom <= state.hostTop + state.inset &&
        row.bottom <= state.hostBottom);
      for (const target of targets) {
        const adjacent = state.rows[target.index + (direction === 'Tab' ? -1 : 1)];
        if (!adjacent || adjacent.bottom <= state.hostTop || adjacent.top >= state.hostBottom) continue;
        // Equivalent to resting keyboard focus on a field and scrolling the
        // wheel away before the next keypress. Preparation itself must not
        // perform any browser focus scrolling.
        await host.evaluate((el, { selector, index }) => {
          [...el.querySelectorAll(selector)].filter(node => node.tabIndex >= 0 && node.getClientRects().length)
            [index].focus({ preventScroll: true });
        }, { selector: visibleControls, index: adjacent.index });
        const before = await read();
        const stillFaded = before.rows[target.index];
        if (!stillFaded || stillFaded.label !== target.label || stillFaded.bottom > before.hostTop + before.inset) continue;
        await page.keyboard.press(direction);
        await frames();
        await page.waitForTimeout(160);
        const after = await read(), focused = after.rows.find(row => row.active);
        if (focused?.label !== target.label || !focused.focusVisible) continue;
        entry = { width, height, direction, theme, beforeTop: stillFaded.top - before.hostTop,
          beforeBottom: stillFaded.bottom - before.hostTop, fadeEnd: after.inset,
          afterTop: focused.top - after.hostTop, afterBottom: focused.bottom - after.hostTop,
          viewportHeight: after.hostBottom - after.hostTop, scrollBefore: before.top, scrollAfter: after.top,
          maskPreserved: before.mask !== 'none' && after.mask !== 'none' };
        break;
      }
    }
    check(entry, 'No representative real wheel and keyboard focus path at ' + [width, height, direction].join('/'));
    check(entry.beforeBottom <= entry.fadeEnd &&
      entry.afterTop >= entry.fadeEnd - 1 && entry.afterBottom <= entry.viewportHeight + 1 &&
      entry.scrollAfter < entry.scrollBefore && entry.maskPreserved,
      'Focused control remains in the masked toolbar region: ' + JSON.stringify(entry));
    results.push(entry);
  }
  return { passed: true, results, sensitiveControlsActivated: 0 };
}
