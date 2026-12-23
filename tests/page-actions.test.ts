import { afterEach, describe, expect, it, vi } from "vitest";
import { fillForms } from "../src/lib/page/forms";
import { toggleCss } from "../src/lib/page/toggles";

afterEach(() => {
  document.head.innerHTML = "";
  document.body.innerHTML = "";
});

describe("fill forms", () => {
  const $ = (name: string) => document.querySelector(`[name="${name}"]`) as HTMLInputElement;
  const fill = (html: string) => {
    document.body.innerHTML = html;
    // happy-dom lays nothing out: every field counts as visible.
    for (const el of document.querySelectorAll("input, textarea")) Object.defineProperty(el, "offsetParent", { value: document.body });
    return fillForms();
  };

  it("reads field names as words", () => {
    const names = ["message", "hotel", "experience", "capacity", "company_name", "firstName", "phoneNumber", "zipcode", "age"];
    expect(fill(names.map((n) => `<input name="${n}">`).join(""))).toBe(names.length);
    for (const name of ["message", "hotel", "experience", "capacity"]) expect($(name).value, name).toMatch(/^Test \d+$/);
    expect($("company_name").value).toBe("Example Corp");
    expect($("firstName").value).toMatch(/^\p{L}+$/u);
    expect($("phoneNumber").value).toMatch(/^\+33 6 /);
    expect($("zipcode").value).toBe("75011");
    expect($("age").value).toBe("34");
  });

  it("ticks a box with a click, which frameworks listen to", () => {
    const clicked = vi.fn();
    document.addEventListener("click", clicked, { once: true });
    fill('<input type="checkbox" name="terms">');
    expect($("terms").checked).toBe(true);
    expect(clicked).toHaveBeenCalledTimes(1);
  });
});

describe("toggle CSS", () => {
  it("restores the sheets it turned off and no other", () => {
    document.head.innerHTML = "<style>a{color:red}</style><style>a{color:blue}</style>";
    const [light, dark] = Array.from(document.styleSheets) as [CSSStyleSheet, CSSStyleSheet];
    const adopted = new CSSStyleSheet();
    document.adoptedStyleSheets = [adopted];
    dark.disabled = true;
    const states = () => [light, dark, adopted].map((s) => Boolean(s.disabled));
    toggleCss();
    expect(states()).toEqual([true, true, true]);
    toggleCss();
    expect(states()).toEqual([false, true, false]);
    document.adoptedStyleSheets = [];
  });
});
