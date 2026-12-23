import { type Browser, browser } from "wxt/browser";
import { dedupeCookies, type ExportCookie } from "./cookies-export";

/**
 * `chrome.cookies.getAll`, plus the partitioned (CHIPS) cookies where Chrome can list them.
 * `partitionKey: {}` asks for every partition (Chrome 119+); older versions reject the property,
 * so the plain call alone is kept there. Chrome only returns cookies of hosts devkit can access.
 */
export async function readCookies(details: Browser.cookies.GetAllDetails): Promise<Browser.cookies.Cookie[]> {
  const plain = await browser.cookies.getAll(details);
  const partitioned = await browser.cookies.getAll({ ...details, partitionKey: {} }).catch(() => []);
  return dedupeCookies([...plain, ...partitioned]);
}

type Cookie = Browser.cookies.Cookie;

export function cookieUrl(c: Pick<Cookie, "secure" | "domain" | "path">) {
  return `http${c.secure ? "s" : ""}://${c.domain.replace(/^\./, "")}${c.path}`;
}

/** Writes one cookie. Rejects when Chrome refuses it (no access to the host, Secure over http, SameSite=None without Secure…). */
export async function writeCookie(c: Cookie | ExportCookie): Promise<void> {
  const set = await browser.cookies.set({
    url: cookieUrl(c),
    name: c.name,
    value: c.value,
    domain: c.hostOnly ? undefined : c.domain,
    path: c.path,
    secure: c.secure,
    httpOnly: c.httpOnly,
    sameSite: c.sameSite as Cookie["sameSite"],
    expirationDate: c.session ? undefined : c.expirationDate,
    storeId: c.storeId,
    // Only set for partitioned cookies, so Chrome versions without CHIPS support never see it.
    ...(c.partitionKey ? { partitionKey: c.partitionKey } : {}),
  });
  // Some refusals are not errors: Chrome answers null.
  if (!set) throw new Error(`Chrome refused the cookie ${c.name}`);
}

export interface CookieImport {
  written: number;
  /** Past their expiry date: writing them would delete the cookie of that name. */
  expired: number;
  /** Refused by Chrome, with its reason. */
  refused: { name: string; reason: string }[];
}

export async function importCookies(cookies: ExportCookie[], now = Date.now() / 1000): Promise<CookieImport> {
  const out: CookieImport = { written: 0, expired: 0, refused: [] };
  for (const c of cookies) {
    if (!c.session && c.expirationDate !== undefined && c.expirationDate <= now) {
      out.expired++;
      continue;
    }
    try {
      await writeCookie(c);
      out.written++;
    } catch (e) {
      out.refused.push({ name: c.name, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}
