import { describe, it, expect } from "vitest";
import { batches, parseFindings } from "../src/lib/ai/review";
import { overrideFor, forges } from "../src/lib/forge";
import {
  loadRepoDeps,
  packageLinks,
  parseRepoUrl,
  repoFileUrl,
  listedFiles,
  parseManifest,
  manifestCandidates,
} from "../src/lib/repo-deps";
import { classify, readReview, pathMatch, compareManifest } from "../src/lib/review";

describe("forge adapters", () => {
  it("selects only the requested domain", () => {
    expect(overrideFor("lab.test:8080 gitlab\ngit.test", "lab.test:8080")).toBe("gitlab");
    expect(overrideFor("git.test", "git.test")).toBe("off");
    expect(overrideFor("git.test", "othergit.test")).toBeUndefined();
    expect(forges.gitlab.review.test("/foo/teams/web/-/merge_requests/12/diffs")).toBe(true);
    expect(forges.github.review.test("/org/project/pull/42/changes")).toBe(true);
  });
  it("keeps the installation prefix and ref on GitLab", () => {
    const loc = parseRepoUrl("https://lab.test/git/acme/dev/shop/-/tree/feat/ui/src", {
      host: "gitlab",
      project: "acme/dev/shop",
      ref: "feat/ui",
    })!;
    expect(repoFileUrl(loc, "src/go.mod", "raw")).toBe("https://lab.test/git/acme/dev/shop/-/raw/feat/ui/src/go.mod");
  });
  it.each(["forgejo", "gitea"] as const)("reads %s trees on custom hosts", (host) => {
    const loc = parseRepoUrl("https://code.test/a/b/src/branch/fix/parser/lib", { host, ref: "fix/parser" })!;
    expect(
      listedFiles(loc, ["/a/b/src/branch/fix/parser/lib/Cargo.toml", "https://elsewhere.test/a/b/src/branch/fix/parser/lib/package.json"]),
    ).toEqual(["Cargo.toml"]);
    expect(repoFileUrl(loc, "lib/Cargo.toml", "raw")).toBe("https://code.test/a/b/raw/branch/fix/parser/lib/Cargo.toml");
    expect(parseRepoUrl("https://codeberg.org/a/b/src/tag/v2/lib")).toMatchObject({
      host: "forgejo",
      refKind: "tag",
      ref: "v2",
      dir: "lib",
    });
  });
  it("reads Maven, Gradle and NuGet without evaluating a build", () => {
    expect(
      parseManifest(
        "pom.xml",
        "<project><dependencies><dependency><groupId>com.test</groupId><artifactId>demo</artifactId><version>1</version><scope>test</scope></dependency></dependencies></project>",
      ).deps,
    ).toMatchObject([{ name: "com.test:demo", version: "1", kind: "dev" }]);
    expect(
      parseManifest("build.gradle.kts", 'implementation("com.test:demo:1.0")\ntestImplementation("a:b:2")\n// api("ignore:me:5")').deps,
    ).toMatchObject([
      { name: "com.test:demo", version: "1.0" },
      { name: "a:b", kind: "dev" },
    ]);
    expect(manifestCandidates(["App.csproj", "main.cs"])).toEqual(["App.csproj"]);
    expect(parseManifest("App.csproj", '<Project><PackageReference Include="Example" Version="3.0" /></Project>').deps).toMatchObject([
      { name: "Example", version: "3.0" },
    ]);
  });
});
function page(html: string) {
  const root = document.createElement("main");
  root.innerHTML = html;
  return root;
}
const file = (path: string, text: string) =>
  `<div class="js-file" data-path="${path}"><table><tr><td data-line-number="5"></td><td class="blob-code blob-code-addition">${text}</td></tr></table></div>`;
describe("local review", () => {
  it.each(["split", "unified"])("reads GitHub React %s diffs with exact anchors and context only once", (mode) => {
    const cell = (id: string, marker: string, code: string) =>
      `<td class="diff-text-cell" data-line-anchor="diff-abc${id}"><code><span class="diff-text-marker">${marker}</span><div class="diff-text-inner">${code}</div></code></td>`;
    const old = cell("L17", "-", "old");
    const added = cell("R20", "+", "<span>export</span> const x = 1");
    const root = page(`<div role="region" aria-labelledby="heading-abc">
      <h3 id="heading-abc"><a href="#diff-abc"><code>\u200esrc/app.ts\u200e</code></a></h3>
      <table data-diff-anchor="diff-abc" aria-label="Diff for: src/app.ts (showing 0-500 of 3846 items)">
        <tr class="diff-line-row">${mode === "split" ? cell("L16", "", "context") : ""}${cell("R19", "", "context")}</tr>
        <tr class="diff-line-row">${old}${mode === "split" ? "" : '</tr><tr class="diff-line-row">'}${added}</tr>
      </table></div>`);
    const files = readReview("github", root);
    expect(files).toHaveLength(1);
    expect(files[0]?.node).toBe(root.firstElementChild);
    expect(files[0]).toMatchObject({
      path: "src/app.ts",
      added: 1,
      removed: 1,
      partial: true,
      hints: [{ line: "R20" }, { label: "No matching test detected" }],
    });
    expect(files[0]?.hunks.flatMap((h) => h.lines)).toEqual([
      { id: "R19", change: " ", text: "context" },
      { id: "L17", change: "-", text: "old" },
      { id: "R20", change: "+", text: "export const x = 1" },
    ]);
    root.querySelector("table")!.remove();
    expect(readReview("github", root)).toMatchObject([{ path: "src/app.ts", partial: true, added: 0, removed: 0 }]);
  });
  it("recognizes compact signed-in GitHub diffs without relying on CSS module names", () => {
    const root = page(`<div role="region" aria-labelledby="heading-abc">
      <table data-diff-anchor="diff-abc" aria-label="Diff for: dist/playwright.mjs">
        <tr class="diffLineRow__abc">
          <td data-line-number="1879">1879</td>
          <td data-line-anchor="diff-abcL1879" data-line-number="1879"><code data-diff-type="deletion"><span data-diff-text-marker>-</span><div data-diff-text-inner>old</div></code></td>
          <td data-line-number="1879">1879</td>
          <td data-line-anchor="diff-abcR1879" data-line-number="1879"><code data-diff-type="addition"><span data-diff-text-marker></span><div data-diff-text-inner><span>new</span></div></code></td>
        </tr>
      </table></div>`);
    const [file] = readReview("github", root);
    expect(file).toMatchObject({ added: 1, removed: 1, partial: false });
    expect(file?.hunks[0]?.lines).toEqual([
      { id: "L1879", change: "-", text: "old" },
      { id: "R1879", change: "+", text: "new" },
    ]);
  });
  it("sorts contracts before tests, links related files and preserves discussion flags", () => {
    const files = readReview(
      "github",
      page(
        file("tests/cart.test.ts", "assert()") +
          file("src/cart.ts", "export const x=1") +
          file("schema.sql", "<span class='review-thread'></span>"),
      ),
    );
    expect(files.map((f) => f.path)).toEqual(["schema.sql", "src/cart.ts", "tests/cart.test.ts"]);
    expect(files[0]?.discussion).toBe(true);
    expect(files[1]?.hints).toMatchObject([{ line: "R5" }, { target: "tests/cart.test.ts" }]);
    expect(classify("lib/cart_test.go")).toBe("Tests");
    expect(classify("pnpm-lock.yaml")).toBe("Lockfiles");
    expect(pathMatch("apps/web/index.ts", "test, apps/*/*.ts")).toBe(true);
  });
  it("handles GitLab rapid diffs and Forgejo old-side lines", () => {
    const gl = page(
      `<diff-file data-file-data='{"new_path":"a.ts"}'><table><tr><td><a data-line-number="7"></a></td><td class="rd-line-content" data-change="removed"><pre class="rd-line-text">old</pre></td></tr></table></diff-file>`,
    );
    expect(readReview("gitlab", gl)[0]).toMatchObject({ path: "a.ts", removed: 1, hunks: [{ lines: [{ id: "L7", text: "old" }] }] });
    const tea = page(
      '<div class="diff-file-box" data-new-filename="foo.go"><table><tr data-line-type="del"><td data-line-num="8"></td><td class="lines-code">old</td></tr></table></div>',
    );
    expect(readReview("forgejo", tea)[0]).toMatchObject({ path: "foo.go", removed: 1 });
  });
  it("reverses changed lines only against matching head content", () => {
    const [f] = readReview("github", page(file("package.json", "")));
    f!.hunks = [
      {
        lines: [
          { id: "L3", change: "-", text: '"vue":"2.1"' },
          { id: "R3", change: "+", text: '"vue":"3.1"' },
        ],
      },
    ];
    expect(compareManifest(f!, '{\n"dependencies":{\n"vue":"3.1"\n}}')).toEqual([
      { name: "vue", before: "2.1", after: "3.1", major: true },
    ]);
    expect(compareManifest(f!, "{}")).toBeNull();
  });
  it("masks credentials, splits chunks and rejects ungrounded model references", () => {
    const files = readReview(
      "github",
      page(file("app.ts", 'const password = "example-unmasked-value"') + file("next.ts", "export const other=true")),
    );
    const parts = batches(files, 60);
    expect(parts.length).toBe(2);
    expect(parts[0]?.text).not.toContain("example-unmasked-value");
    const row = { file: 0, line: "R5", priority: "info", title: "Test", detail: "Context" };
    expect(parseFindings(JSON.stringify([row, { ...row, line: "R6" }, { ...row, file: 1 }]), parts[0]!)).toEqual({
      results: [row],
      invalid: 2,
    });
    expect(() => parseFindings("Oops", parts[0]!)).toThrow();
  });
});

describe("package destinations", () => {
  it.each([
    ["package.json", '{"dependencies":{"vue":"^3"}}', "https://www.npmjs.com/package/vue"],
    ["requirements.txt", "requests==2", "https://pypi.org/project/requests/"],
    ["Cargo.toml", '[dependencies]\nserde = "1"', "https://crates.io/crates/serde"],
    ["go.mod", "module demo\nrequire github.com/gin-gonic/gin v1.0.0", "https://pkg.go.dev/github.com/gin-gonic/gin"],
    ["composer.json", '{"require":{"laravel/framework":"^10"}}', "https://packagist.org/packages/laravel/framework"],
    ["Gemfile", 'gem "rails", "~> 8"', "https://rubygems.org/gems/rails"],
    [
      "build.gradle",
      'implementation "org.jetbrains.kotlin:kotlin-stdlib:2.1.0"',
      "https://central.sonatype.com/artifact/org.jetbrains.kotlin/kotlin-stdlib",
    ],
    [
      "App.csproj",
      '<Project><PackageReference Include="Newtonsoft.Json" Version="13"/></Project>',
      "https://www.nuget.org/packages/Newtonsoft.Json",
    ],
    ["pubspec.yaml", "dependencies:\n  flutter:\n    sdk: flutter\n  http: ^1.0.0", "https://pub.dev/packages/http"],
    ["mix.exs", '[{:phoenix, "~> 1.7"}]', "https://hex.pm/packages/phoenix"],
    [
      "Package.swift",
      '.package(url: "https://github.com/apple/swift-log.git", from: "1.0.0")',
      "https://swiftpackageindex.com/apple/swift-log",
    ],
    ["DESCRIPTION", "Depends: R (>= 4.0),\n  ggplot2 (>= 3.0)", "https://cran.r-project.org/package=ggplot2"],
  ])("%s links to the right registry", (file, body, dest) => {
    const pkg = parseManifest(file, body).deps[0]!;
    expect(packageLinks(pkg)[0]?.url).toBe(dest);
  });
  it("reads just the opened Codeberg manifest", async () => {
    const data = await loadRepoDeps(
      "https://codeberg.org/owner/repo/src/branch/main/api/requirements.txt",
      { site: "forgejo", project: null, ref: "main", links: [] },
      async (files) => {
        expect(files.map((f) => f.raw)).toEqual(["https://codeberg.org/owner/repo/raw/branch/main/api/requirements.txt"]);
        return [{ path: "api/requirements.txt", status: 200, text: "flask" }];
      },
    );
    expect(data?.manifests[0]?.deps[0]?.name).toBe("flask");
  });
});
