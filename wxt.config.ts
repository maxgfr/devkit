import { defineConfig } from "wxt";

// Permissions: access to all sites is asked at install, since the data page viewer formats data
// documents on every site and most tools read the page in the tab. `debugger` and
// `declarativeNetRequest` cannot be optional in Chrome, so they stay required; the other API
// permissions are requested by `ensurePermission()` the first time a feature needs them.
export default defineConfig({
  srcDir: "src",
  modules: ["@wxt-dev/module-react"],
  // Shipped unminified, in every entrypoint build (pages, background, content and unlisted scripts):
  // the Chrome Web Store reviews readable code, and minifying bundled libraries turns harmless
  // fallbacks into patterns that look obfuscated. `pnpm scan:build` checks the output.
  vite: () => ({ build: { minify: false } }),
  hooks: {
    // WXT turns the matches of content scripts into host_permissions. "<all_urls>" stays (it is asked at
    // install); github.com and gitlab.com, the matches of the runtime-registered Dependencies box, are
    // covered by it, so drop them, and list each pattern once.
    "build:manifestGenerated": (_wxt, manifest) => {
      const covered = new Set(["https://github.com/*", "https://gitlab.com/*"]);
      manifest.host_permissions = [...new Set<string>(manifest.host_permissions ?? [])].filter((p) => !covered.has(p));
      if (!manifest.host_permissions.length) delete manifest.host_permissions;
    },
  },
  manifest: {
    name: "devkit",
    description:
      "Dev toolbox: clear a site's cache and data, inspect the page, rewrite requests, utilities, and AI analysis with your own model.",
    minimum_chrome_version: "116",
    content_security_policy: { extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'" },
    permissions: ["activeTab", "scripting", "storage", "sidePanel", "contextMenus", "declarativeNetRequest", "debugger"],
    optional_permissions: ["browsingData", "cookies", "contentSettings", "webRequest", "webNavigation"],
    host_permissions: ["<all_urls>"],
    // The data page viewer's AI tools page (data-ai.html), opened from the data documents it formats.
    web_accessible_resources: [{ resources: ["data-ai.html"], matches: ["<all_urls>"] }],
    action: { default_title: "devkit" },
    commands: {
      _execute_action: {
        suggested_key: { default: "Alt+Shift+D" },
        description: "Open the devkit command palette",
      },
      "open-side-panel": {
        suggested_key: { default: "Alt+Shift+S" },
        description: "Open the devkit side panel",
      },
      "fresh-start": {
        suggested_key: { default: "Alt+Shift+X" },
        description: "Clear this site's data and hard reload",
      },
      "hard-reload": {
        description: "Reload the page without cache",
      },
    },
  },
});
