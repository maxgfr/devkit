import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import config from "../wxt.config";

// Chrome Web Store limits: the store rejects an upload that breaks them.
describe("manifest", () => {
  const manifest = config.manifest as {
    name: string;
    description: string;
    permissions: string[];
    optional_permissions: string[];
    host_permissions?: string[];
    optional_host_permissions?: string[];
    web_accessible_resources?: { resources: string[]; matches: string[] }[];
  };
  it("fits the store's length limits", () => {
    expect(manifest.name.length).toBeLessThanOrEqual(75);
    expect(manifest.description.length).toBeLessThanOrEqual(132);
  });
  it("asks only for the install-time permissions the store listing justifies", () => {
    expect(manifest.permissions.sort()).toEqual(
      ["activeTab", "contextMenus", "debugger", "declarativeNetRequest", "scripting", "sidePanel", "storage"].sort(),
    );
  });
  it("keeps the rest optional, asked on first use", () => {
    expect(manifest.optional_permissions.sort()).toEqual(
      ["browsingData", "contentSettings", "cookies", "webNavigation", "webRequest"].sort(),
    );
  });
  it("asks for all sites at install, with no optional host access", () => {
    expect(manifest.host_permissions).toEqual(["<all_urls>"]);
    expect(manifest.optional_host_permissions).toBeUndefined();
  });
  it("exposes only the data page viewer's AI page to web pages", () => {
    expect(manifest.web_accessible_resources).toEqual([{ resources: ["data-ai.html"], matches: ["<all_urls>"] }]);
  });

  it("keeps <all_urls> in the generated manifest and drops the sites it covers", async () => {
    const hooks = config.hooks as Record<string, (wxt: unknown, manifest: { host_permissions?: string[] }) => unknown>;
    const hook = hooks["build:manifestGenerated"]!;
    const generated = { host_permissions: ["<all_urls>", "https://github.com/*", "<all_urls>", "https://gitlab.com/*"] };
    await hook({}, generated);
    expect(generated.host_permissions).toEqual(["<all_urls>"]);
  });

  it("builds unminified, so the store reviews readable code", async () => {
    const vite = config.vite as (env: unknown) => Promise<{ build?: { minify?: unknown } }> | { build?: { minify?: unknown } };
    expect((await vite({ mode: "production", command: "build" })).build?.minify).toBe(false);
  });

  it("declares the data page viewer's gate as a static content script", () => {
    const source = readFileSync(join(__dirname, "../src/entrypoints/json-viewer.content.ts"), "utf8");
    expect(source).toMatch(/matches:\s*\["<all_urls>"\]/);
    expect(source).not.toMatch(/registration:\s*"runtime"/);
  });
});
