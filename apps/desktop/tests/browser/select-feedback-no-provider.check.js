// Uncached host, duplicate labels, catalog reordering/removal. A keyboard-only
// live message must not claim a stale option or revive on an empty popup.
async page => {
  const check=(ok,message)=>{if(!ok)throw new Error(message);};
  const trigger=page.getByRole("button",{name:"Synthetic keyboard selector",exact:true});
  const feedback=trigger.locator('xpath=following-sibling::*[1][@aria-live="polite"]');
  const list=page.getByRole("listbox");
  const read=async()=>await feedback.count()?await feedback.textContent():"";
  await trigger.waitFor();
  await trigger.focus();await page.keyboard.press("ArrowDown");await list.waitFor();
  check(await read()==="Synthetic repeated label (2/3)","First duplicate did not announce its position");
  await page.keyboard.press("ArrowDown");
  check(await read()==="Synthetic repeated label (3/3)","Second duplicate did not announce its different position");
  await page.evaluate(()=>window.selectStableKeyFixture.reorderLabels());
  await page.waitForFunction(()=>[...document.querySelectorAll('button[aria-label="Synthetic keyboard selector"]+span[aria-live="polite"]')].every(el=>!el.textContent));
  check(await read()==="","Catalog reorder resurrected a stale position");
  await page.keyboard.press("ArrowDown");
  check(await read()==="Synthetic repeated label (3/3)","Keyboard highlight after reorder did not announce current position");
  await page.evaluate(()=>window.selectStableKeyFixture.clearOptions());
  await page.waitForFunction(()=>document.querySelectorAll('[role="option"]').length===0);
  check(await read()==="","Removing all options left stale keyboard feedback");
  await page.keyboard.press("Enter");
  check((await page.evaluate(()=>window.selectStableKeyFixture.writes.length))===0&&await read()==="","Empty Enter committed or announced something");
  await page.keyboard.press("Escape");await list.waitFor({state:"detached"});
  check(await read()===""&&await trigger.evaluate(el=>el===document.activeElement),"Escape did not retire feedback or preserve trigger focus");
  return {passed:true,duplicatePositions:[2,3],catalogReorderClears:true,emptyClears:true,zeroWrites:true};
}
