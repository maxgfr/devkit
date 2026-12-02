import { describe, expect, it } from "vitest";
import { extractFence } from "../src/lib/ai/answer";

describe("extractFence", () => {
  const answer = [
    "Here is the query:",
    "",
    "```text",
    "not this",
    "```",
    "",
    "```jsonpath",
    "$.items[?@.price > 10].name",
    "```",
    "",
    "```jq",
    ".items[] | select(.ok)",
    "```",
  ].join("\n");

  it("returns the first block in one of the languages", () => {
    expect(extractFence(answer, ["jq"])).toBe(".items[] | select(.ok)");
    expect(extractFence(answer, ["jq", "jsonpath"])).toBe("$.items[?@.price > 10].name");
    expect(extractFence(answer, ["JSONPath"])).toBe("$.items[?@.price > 10].name");
  });

  it("falls back to the first block with *, else null", () => {
    expect(extractFence(answer, ["python"])).toBeNull();
    expect(extractFence(answer, ["python", "*"])).toBe("not this");
    expect(extractFence("no code here", ["*"])).toBeNull();
  });

  it("reads the language from the info string's first word", () => {
    expect(extractFence("```ts title=a.ts\nconst a = 1;\n```", ["ts"])).toBe("const a = 1;");
  });

  it("keeps multi-line bodies, tildes, longer fences and an unclosed last block", () => {
    expect(extractFence('~~~json\n{\n  "a": 1\n}\n~~~', ["json"])).toBe('{\n  "a": 1\n}');
    expect(extractFence("````md\n```js\nx\n```\n````", ["md"])).toBe("```js\nx\n```");
    expect(extractFence("```sql\nselect 1;\n", ["sql"])).toBe("select 1;\n");
    expect(extractFence("```\nplain\n```", ["*"])).toBe("plain");
  });

  it("handles CRLF answers", () => {
    expect(extractFence("```jq\r\n.a\r\n```\r\n", ["jq"])).toBe(".a");
  });
});
