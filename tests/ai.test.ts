import { describe, expect, it } from "vitest";
import { catalogInfo, estimateCost, formatUsd } from "../src/lib/ai/catalog";
import { contextBudget, renderContext } from "../src/lib/ai/context";
import { AI_ACTIONS } from "../src/lib/ai/prompts";

describe("AI context", () => {
  it("cuts the page text to the budget and keeps the other sections", () => {
    const text = "word ".repeat(20_000);
    const out = renderContext(
      {
        url: "https://ex.com",
        title: "Ex",
        page: { title: "Ex", text, readable: true },
        tech: [{ name: "Next.js", category: "Framework", evidence: "window.next" }],
      },
      ["text", "tech"],
      10_000,
    );
    expect(out.length).toBeLessThan(10_500);
    expect(out).toContain("Next.js (Framework)");
    expect(out).toContain("more characters cut");
  });
  it("leaves out parts that were not asked for", () => {
    const out = renderContext({ url: "u", title: "t", selection: "secret" }, ["text"]);
    expect(out).not.toContain("secret");
  });
  it("masks keys, tokens and credentials in every part before they reach the provider", () => {
    // Assembled at runtime so the repository never holds a string secret scanners would take for a real key.
    const key = ["sk", "live", "51DevkitUnitFake9Qw3Er7Ty2Ui8Op4As"].join("_");
    const session = "s3ss10nValueOfTheUser";
    const out = renderContext(
      {
        url: `https://ex.com/cb?code=oauthCode123&access_token=${session}`,
        title: "Ex",
        headers: { server: "nginx", "x-auth-token": session },
        // Cut to 4 stack lines and 160 characters of URL: nothing of the key may stay before the cut.
        errors: [{ kind: "error", message: `Charge failed with ${key}`, stack: `Error\n at ${key}`, time: 0, count: 1 }],
        meta: {
          lang: "en",
          charset: "UTF-8",
          doctype: "html",
          meta: [{ key: "config", value: `${"x".repeat(280)} ${key}` }],
          links: [],
          headings: [],
          stats: { elements: 1, domDepth: 1, scripts: 0, stylesheets: 0, images: 0, htmlBytes: 10 },
        } as never,
        page: { title: "Ex", text: `Your key: ${key}\npassword: hunter2-hunter2`, readable: false },
      },
      ["headers", "errors", "meta", "text"],
    );
    for (const secret of [key, session, "oauthCode123", "hunter2-hunter2", key.slice(0, 12)]) expect(out).not.toContain(secret);
    expect(out).toContain("server: nginx");
    expect(out).toContain("Charge failed with");
  });
  it("sizes the budget from the context window", () => {
    expect(contextBudget(200_000, 64_000)).toBe(400_000);
    expect(contextBudget(8_192, 4_096)).toBe(Math.max(8_000, (8_192 - 2730 - 2_000) * 4));
    expect(contextBudget(undefined, undefined)).toBeGreaterThan(8_000);
  });
  it("every action sends at least one part", () => {
    for (const a of AI_ACTIONS) expect(a.parts.length).toBeGreaterThan(0);
  });
});

describe("catalog helpers", () => {
  const models = [
    {
      id: "claude-sonnet-5",
      name: "Claude Sonnet 5",
      provider: "anthropic",
      context_length: 1_000_000,
      output_limit: 64_000,
      cost: { input: 3, output: 15 },
      modalities: { input: ["text", "image"], output: ["text"] },
      capabilities: { reasoning: true, tool_call: true },
    },
  ] as never;
  it("maps llm-models entries to llm-connect catalog info", () => {
    expect(catalogInfo(models, "anthropic", "claude-sonnet-5")).toMatchObject({
      contextWindow: 1_000_000,
      maxOutput: 64_000,
      cost: { input: 3, output: 15 },
    });
    expect(catalogInfo(models, undefined, "claude-sonnet.5")?.name).toBe("Claude Sonnet 5");
    expect(catalogInfo(models, "openai", "gpt-x")).toBeUndefined();
  });
  it("estimates cost per million tokens", () => {
    expect(estimateCost({ input: 3, output: 15 }, 100_000, 2_000)).toBeCloseTo(0.33);
    expect(formatUsd(null)).toBe("unknown");
    expect(formatUsd(0.004)).toBe("<$0.01");
  });
});
