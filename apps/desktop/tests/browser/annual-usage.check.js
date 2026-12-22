async (page, record = async () => {}) => {
  const DAY = 86_400_000;
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const samples = [];
  const title = "过去一年的 Token 用量";
  const calendar = page.getByRole("region", { name: title, exact: true });
  const chart = calendar.getByRole("img", { name: title + "日历", exact: true });
  const metrics = page.getByRole("region", { name: "调用统计", exact: true });
  const count = (value) => metrics.getByRole("button", { name: "按模型查看：LLM 调用" })
    .getByText(String(value), { exact: true }).waitFor({state:"visible"});
  const queries = () => page.evaluate(() => ({
    main: window.annualUsageFixture.main.slice(),
    daily: window.annualUsageFixture.daily.map((request) => request.query),
  }));
  const waitForDaily = (index) => page.waitForFunction(
    (i) => window.annualUsageFixture.daily.length > i, index,
  );
  const respond = (index, mode) => page.evaluate(
    ([i, m]) => window.annualUsageFixture.daily[i].respond(m), [index,mode],
  );
  const assertRange = (query, end, expectedModel) => {
    const p = new URLSearchParams(query);
    const endOfDayRange = Math.floor((end - 1) / DAY) * DAY;
    check(Number(p.get("start_ms")) === endOfDayRange - 364 * DAY, "Annual start is not 365 UTC days");
    check(Number(p.get("end_ms")) === end && Number(p.get("bucket_ms")) === DAY,
      "Annual request did not preserve exclusive end with explicit UTC day buckets");
    check(p.get("model_hashes") === expectedModel, "Annual and main model filters differ");
  };
  async function hover(end, daysAgo, confirmedUtc = true) {
    await chart.waitFor({state:"visible"});
    await chart.scrollIntoViewIfNeeded();
    // The interactive tooltip opens above its cell and can cover an adjacent date.
    await page.mouse.move(1, 1);
    await page.getByRole("tooltip").waitFor({ state: "hidden", timeout: 3000 });
    await chart.locator("canvas").waitFor({state:"visible"});
    const firstDay = Math.floor((end - 1) / DAY) * DAY - 364 * DAY;
    const firstWeekday = (new Date(firstDay).getUTCDay() + 6) % 7;
    const index = firstWeekday + 364 - daysAgo;
    const cols = Math.floor((firstWeekday + 364) / 7) + 1;
    await page.waitForFunction((s) => [...document.querySelectorAll("[role=img]")].some(el => el.getAttribute("aria-label") === s && el.getBoundingClientRect().height > 28), title + "日历");
    const c = await chart.boundingBox();
    check(c && c.height > 28 && c.width > 300, "Unpainted or hidden calendar canvas");
    const width = Math.floor(c.width);
    const cellW = (width - (cols - 1) * 3) / cols;
    const cellH = cellW / 0.9;
    await page.mouse.move(c.x + Math.floor(index / 7) * (cellW + 3) + cellW / 2,
      c.y + (index % 7) * (cellH + 3) + cellH / 2);
    const tooltip = page.getByRole("tooltip");
    const iso = new Date(firstDay + (364 - daysAgo) * DAY).toISOString().slice(0,10);
    try {
      await tooltip.getByText(confirmedUtc ? iso + " UTC" : iso, {exact:true}).waitFor({state:"visible"});
    } catch (error) {
      throw new Error("Calendar hover " + iso + " got " + (await tooltip.allTextContents()).join(" | "), {cause:error});
    }
    const actual = await tooltip.getByText(/^Token 用量：/).innerText();
    return { date: iso, actual, text:(value) => "Token 用量：" + value };
  }
  const selectModel = async () => {
    await page.getByRole("button", {name:"自定义", exact:true}).click();
    const filter = page.getByRole("dialog", {name:"自定义概览筛选", exact:true});
    await filter.getByRole("button", {name:"筛选项：模型，全部", exact:true}).click();
    await page.getByRole("option", {name:"GPT-5.2", exact:true}).click();
    await page.keyboard.press("Escape");
    await filter.getByRole("button", {name:"应用", exact:true}).click();
  };
  await count(9);
  const initial = await queries();
  check(initial.main.length > 0,"Main overview did not issue a request");
  const firstMain = new URLSearchParams(initial.main.at(-1));
  const firstEnd = Number(firstMain.get("end_ms"));
  check(firstEnd === Date.parse("2026-12-18T00:00:00.000Z") && firstMain.get("bucket_ms") === null,
    "Runner must pin exact midnight and product must leave main overview implicit");
  if (!initial.daily.length && await chart.count()) {
    const older = await hover(firstEnd,90,false);
    await record("baseline-old-value","Original false zero");
    throw new Error("Annual query omitted; " + older.date + " actually renders " + older.actual + "; unfiltered history should be 610");
  }
  const activeIndex = initial.daily.length - 1;
  check(activeIndex >= 0, "No separate annual request");
  assertRange(initial.daily[activeIndex],firstEnd,null);
  await calendar.getByRole("status").getByText("正在加载…",{exact:true}).waitFor({state:"visible"});
  check(await chart.count() === 0, "In-flight calendar pretended unqueried data were zero");
  samples.push("Separate 365-day request without changing main overview or faking zero during load");

  await respond(activeIndex,"truncated");
  await calendar.getByRole("alert").getByText("年度用量数据不完整",{exact:true}).waitFor({state:"visible"});
  check(await chart.count() === 0,"Truncated series appeared as a complete zero-filled year");
  await count(9);
  samples.push("Truncated coverage rejected while main metrics remain available");

  await calendar.getByRole("button",{name:"重试",exact:true}).click();
  await waitForDaily(activeIndex+1);
  const firstRetry = await queries();
  check(firstRetry.daily[activeIndex+1] === initial.daily[activeIndex],"Calendar retry mutated its request");
  check(firstRetry.main.length === initial.main.length,"Calendar retry repeated the main overview");
  await respond(activeIndex+1,"full");
  const older = await hover(firstEnd,90), zero = await hover(firstEnd,91);
  check(older.actual === older.text(610) && zero.actual === zero.text(0),"Older value or confirmed zero shown incorrectly");
  samples.push("Actual older 610 and covered no-usage day 0 display distinctly");

  const beforeFilter=(await queries()).daily.length;
  await selectModel();
  await waitForDaily(beforeFilter);
  await count(7);
  const filterCalls=await queries();
  const lastMain=new URLSearchParams(filterCalls.main.at(-1));
  const filterEnd=Number(lastMain.get("end_ms"));
  check(lastMain.get("bucket_ms") === null && lastMain.get("model_hashes") === '["mock-gpt"]',
    "Main selected model did not remain separate from annual granularity");
  assertRange(filterCalls.daily.at(-1),filterEnd,'["mock-gpt"]');
  await respond(filterCalls.daily.length-1,"full");
  const filtered = await hover(filterEnd,90);
  check(filtered.actual === filtered.text(110),"Selected model's dated 110 was not rendered");
  await record("filtered-history","Filtered history with 110 tokens on the older date");
  samples.push("Applied model selector shows 110 instead of another model's 500; body screenshot");

  const selectPreset = (name) => page.getByRole("button",{name,exact:true}).click();
  await page.clock.setFixedTime(new Date("2026-12-18T01:00:00.000Z"));
  const beforeFailure=(await queries()).daily.length;
  await selectPreset("近1小时");
  await waitForDaily(beforeFailure);
  const failureCalls=await queries();
  const failureIndex=failureCalls.daily.length-1;
  await respond(failureIndex,"error");
  await calendar.getByRole("alert").getByText("Fixture calendar unavailable",{exact:false}).waitFor({state:"visible"});
  await count(7);
  await calendar.getByRole("button",{name:"重试",exact:true}).click();
  await waitForDaily(failureIndex+1);
  const retryFailure=await queries();
  check(retryFailure.daily[failureIndex] === retryFailure.daily[failureIndex+1],"HTTP retry changed end/model/date");
  check(retryFailure.main.length === failureCalls.main.length,"An annual HTTP error triggered main reload");
  samples.push("HTTP calendar failure stays independent of valid main metrics, with exact retry");

  await page.clock.setFixedTime(new Date("2026-12-19T00:00:00.000Z"));
  const beforeNew=(await queries()).daily.length;
  await selectPreset("近一周");
  await waitForDaily(beforeNew);
  const latest=(await queries()).daily;
  const latestIndex=latest.length-1;
  const newEnd=Date.parse("2026-12-19T00:00:00.000Z");
  assertRange(latest[latestIndex],newEnd,'["mock-gpt"]');
  await count(7);
  await calendar.getByRole("status").waitFor({state:"visible"});
  check(await chart.count() === 0, "Previous year's chart leaked into the new loading state");
  await respond(latestIndex,"full");
  await chart.waitFor({state:"visible"});
  const surface = chart.locator("canvas").first();
  await page.waitForFunction((label) => {
    const wrapper = [...document.querySelectorAll('[role=img]')].find((el) => el.getAttribute("aria-label") === label);
    const canvas = wrapper?.querySelector("canvas");
    if (!canvas || canvas.width <= 300 || canvas.height <= 28) return false;
    const pixels = canvas.getContext("2d")?.getImageData(0,0,canvas.width,canvas.height).data;
    return pixels?.some((component, i) => i % 4 === 3 && component > 0);
  },title+"日历");
  // A fresh canvas has actually rendered. Compare its pixels after the stale
  // rejection; pointer hit-testing through an absolutely positioned tooltip
  // is verified separately in the historical value cases above.
  const currentImage = await surface.evaluate((canvas) => canvas.toDataURL());
  const newestDate = new Date(Math.floor((newEnd-1)/DAY)*DAY-90*DAY).toISOString().slice(0,10);
  check(newestDate !== filtered.date,"Newest query did not advance to a different UTC date");
  await respond(failureIndex+1,"error");
  await page.waitForFunction((i)=>window.annualUsageFixture.daily[i].response?.bodyUsed===true,failureIndex+1);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  check(await calendar.getByRole("alert").count()===0,"Old failed response replaced newer completed year");
  check(await surface.evaluate((canvas) => canvas.toDataURL()) === currentImage,"Old request changed newest painted calendar");
  await count(7);
  samples.push("Superseded failure cannot replace newest UTC-day result, including exact midnight boundary");

  return {passed:true,scenarios:samples,older:older.date,displayed:[older.actual,zero.actual,filtered.actual],filteredDate:filtered.date,newestDate};
}
