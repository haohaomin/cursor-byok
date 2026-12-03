import { defineProviderPlugin } from "cursor-byok:plugin";
import { checkInAction } from "./checkin.ts";
import { codeBuddyOAuth } from "./oauth.ts";
import { codeBuddyProvider } from "./provider.ts";
import { presentAccount, refreshAccount } from "./resources.ts";
import { RESOURCE_TYPE } from "./constants.ts";
import { credentialImport } from "./import.ts";
import { prepareAccount } from "./credentials.ts";

export default defineProviderPlugin({
  providers: [codeBuddyProvider],
  resources: [{
    type: RESOURCE_TYPE,
    displayName: { "en-US": "CodeBuddy CN accounts", "zh-CN": "CodeBuddy CN 账号" },
    add: [codeBuddyOAuth],
    import: credentialImport,
    export: { enabled: true },
    present: presentAccount,
    actions: [checkInAction],
    prepare: prepareAccount,
    refresh: refreshAccount,
  }],
});
