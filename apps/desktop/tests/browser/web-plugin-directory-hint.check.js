// Read the actual built Plugins page. Never click installation or any control.
async ({ open, mode }, assert) => {
  assert.ok(mode === "baseline" || mode === "candidate");
  const copy = {
  "zh-CN": {
    "hint": "请在桌面应用中选择插件目录",
    "add": "添加插件",
    "reset": "恢复未初始化状态",
    "account": "添加账号",
    "accountManage": "账号管理",
    "modelManage": "模型管理",
    "unsupported": "当前系统不支持插件运行时",
    "uninitialized": "需要先初始化插件运行时",
    "start": "初始化插件"
  },
  "en-US": {
    "hint": "Choose a plugin directory in the desktop app",
    "add": "Add plugin",
    "reset": "Reset plugins",
    "account": "Add account",
    "accountManage": "Manage accounts",
    "modelManage": "Model management",
    "unsupported": "Plugin runtime is not supported on this system",
    "uninitialized": "Initialize the plugin runtime first",
    "start": "Initialize plugins"
  },
  "pt-BR": {
    "hint": "Escolha uma pasta de plugin no aplicativo para desktop",
    "add": "Adicionar plugin",
    "reset": "Redefinir plugins",
    "account": "Adicionar conta",
    "accountManage": "Gerenciamento de contas",
    "modelManage": "Gerenciamento de modelos",
    "unsupported": "O runtime de plugins não é suportado neste sistema operacional",
    "uninitialized": "É necessário inicializar o runtime de plugins primeiro",
    "start": "Inicializar plugins"
  },
  "ru-RU": {
    "hint": "Выберите папку плагина в настольном приложении",
    "add": "Добавить плагин",
    "reset": "Вернуть состояние до инициализации",
    "account": "Добавить аккаунт",
    "accountManage": "Управление аккаунтами",
    "modelManage": "Управление моделями",
    "unsupported": "Среда плагинов не поддерживается в этой системе",
    "uninitialized": "Сначала инициализируйте среду плагинов",
    "start": "Инициализировать плагины"
  }
};
  const cases = [
    ...Object.keys(copy).map((locale) => ({ locale, runtime: "ready", platform: "web" })),
    { locale: "ru-RU", runtime: "ready", platform: "desktop-host" },
    { locale: "zh-CN", runtime: "ready", platform: "desktop-bridge" },
    { locale: "zh-CN", runtime: "unsupported", platform: "web" },
    { locale: "en-US", runtime: "uninitialized", platform: "web" },
  ];
  const rows = [];
  for (const info of cases) {
    const text = copy[info.locale];
    const session = await open(info);
    const { page, ax, close } = session;
    try {
      await page.waitForFunction((locale) => document.documentElement.lang === locale, info.locale);
      const add = page.getByRole("button", { name: text.add, exact: true });
      const reset = page.getByRole("button", { name: text.reset, exact: true });
      const hint = page.getByText(text.hint, { exact: true });
      const account = page.getByRole("button", { name: text.account, exact: true });
      const accountManage = page.getByRole("button", { name: text.accountManage, exact: true });
      const modelManage = page.getByRole("button", { name: text.modelManage, exact: true });
      await add.waitFor();
      await reset.waitFor();
      let ready = info.runtime === "ready";
      if (ready) {
        await account.waitFor();
        await accountManage.waitFor();
        await modelManage.waitFor();
        for (const control of [add, reset, account, accountManage, modelManage]) {
          assert.equal(await control.isEnabled(), true, "Keep the existing action enabled");
          const rect = await control.boundingBox();
          assert.ok(rect && rect.x >= 0 && rect.width >= 12 && rect.x + rect.width <= 821,
            "Keep the original control visible at the supported narrow width");
        }
      } else {
        await page.getByText(text[info.runtime], { exact: true }).waitFor();
        assert.equal(await add.isEnabled(), false);
        assert.equal(await reset.isEnabled(), true);
        for (const control of [account, accountManage, modelManage]) assert.equal(await control.count(), 0);
        const initialize = page.getByRole("button", { name: text.start, exact: true });
        if (info.runtime === "unsupported") assert.equal(await initialize.count(), 0);
        else assert.equal(await initialize.isEnabled(), true);
      }
      const show = mode === "candidate" && ready && info.platform === "web";
      const a = await ax(text.add);
      assert.equal(a.role?.value, "button");
      assert.equal(a.name?.value, text.add, "Keep the original accessible name");
      assert.equal(a.description?.value ?? "", show ? text.hint : "", "Associate the notice without renaming the button");
      let noticeDistance = null;
      if (show) {
        await hint.waitFor();
        assert.equal(await hint.count(), 1);
        assert.equal(await hint.evaluate((el) => el.closest("main") !== null), true);
        const target = await add.boundingBox(), note = await hint.boundingBox();
        assert.ok(target && note);
        noticeDistance = note.y - (target.y + target.height);
        assert.ok(noticeDistance >= 0 && noticeDistance <= 115,
          "The visible notice must sit just below the toolbar before the user tries the button");
        assert.ok(note.width > 0 && note.height > 0 && note.x >= 0 && note.x + note.width <= 821 && note.y + note.height < 558,
          "Full notice stays in view at 820 by 558");
        assert.equal(await hint.evaluate((el) => el.scrollWidth <= el.clientWidth), true, "No horizontal notice clipping");
      } else {
        assert.equal(await hint.count(), 0, "Do not show a Web/ready message for other states");
      }
      assert.equal(await page.getByRole("dialog").count(), 0);
      const nativeAttempts = await page.evaluate(() => globalThis.__r57NativeAttempts ?? 0);
      assert.equal(nativeAttempts, 0, "A simulated native marker must not cause an invocation");
      rows.push({ ...info, notice: show, accessibleDescription: show, controlsRetained: true,
        noticeDistance, nativeAttempts });
    } finally { await close(); }
  }
  assert.equal(rows.length, 8);
  return { passed: true, rows, controlsActivated: 0 };
}
