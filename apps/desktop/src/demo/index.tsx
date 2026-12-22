import { initializeI18n, setLocalePreference } from "../i18n/store";
import { installDemoApi } from "./api";

installDemoApi();

const params = new URLSearchParams(window.location.search);
const locale = params.get("locale") === "en-US" ? "en-US" : "zh-CN";
const theme = params.get("theme") === "default-light" ? "default-light" : "default-dark";

document.documentElement.dataset.platform = "macos";
initializeI18n();
setLocalePreference(locale);
document.documentElement.dataset.themePreference = theme;

void import("../index");
