// Request → command line / code, from a HAR entry (what chrome.devtools.network hands out).

export interface HarHeader {
  name: string;
  value: string;
}

export interface HarRequestLike {
  method: string;
  url: string;
  headers: HarHeader[];
  postData?: { mimeType?: string; text?: string };
}

const SKIP = new Set(["content-length", "host", "connection", "accept-encoding"]);
const keep = (h: HarHeader) => !h.name.startsWith(":") && !SKIP.has(h.name.toLowerCase());

const sh = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export function toCurl(req: HarRequestLike): string {
  // curl expands [1-3] and {a,b} in a URL, quoted or not: escaped, they are sent as they are.
  const parts = [`curl ${sh(req.url.replace(/[[\]{}]/g, "\\$&"))}`];
  const method = req.method.toUpperCase();
  // curl sends POST with a body and GET without one, unless told otherwise; -X HEAD would wait for a body.
  if (method === "HEAD" && !req.postData?.text) parts.push("--head");
  else if (method !== (req.postData?.text ? "POST" : "GET")) parts.push(`-X ${req.method}`);
  // "Name:" removes the header, "Name;" sends it empty.
  for (const h of req.headers.filter(keep)) parts.push(`-H ${sh(h.value ? `${h.name}: ${h.value}` : `${h.name};`)}`);
  if (req.postData?.text) parts.push(`--data-raw ${sh(req.postData.text)}`);
  if (req.headers.some((h) => h.name.toLowerCase() === "accept-encoding")) parts.push("--compressed");
  return parts.join(" \\\n  ");
}

export function toFetch(req: HarRequestLike): string {
  const headers = Object.fromEntries(req.headers.filter(keep).map((h) => [h.name, h.value]));
  const init: Record<string, unknown> = { method: req.method, headers };
  if (req.postData?.text) init.body = req.postData.text;
  return `await fetch(${JSON.stringify(req.url)}, ${JSON.stringify(init, null, 2)});`;
}

export function toHttpie(req: HarRequestLike): string {
  const parts = [`http ${req.method} ${sh(req.url)}`];
  for (const h of req.headers.filter(keep)) parts.push(sh(h.value ? `${h.name}:${h.value}` : `${h.name};`));
  const cmd = parts.join(" \\\n  ");
  return req.postData?.text ? `printf %s ${sh(req.postData.text)} | ${cmd}` : cmd;
}

export function toPython(req: HarRequestLike): string {
  const headers = Object.fromEntries(req.headers.filter(keep).map((h) => [h.name, h.value]));
  const lines = ["import requests", "", `headers = ${JSON.stringify(headers, null, 4)}`];
  const text = req.postData?.text;
  // requests encodes a str body as Latin-1: anything else fails or arrives changed.
  const data = text ? `, data=${JSON.stringify(text)}${/^[\t\n\r\x20-\x7e]*$/.test(text) ? "" : '.encode("utf-8")'}` : "";
  lines.push(
    `response = requests.request(${JSON.stringify(req.method)}, ${JSON.stringify(req.url)}, headers=headers${data})`,
    "print(response.status_code, response.text[:500])",
  );
  return lines.join("\n");
}

export const EXPORTERS = { curl: toCurl, fetch: toFetch, httpie: toHttpie, python: toPython } as const;
export type ExportFormat = keyof typeof EXPORTERS;
