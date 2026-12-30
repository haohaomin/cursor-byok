// Test the real overview toolbar on a locally built product demo with synthetic usage.
async (page) => {
  const url = new URL(page.url());
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !url.pathname.endsWith("/product-demo/demo/index.html"))
    throw new Error("Open the local product demo first");
  const hit = (control) => control.evaluate(el => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  });
  const results = [];
  const layoutResults = [];
  const wording = {
    "zh-CN": { title: "概览", presets: ["近1小时", "近1自然日", "近10分钟", "近一周", "近一个月", "自定义"], refresh: "刷新" },
    "en-US": { title: "Summary", presets: ["Last hour", "Last calendar day", "Last 10 minutes", "Last week", "Last month", "Custom"], refresh: "Refresh" },
    "pt-BR": { title: "Visão geral", presets: ["Última hora", "Último dia civil", "Últimos 10 minutos", "Última semana", "Último mês", "Personalizado"], refresh: "Atualizar" },
    "ru-RU": { title: "Сводка", presets: ["Последний час", "Последний календарный день", "Последние 10 минут", "Последняя неделя", "Последний месяц", "Пользовательский"], refresh: "Обновить" },
  };
  for (const [locale, language] of [["zh-CN", "简体中文"], ["en-US", "English"], ["pt-BR", "Português (Brasil)"], ["ru-RU", "Русский"]]) {
    // The public demo URL only seeds zh/en; use the actual settings control for every other language.
    await page.setViewportSize({ width: 1100, height: 1100 });
    url.search = "?locale=zh-CN"; url.hash = "/settings";
    await page.goto(url.href);
    await page.reload(); // A hash-only transition would retain the last selected language.
    await page.waitForFunction(() => document.documentElement.lang === "zh-CN");
    if (locale !== "zh-CN") {
      await page.getByRole("button", { name: "界面语言", exact: true }).click();
      await page.getByRole("option", { name: language, exact: true }).click();
    }
    await page.waitForFunction(locale => document.documentElement.lang === locale, locale);
    await page.evaluate(() => {
      const previous = window.fetch;
      window.compactRangeRequests = [];
      window.fetch = async (input, init) => {
        const text = String(input);
        if (text.includes("/api/overview?")) window.compactRangeRequests.push(new URL(text, location.href).searchParams.toString());
        return previous(input, init);
      };
      location.hash = "/";
    });
    const custom = page.locator('button[aria-haspopup="dialog"][aria-pressed]');
    await custom.waitFor();
    for (const width of [390, 550, 820, 1100]) {
      await page.setViewportSize({ width, height: 720 });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const compact = page.locator("select:visible");
      if (width === 1100) {
        if (await compact.count() || !await custom.isVisible()) throw new Error("Wide preset toolbar changed");
        const buttons = custom.locator("..").getByRole("button");
        if (await buttons.count() !== 6) throw new Error("The five presets and custom action must remain");
        for (const b of await buttons.all()) if (!await hit(b)) throw new Error("Wide preset is clipped");
        await buttons.nth(3).click();
        if (await buttons.nth(3).getAttribute("aria-pressed") !== "true") throw new Error("Wide preset did not apply");
      } else {
        if (!await compact.count()) {
          const box = await custom.boundingBox();
          if (!await hit(custom)) throw new Error(locale + " " + width + ": Custom clipped (center x=" + Math.round(box.x + box.width / 2) + ")");
          throw new Error("No compact range control");
        }
        if (!await hit(compact)) throw new Error("Native range control is clipped");
        const refresh = compact.locator("../..").getByRole("button").last();
        if (!await hit(refresh)) throw new Error("Refresh is clipped");
        for (const preset of ["hour", "today", "ten-minutes", "week", "month"]) {
          await compact.selectOption(preset);
          if (await compact.inputValue() !== preset) throw new Error("Preset did not remain selected: " + preset);
        }
        await compact.selectOption("custom");
        const dialog = page.getByRole("dialog");
        await dialog.waitFor();
        const fields = dialog.locator('input[type="text"]');
        await fields.nth(0).fill("2026-08-23 09:00");
        await fields.nth(1).fill("2026-08-23 10:00");
        await dialog.getByRole("button").last().click();
        await dialog.waitFor({ state: "hidden" });
        await page.waitForFunction(() => window.compactRangeRequests.some(item => {
          const p = new URLSearchParams(item);
          return Number(p.get("start_ms")) === new Date(2026, 7, 23, 9).getTime() &&
            Number(p.get("end_ms")) === new Date(2026, 7, 23, 10).getTime();
        }));
        // The already active custom range must remain re-openable from the native selector.
        await compact.selectOption("custom");
        await fields.nth(0).focus();
        await fields.nth(0).press("Escape");
        await dialog.waitFor({ state: "hidden" });
        if (!await compact.evaluate(el => el === document.activeElement)) throw new Error("Focus did not return to visible range control");
      }
      results.push([locale, width]);
    }
    // Keep the original 16 interaction scenes intact. Reflow the same
    // selected week without activating anything and inspect the actual header.
    for (const width of [905, 970, 1090, 1100]) {
      await page.setViewportSize({ width, height: 720 });
      await page.mouse.move(1, 1);
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      const expected = wording[locale], heading = page.getByRole("main").getByRole("heading", { name: expected.title, exact: true, level: 1 });
      await heading.waitFor();
      if (await heading.count() !== 1) throw new Error("One actual overview heading expected");
      const sample = await heading.evaluate((h, { expected, width }) => {
        const main = h.closest("main"), toolbar = main?.querySelector('div[class*="actionRegion"]'), card = toolbar?.firstElementChild;
        const rect = e => { const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
        const inside = (q, r) => q.l >= r.l - 1.5 && q.r <= r.r + 1.5 && q.t >= r.t - 1.5 && q.b <= r.b + 1.5;
        const viewport = { l: 0, t: 0, r: innerWidth, b: innerHeight };
        const visible = n => n.getClientRects().length && getComputedStyle(n).visibility === "visible" && !n.closest("[hidden],[inert],[aria-hidden=true]");
        const hit = n => { const r = rect(n); return n.contains(document.elementFromPoint((r.l + r.r) / 2, (r.t + r.b) / 2)); };
        const glyphs = n => {
          const node = document.createTreeWalker(n, NodeFilter.SHOW_TEXT), out = []; let text;
          while ((text = node.nextNode())) {
            let offset = 0;
            for (const char of text.textContent) {
              const end = offset + char.length;
              if (!/\s/u.test(char)) {
                const range = document.createRange(); range.setStart(text, offset); range.setEnd(text, end);
                const rects = [...range.getClientRects()].map(r => ({ l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height }));
                out.push({ char, rects });
              }
              offset = end;
            }
          }
          return out;
        };
        if (!main || !toolbar || !card || innerWidth !== width) return { ok: false, reason: "Wrong route/viewport/toolbar" };
        const titleBox = rect(h), cardBox = rect(card), titleGlyphs = glyphs(h);
        const titleClear = titleBox.r + 4 <= cardBox.l && inside(titleBox, viewport) && titleGlyphs.length > 0 &&
          titleGlyphs.every(c => c.rects.length && c.rects.every(q => q.w > 0 && q.h > 0 && inside(q, viewport) &&
            !toolbar.contains(document.elementFromPoint((q.l + q.r) / 2, (q.t + q.b) / 2))));
        const controls = [...toolbar.querySelectorAll("button,select")].filter(visible);
        const compact = controls.filter(n => n.tagName === "SELECT");
        const refresh = controls.at(-1), refreshOK = !!refresh && refresh.getAttribute("aria-label") === expected.refresh &&
          !refresh.disabled && hit(refresh) && inside(rect(refresh), cardBox) && inside(rect(refresh), viewport) &&
          rect(refresh).w >= 24.5 && rect(refresh).h >= 24.5;
        let rangeOK = false, labels = [];
        if (width < 1100) {
          const select = compact[0];
          labels = select ? [...select.options].map(o => [o.value, o.textContent.trim()]) : [];
          rangeOK = compact.length === 1 && controls.length === 2 && !select.disabled && select.value === "week" && hit(select) &&
            inside(rect(select), viewport) && inside(rect(select), cardBox) &&
            JSON.stringify(labels) === JSON.stringify(["hour","today","ten-minutes","week","month","custom"].map((v,i) => [v,expected.presets[i]+(i===5?"…":"")]));
        } else {
          labels = controls.slice(0, 6).map((n, i) => {
            const b = rect(n), css = getComputedStyle(n), gs = glyphs(n), lines = [], bad = [];
            for (const g of gs) for (const q of g.rects) {
              if (!lines.some(y => Math.abs(y-q.t)<2)) lines.push(q.t);
              const top = document.elementFromPoint((q.l+q.r)/2,(q.t+q.b)/2);
              let clipped = false;
              for(let e=n;e;e=e.parentElement){
                const style=getComputedStyle(e),p=e.getBoundingClientRect(),l=p.left+e.clientLeft,t=p.top+e.clientTop;
                if(["hidden","clip","auto","scroll"].includes(style.overflowX)&&(q.l<l-1.5||q.r>l+e.clientWidth+1.5))clipped=true;
                if(["hidden","clip","auto","scroll"].includes(style.overflowY)&&(q.t<t-1.5||q.b>t+e.clientHeight+1.5))clipped=true;
              }
              if(q.w<=0||q.h<=0||!inside(q,b)||!inside(q,cardBox)||!inside(q,viewport)||!n.contains(top)||clipped)bad.push({char:g.char,rect:q});
            }
            const full=n.textContent.trim()===expected.presets[i]&&gs.map(g=>g.char).join("")===[...expected.presets[i]].filter(c=>!/\s/u.test(c)).join("");
            const ok=n.tagName==="BUTTON"&&!n.disabled&&hit(n)&&inside(b,cardBox)&&inside(b,viewport)&&full&&
              gs.every(g=>g.rects.length)&&!bad.length&&lines.length>=1&&lines.length<=2&&Number.parseFloat(css.fontSize)===13&&
              css.textOverflow!=="ellipsis"&&(!css.webkitLineClamp||css.webkitLineClamp==="none")&&
              n.scrollWidth<=n.clientWidth+2&&n.scrollHeight<=n.clientHeight+2;
            return {text:n.textContent.trim(),expected:expected.presets[i],lineCount:lines.length,bad,ok};
          });
          rangeOK=compact.length===0&&controls.length===7&&labels.length===6&&labels.every(l=>l.ok)&&
            controls.slice(0,6).every((n,i)=>n.getAttribute("aria-pressed")===String(i===3));
        }
        return {ok:titleClear&&refreshOK&&rangeOK,titleClear,refreshOK,rangeOK,titleBox,cardBox,gap:cardBox.l-titleBox.r,compact:compact.length,labels};
      }, { expected, width });
      if (!sample.ok) throw new Error("Overview title/range layout: " + JSON.stringify({ locale, width, ...sample }));
      layoutResults.push({ locale, width, ...sample });
    }
  }
  return { passed: true, results, layoutResults };
}
