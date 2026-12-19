// Open /__byok-api__/demo/index.html#/calls (synthetic records) in Playwright first.
async page => {
  await page.setViewportSize({ width: 900, height: 650 });
  await page.getByText('mock-call-001', { exact: true }).waitFor({ state: 'attached' });
  const viewport = page.locator('[class*="tableViewport"]').filter({ has: page.getByRole('table') });
  const track = page.locator('[class*="horizontalTrack"]:visible');
  const bounds = await track.boundingBox();
  if (!bounds) throw new Error('Horizontal scrollbar is missing from the Calls table.');
  const left = () => viewport.evaluate(el => el.scrollLeft);
  const reset = () => viewport.evaluate(el => { el.scrollLeft = 0; });
  const target = { x: bounds.x + bounds.width * 0.8, y: bounds.y + bounds.height / 2 };
  const positions = {};
  for (const button of ['right', 'middle', 'left']) {
    await reset();
    // Wait until React has moved the thumb as well as the native viewport.
    await page.waitForFunction(({ x, y }) => document.elementFromPoint(x, y)?.className.includes('horizontalTrack'), target);
    await page.mouse.click(target.x, target.y, { button });
    positions[button] = await left();
    await page.keyboard.press('Escape');
  }
  if (positions.right !== 0 || positions.middle !== 0 || positions.left <= 0) {
    throw new Error('Calls horizontal track changed the wrong columns: ' + JSON.stringify(positions));
  }
  return { passed: true, positions };
}
