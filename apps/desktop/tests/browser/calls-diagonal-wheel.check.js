async page => {
  await page.setViewportSize({ width: 1100, height: 650 });
  await page.goto(new URL('/__byok-api__/tests/browser/aliases.html#/calls', page.url()).href);
  const scrollingTable = page.locator('div[class*="tableViewport"]').filter({ has: page.locator('table') });
  await scrollingTable.locator('tbody tr').first().waitFor();
  const read = () => scrollingTable.evaluate(element => ({
    x: element.scrollLeft, y: element.scrollTop,
    maxX: element.scrollWidth - element.clientWidth,
    maxY: element.scrollHeight - element.clientHeight,
  }));
  const reset = async () => {
    await scrollingTable.evaluate(element => { element.scrollLeft = 0; element.scrollTop = 0; });
    await page.waitForTimeout(240);
  };
  const measure = async (x, y) => {
    await reset();
    await scrollingTable.hover({ position: { x: 130, y: 100 } });
    await page.mouse.wheel(x, y);
    await page.waitForTimeout(300);
    return read();
  };
  const initial = await read();
  if (initial.maxX < 200 || initial.maxY < 200) throw new Error('Fixture must overflow on both axes: ' + JSON.stringify(initial));
  const pureX = await measure(160, 0);
  const pureY = await measure(0, 120);
  const diagonal = await measure(160, 24);
  await page.mouse.wheel(-80, -12);
  await page.waitForTimeout(300);
  const reversed = await read();
  if (pureX.x <= 0 || pureX.y !== 0 || pureY.x !== 0 || pureY.y <= 0 ||
      diagonal.x <= 0 || diagonal.y <= 0 || reversed.x >= diagonal.x || reversed.y >= diagonal.y) {
    throw new Error('Unexpected table scroll: ' + JSON.stringify({ pureX, pureY, diagonal, reversed }));
  }
  return { passed: true, pureX, pureY, diagonal, reversed };
}
