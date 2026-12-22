async page => {
  const add = page.getByRole("button",{name:"添加后端",exact:true});
  const refresh = page.getByRole("button",{name:"刷新",exact:true});
  const editor = page.getByRole("dialog",{name:"编辑 MCP 后端",exact:true});
  const creator = page.getByRole("dialog",{name:"添加 MCP 后端",exact:true});
  const rowA = page.getByText("Fixture backend A",{exact:true});
  const editA = rowA.locator("..").getByRole("button",{name:"编辑 MCP 后端: Fixture backend A",exact:true});
  const save = dialog => dialog.getByRole("button",{name:"保存",exact:true});
  const name = dialog => dialog.getByRole("textbox",{name:"后端名称",exact:true});
  const snapshot = () => page.evaluate(() => ({
    revision:window.mcpMissingEditFixture.settings.revision,
    names:window.mcpMissingEditFixture.settings.backends.map(b=>b.name),
    attempts:window.mcpMissingEditFixture.attempts,
    forbidden:window.mcpMissingEditFixture.rejectedUnsupportedOperations,
  }));
  const errorText = "该 MCP 后端已不存在，未保存修改。";
  let i = 0;
  async function setup() {
    await page.goto(new URL("/__byok-api__/tests/browser/mcp-missing-edit.html?case="+(++i)+"#/mcp",page.url()).href);
    await rowA.waitFor();
  }
  async function openAndType(value) {
    await editA.click();
    await name(editor).fill(value);
  }
  const regular = {};
  await setup();
  await openAndType("Fixture normal edit");
  await save(editor).click();
  await editor.waitFor({state:"hidden"});
  await page.getByText("Fixture normal edit",{exact:true}).waitFor();
  regular.edit=await snapshot();
  await add.click();
  await name(creator).fill("Fixture new backend");
  await creator.getByRole("textbox",{name:"Streamable HTTP 地址",exact:true}).fill("https://fixture.invalid/new");
  const toggle=creator.getByRole("checkbox",{name:"启用后端",exact:true});
  if (await toggle.isChecked()) await toggle.press("Space");
  if (await toggle.isChecked()) throw new Error("Synthetic Add must keep the backend disabled");
  await save(creator).click();
  await creator.waitFor({state:"hidden"});
  await page.getByText("Fixture new backend",{exact:true}).waitFor();
  regular.create=await snapshot();

  await setup();
  await openAndType("Fixture retry draft");
  await page.evaluate(() => { window.mcpMissingEditFixture.failNextSave=true; });
  await save(editor).click();
  const actualError=editor.getByRole("alert").filter({hasText:"Fixture MCP save rejected"});
  await actualError.waitFor();
  const trueFailure={retained:await name(editor).inputValue(),beforeRetry:await snapshot()};
  await save(editor).click();
  await editor.waitFor({state:"hidden"});
  await page.getByText("Fixture retry draft",{exact:true}).waitFor();
  trueFailure.afterRetry=await snapshot();

  await setup();
  await page.evaluate(() => { window.mcpMissingEditFixture.holdNext=true; });
  await refresh.click();
  await page.waitForFunction(() => !!window.mcpMissingEditFixture.releaseMissing);
  const missing={couldEditWhileReading:await editA.isEnabled()};
  await openAndType("Fixture unsaved draft");
  await page.evaluate(() => window.mcpMissingEditFixture.releaseMissing());
  await rowA.waitFor({state:"detached"});
  missing.authoritative=await snapshot();
  await save(editor).click();
  await page.waitForFunction(text => !document.querySelector('[role="dialog"]')
    || [...document.querySelectorAll('[role="dialog"] [role="alert"]')].some(el=>el.textContent?.includes(text)),errorText);
  missing.afterSave=await snapshot();
  missing.draftRetained=await editor.isVisible() && (await name(editor).inputValue())==="Fixture unsaved draft";
  missing.explicitNotice=await editor.getByRole("alert").filter({hasText:errorText}).isVisible();
  if (await editor.isVisible()) await editor.getByRole("button",{name:"取消",exact:true}).click();
  missing.afterCancel=await snapshot();

  const cases={
    legitimateEdit:regular.edit.attempts.length===1 && regular.edit.attempts[0].status===200
      && regular.edit.names.join()==="Fixture normal edit,Fixture backend B",
    legitimateNew:regular.create.attempts.length===2 && regular.create.attempts[1].ids.at(-1)===null
      && regular.create.names.join()==="Fixture normal edit,Fixture backend B,Fixture new backend",
    genuineServerFailureRetainsDraftAndRetry: trueFailure.retained==="Fixture retry draft"
      && trueFailure.beforeRetry.attempts.length===1 && trueFailure.beforeRetry.attempts[0].status===503
      && trueFailure.afterRetry.attempts.length===2 && trueFailure.afterRetry.attempts.at(-1).status===200
      && trueFailure.afterRetry.names.join()==="Fixture retry draft,Fixture backend B",
    authoritativeRemovedWhileEditorOpen:missing.couldEditWhileReading && missing.authoritative.revision==="fixture-current"
      && missing.authoritative.names.join()==="Fixture backend B",
    disappearedEditDoesNotWrite:missing.afterSave.attempts.length===0 && missing.afterCancel.attempts.length===0
      && missing.afterCancel.revision===missing.authoritative.revision && missing.afterCancel.names.join()==="Fixture backend B",
    disappearedEditReportsAndRetainsDraft:missing.draftRetained && missing.explicitNotice,
    noConnectionOrConfigurationOperation:[regular.create,trueFailure.afterRetry,missing.afterCancel].every(x => x.forbidden===0),
  };
  return {passed:Object.values(cases).every(Boolean),cases,regular,trueFailure,missing,
    boundary:"Real React MCP management page in Chromium with in-memory fake listing/read and save receipts only. No live service, token, config export, connection, deletion or command."};
}
