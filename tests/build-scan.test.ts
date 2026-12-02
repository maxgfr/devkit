import { describe, expect, it } from "vitest";
import { judge, scanSource } from "../scripts/scan-build.ts";

const failures = (text: string, file = "chunks/app.js") => scanSource(file, text).filter((f) => f.severity === "fail");
const rules = (text: string, file = "chunks/app.js") => scanSource(file, text).map((f) => f.rule);
/** Template literal source written with `#{` for `${`. */
const tpl = (s: string) => s.replace(/#\{/g, "${");

describe("build scan", () => {
  it("flags the javascript: URL the store rejected in minified axe-core", () => {
    const found = failures("var a=1;\nt=`java`+p+`:`,n.style.display=`none`");
    expect(found.map((f) => f.rule)).toEqual(["java-concat"]);
    expect(found[0]).toMatchObject({ line: 2, column: 3 });
    expect(found[0]!.context).toContain("`java`+p");
    expect(rules(`var JS = 'java' + SCRIPT + ':';`)).toContain("java-concat");
    expect(rules(`u = prefix + "script:"`)).toContain("java-concat");
  });

  it("flags javascript: URLs built with templates, splits anywhere and escapes", () => {
    // Templates: `java${p}:`, `java${…}` then ":" (`#{` stands for `${` in these strings).
    expect(rules(tpl("t = `java#{p}:`;"))).toEqual(["java-concat"]);
    expect(rules(tpl("t = `java#{x.y}` + ':';"))).toEqual(["java-concat"]);
    expect(rules(tpl("t = `JAVA#{p}:void(0)`;"))).toEqual(["java-concat"]);
    expect(rules(tpl("t = `jav#{''}ascript:`;"))).toEqual(["java-concat"]);
    // Concatenations split anywhere, variables between allowed.
    expect(rules(`u = 'jav' + 'ascript:';`)).toEqual(["java-concat"]);
    expect(rules(`u = "j" + "ava" + "Script" + ":alert(1)";`)).toEqual(["java-concat"]);
    expect(rules(`u = 'jav' + sep + "ascript:" + code;`)).toEqual(["java-concat"]);
    expect(rules(`u = "javasc" + a.b + 'ript:';`)).toEqual(["java-concat"]);
    // Escapes inside one literal.
    expect(rules(String.raw`u = "java\x73cript:" + code;`)).toEqual(["java-concat"]);
    expect(rules(String.raw`u = '\x6aavascript:';`)).toEqual(["java-concat"]);
    // Reported once even when a pattern rule also matches.
    expect(rules(`var JS = 'java' + SCRIPT + ':';`)).toEqual(["java-concat"]);
  });

  it("leaves javascript: in one plain literal or unrelated templates alone", () => {
    const code = [
      `if (url.protocol === "javascript:") return;`,
      tpl("const msg = `blocked a javascript: URL in #{where}`;"),
      `const warn = "React has blocked a javascript: URL as a security precaution." + hint;`,
      tpl("const a = `java #{version}`;"),
      `const s = "Java" + " " + "Script";`,
      tpl("const t = `#{a}:#{b}`;"),
    ].join("\n");
    expect(failures(code)).toEqual([]);
  });

  it("flags ActiveXObject, a written script tag and a script tag built from pieces", () => {
    expect(rules(`activeXDocument = new ActiveXObject("htmlfile");`)).toEqual(["activex"]);
    expect(rules(`doc.write("<script>document.F=Object</script>")`)).toContain("write-script");
    expect(rules(`var s = "script"; var tag = "<" + s + ">" + content;`)).toContain("script-tag-concat");
    expect(rules(`var p=\`script\`,f=function(e){return\`<\`+p+\`>\`+e+\`</\`+p+\`>\`}`)).toEqual([
      "script-tag-concat",
      "script-tag-concat",
    ]);
    expect(rules(`html = "<" + "script" + ">"`)).toContain("script-tag-concat");
  });

  it("flags obfuscator output", () => {
    expect(rules("var _0x1a2b = ['log']; console[_0x1a2b[0]]('x');")).toContain("obfuscator-identifier");
    expect(rules(`eval(atob("YWxlcnQoMSk="))`)).toContain("eval-decoded");
    expect(rules(`Function(decodeURIComponent("%61"))()`)).toContain("eval-decoded");
    expect(rules(`var s = "${"\\x61".repeat(12)}";`)).toContain("hex-escape-run");
    expect(rules(`var s = "${"\\u0061".repeat(48)}";`)).toContain("unicode-escape-run");
    expect(rules("String.fromCharCode(104, 101, 108, 108, 111, 32, 119, 111, 114, 108)")).toContain("fromcharcode-list");
  });

  it("flags remote code", () => {
    expect(rules(`import("https://cdn.example.com/x.js")`)).toContain("remote-code");
    expect(rules(`importScripts("http://example.com/w.js")`)).toContain("remote-code");
    expect(rules(`<script src="https://cdn.example.com/x.js"></script>`, "popup.html")).toContain("remote-code");
    expect(rules(`<script type="module" src="/chunks/popup.js"></script>`, "popup.html")).toEqual([]);
  });

  it("flags an unpatched axe-core and a minified background", () => {
    expect(rules("var _NullProtoObject = function NullProtoObject() {}", "axe-audit.js")).toContain("axe-unpatched");
    expect(rules("var _NullProtoObject = 1", "chunks/other.js")).toEqual([]);
    expect(rules(`${"a".repeat(5000)}\n`, "background.js")).toContain("minified");
    expect(rules("const a = 1;\nconst b = 2;\n", "background.js")).toEqual([]);
  });

  it("leaves ordinary code alone", () => {
    const code = [
      `if (url.protocol === 'javascript:') return null;`,
      // React's check for javascript: URLs.
      String.raw`var isJavaScriptProtocol = /^[\u0000-\u001F ]*j[\r\n\t]*a[\r\n\t]*v[\r\n\t]*a[\r\n\t]*s[\r\n\t]*c[\r\n\t]*r[\r\n\t]*i[\r\n\t]*p[\r\n\t]*t[\r\n\t]*\:/i;`,
      `const el = document.createElement("script"); el.textContent = "x";`,
      `const label = "<" + tag + ">";`,
      `const html = "<b>" + name + "</b>";`,
      `const s = String.fromCharCode(code);`,
      `const t = setTimeout(() => done(), 100);`,
      `notes.push("find what calls eval() or new Function() and replace it");`,
    ].join("\n");
    expect(failures(code)).toEqual([]);
    expect(rules(code)).toEqual([]);
  });

  it("counts dynamic code against the allowlist", () => {
    const findings = [
      ...scanSource("a.js", `new Function("def", "return " + code)(def); try { new Function(""); } catch {}`),
      ...scanSource("b.js", `setTimeout("tick()", 10); local = Function('return this')(); const F = Function;\nconst x = atob(s);`),
    ];
    expect(findings.map((f) => f.rule).sort()).toEqual(
      ["atob", "function-alias", "function-string", "new-function", "new-function", "string-timer"].sort(),
    );
    const verdict = judge(findings, {
      "new-function": { max: 3, why: "" },
      "function-string": { max: 1, why: "" },
      "function-alias": { max: 1, why: "" },
    });
    expect(verdict.failures).toEqual([]);
    expect(verdict.over).toEqual([{ rule: "string-timer", count: 1, max: 0 }]);
    expect(verdict.under).toEqual([{ rule: "new-function", count: 2, max: 3 }]);
    expect(verdict.counts.atob).toBe(1);
  });
});
