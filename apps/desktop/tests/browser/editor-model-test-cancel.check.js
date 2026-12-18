// Run with the intercepted standard-dist adapter, not with a live management service.
export default async ({mode,open}, assert) => {
  const cases=[];
  const cancelIn=(modal)=>modal.getByRole("button",{name:"Cancel test",exact:true});
  const terminal=(modal)=>modal.getByText("Test cancelled",{exact:true});
  const ack=(modal)=>modal.getByText("Cancellation requested; completion not confirmed",{exact:true});
  const unsure=(modal)=>modal.getByText("Cancellation not confirmed; retry available",{exact:true});
  const openEditor=async(page, row=page)=>{
    await row.getByRole("button",{name:"Edit",exact:true}).click();
    const modal=page.getByRole("dialog",{name:"Edit model",exact:true});
    await modal.getByText("Testing…",{exact:true}).waitFor();
    return modal;
  };
  const begin=async(opts)=>{
    const f=await open(opts);
    await f.page.getByText("Inert trial model",{exact:true}).waitFor();
    await f.page.getByRole("button",{name:"Test",exact:true}).click();
    await f.waitCalls("POST",1);
    const modal=await openEditor(f.page);
    return {f,modal};
  };
  const end=async(f)=>await f.finish();
  const waitCancel=async(f,n)=>f.waitCalls("DELETE",n);
  const sameId=(f,n)=>{
    const {posts,deletes}=f.state();
    assert.equal(posts.length,1);
    assert.equal(deletes.length,n);
    assert(deletes.every(d=>d.id===posts[0].id));
  };
  {
    const {f,modal}=await begin();
    const limit=modal.getByRole("spinbutton",{name:/Output.*Token|Output.*token|Maximum.*[Tt]oken/i});
    await limit.fill("512.25"); // in-memory draft only; never saved
    assert.equal(await limit.getAttribute("aria-invalid"),"true");
    await cancelIn(modal).click();
    await waitCancel(f,1);
    if(mode==="baseline"){
      await terminal(modal).waitFor({state:"visible"});
      assert.equal(f.state().deletes[0].status,null);
      f.reply("DELETE",0,503);
      await f.page.getByText("Failed to cancel test: Controlled fixture status 503",{exact:true}).waitFor({state:"visible"});
      await terminal(modal).waitFor({state:"visible"});
      assert.equal(await cancelIn(modal).count(),0);
      sameId(f,1);
      await f.waitFor(()=>f.state().posts[0].aborted,"Browser did not abort old waiting");
      cases.push({case:"baseline shows false cancellation before and after 503; no same-id retry",evidence:await end(f)});
    }else{
      await modal.getByText("Requesting cancellation…",{exact:true}).waitFor({state:"visible"});
      assert(await cancelIn(modal).isDisabled());
      assert.equal(await terminal(modal).count(),0);
      assert(!f.state().posts[0].aborted);
      f.reply("DELETE",0,503);
      await unsure(modal).waitFor({state:"visible"});
      assert.equal(await limit.inputValue(),"512.25");
      assert.equal(await terminal(modal).count(),0);
      sameId(f,1);assert(!f.state().posts[0].aborted);
      const b=await cancelIn(modal).boundingBox();assert(b);
      await f.page.mouse.dblclick(b.x+b.width/2,b.y+b.height/2);
      await waitCancel(f,2);
      sameId(f,2);
      f.reply("DELETE",1,204);
      await ack(modal).waitFor({state:"visible"});
      assert.equal(await terminal(modal).count(),0);
      assert(!f.state().posts[0].aborted);
      f.reply("POST",0,409,"aborted");
      await terminal(modal).waitFor({state:"visible"});
      assert.equal(await limit.inputValue(),"512.25");
      sameId(f,2);
      cases.push({case:"503 stays honest, reuses same ID, ACK is distinct, typed terminal wins; invalid draft not lost/saved",evidence:await end(f)});
    }
  }
  if(mode==="candidate"){
    {
      const {f,modal}=await begin();
      await f.page.keyboard.press("Escape");
      await modal.waitFor({state:"hidden"});
      await waitCancel(f,1);
      sameId(f,1);
      assert(!f.state().posts[0].aborted);
      f.reply("DELETE",0,204);
      await f.page.getByText("Cancellation requested; completion not confirmed",{exact:true}).waitFor();
      f.reply("POST",0,502,"unavailable");
      await f.page.getByText("Connectivity test failed: Controlled fixture status 502",{exact:true}).waitFor();
      sameId(f,1);
      cases.push({case:"closing first keeps the original best-effort request and truthful result without reopening the editor",evidence:await end(f)});
    }
    for(const [status,code,expected] of [
      [200,null,"Speed: 20.0 tokens/s"],
      [502,"unavailable","Error: Controlled fixture status 502"],
      [409,"not_aborted","Error: Controlled fixture status 409"],
    ]){
      const {f,modal}=await begin();
      await cancelIn(modal).click();await waitCancel(f,1);
      f.reply("POST",0,status,code);
      await modal.getByText(expected,{exact:true}).waitFor({state:"visible"});
      // A deliberately late fake reply may be ignored because local cleanup
      // already aborted its transport. Neither case can overwrite the result.
      f.reply("DELETE",0,503);
      await f.page.waitForTimeout(120);
      assert(await modal.getByText(expected,{exact:true}).isVisible());
      assert.equal(await terminal(modal).count(),0);
      assert.equal(await unsure(modal).count(),0);
      sameId(f,1);
      cases.push({case:"genuine original "+status+" outcome is not overwritten by the late cancellation attempt",evidence:await end(f)});
    }
    {
      const {f,modal}=await begin();
      await cancelIn(modal).click();await waitCancel(f,1);
      f.reply("POST",0,409,"aborted");
      await terminal(modal).waitFor({state:"visible"});
      await f.waitFor(()=>f.state().deletes[0].aborted,"Terminal POST did not invalidate outstanding acknowledgement");
      f.reply("DELETE",0,503);
      await f.page.waitForTimeout(120);
      assert(await terminal(modal).isVisible());
      assert.equal(await f.page.getByText("Failed to cancel test: Controlled fixture status 503",{exact:true}).count(),0);
      sameId(f,1);
      cases.push({case:"typed original 409/aborted is terminal even before the acknowledgement; a late failure cannot replace it",evidence:await end(f)});
    }
    {
      const {f,modal}=await begin({manualClock:true});
      await cancelIn(modal).click();await waitCancel(f,1);
      f.reply("DELETE",0,204);
      await ack(modal).waitFor();
      assert(!f.state().posts[0].aborted);
      assert.equal(await terminal(modal).count(),0);
      await f.page.clock.runFor(12_150);
      await f.waitFor(()=>f.state().posts[0].aborted,"Finite acknowledgement observation never ended");
      await modal.getByRole("button",{name:"Save and test",exact:true}).waitFor({state:"visible"});
      assert(await ack(modal).isVisible());
      assert.equal(await terminal(modal).count(),0);
      sameId(f,1);
      await f.page.keyboard.press("Escape");
      await modal.waitFor({state:"hidden"});
      sameId(f,1);
      // The next run must be an explicit new test, not an automatic retry.
      await f.page.getByRole("button",{name:"Test",exact:true}).click();
      await f.waitCalls("POST",2);
      const fresh=await openEditor(f.page);
      const {posts,deletes}=f.state();
      assert.equal(posts.length,2);
      assert.equal(posts[0].model,posts[1].model);
      assert.notEqual(posts[0].id,posts[1].id);
      assert.equal(deletes.length,1);
      assert.equal(await ack(fresh).count(),0);
      assert(await cancelIn(fresh).isEnabled());
      f.reply("POST",0,200); // late reply for the previous, locally closed observation
      await f.page.waitForTimeout(120);
      assert(await fresh.getByText("Testing…",{exact:true}).isVisible());
      f.reply("POST",1,200);
      await fresh.getByText("Speed: 20.0 tokens/s",{exact:true}).waitFor();
      cases.push({case:"ACK-only has a finite local observation; reopening after an explicit new test does not inherit its cancellation",evidence:await end(f)});
    }
    {
      const {f,modal}=await begin({manualClock:true});
      await cancelIn(modal).click();await waitCancel(f,1);
      await f.page.clock.runFor(12_150);
      await unsure(modal).waitFor({state:"visible"});
      await f.waitFor(()=>f.state().deletes[0].aborted,"Unconfirmed DELETE remained in flight at timeout");
      assert(!f.state().posts[0].aborted);
      await cancelIn(modal).click();await waitCancel(f,2);
      sameId(f,2);
      await f.page.keyboard.press("Escape");
      await modal.waitFor({state:"hidden"});
      sameId(f,2);
      f.reply("DELETE",1,204);
      f.reply("POST",0,409,"aborted");
      await f.page.getByText("Test cancelled",{exact:true}).waitFor({state:"visible"});
      sameId(f,2);
      cases.push({case:"unacknowledged deadline retains same-ID retry; closing editor does not cancel twice or launch",evidence:await end(f)});
    }
  }
  {
    const f=await open({batch:true});
    await f.page.getByText("Inert batch control model",{exact:true}).waitFor();
    const more=f.page.getByRole("button",{name:"More",exact:true});
    await more.click();
    await f.page.getByRole("menuitem",{name:"Test all",exact:true}).click();
    await f.waitCalls("POST",2);
    f.reply("POST",0,200);
    f.reply("POST",1,502);
    await f.page.getByText("Connectivity tests completed: 1 succeeded, 1 failed",{exact:true}).waitFor({state:"visible"});
    assert.equal(f.state().posts.length,2);
    assert.equal(f.state().deletes.length,0);
    cases.push({case:"existing batch posts complete and summarize success and failure without new cancellation states",evidence:await end(f)});
  }
  {
    const f=await open({batch:true});
    const row=f.page.getByText("Inert trial model",{exact:true}).locator("..");
    await row.getByRole("button",{name:"Edit",exact:true}).waitFor();
    await f.page.getByRole("button",{name:"More",exact:true}).click();
    await f.page.getByRole("menuitem",{name:"Test all",exact:true}).click();
    await f.waitCalls("POST",2);
    const modal=await openEditor(f.page,row);
    await cancelIn(modal).click();await waitCancel(f,1);
    await terminal(modal).waitFor({state:"visible"}); // existing batch cancellation is outside this change
    const {posts,deletes}=f.state();
    const member=posts.findIndex(post=>post.model===deletes[0].model);
    assert(member===0||member===1);
    assert.equal(posts[member].id,deletes[0].id);
    await f.waitFor(()=>f.state().posts[member].aborted,"Existing batch-member cancel did not abort its own local wait");
    assert.equal(await ack(modal).count(),0);
    assert.equal(await unsure(modal).count(),0);
    f.reply("DELETE",0,204);
    f.reply("POST",1-member,200);
    await f.page.getByText("Connectivity test cancelled: 1 succeeded, 0 failed",{exact:true}).waitFor();
    assert.equal(f.state().posts.length,2);
    assert.equal(f.state().deletes.length,1);
    cases.push({case:"editing a member of an existing batch does not enroll it in the new single-test handshake",evidence:await end(f)});
  }
  return {passed:true,mode,cases};
}
