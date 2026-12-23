// Explains a 5-field cron expression (minute hour day-of-month month day-of-week) in English.

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const ALIASES: Record<string, string> = {
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
  "@monthly": "0 0 1 * *",
  "@weekly": "0 0 * * 0",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@hourly": "0 * * * *",
};

interface Field {
  name: string;
  min: number;
  max: number;
  names?: string[];
}
const FIELDS: Field[] = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "day of month", min: 1, max: 31 },
  { name: "month", min: 1, max: 12, names: MONTHS.map((m) => m.slice(0, 3).toLowerCase()) },
  { name: "day of week", min: 0, max: 7, names: DAYS.map((d) => d.slice(0, 3).toLowerCase()) },
];

/** Every value a field matches. */
export function expandField(expr: string, field: Field): number[] {
  const values = new Set<number>();
  const num = (s: string) => {
    const lower = s.toLowerCase();
    const idx = field.names?.indexOf(lower) ?? -1;
    // Digits only: Number() also reads "", "0x10" and "1e1".
    const n = idx >= 0 ? idx + (field.name === "month" ? 1 : 0) : /^\d+$/.test(s) ? Number(s) : Number.NaN;
    if (!Number.isInteger(n) || n < field.min || n > field.max)
      throw new Error(`"${s}" is out of range for ${field.name} (${field.min}–${field.max})`);
    return n;
  };
  for (const part of expr.split(",")) {
    const [range, stepStr, ...rest] = part.split("/");
    if (rest.length) throw new Error(`"${part}" has more than one step in ${field.name}`);
    const step = stepStr === undefined ? 1 : /^\d+$/.test(stepStr) ? Number(stepStr) : 0;
    if (step < 1) throw new Error(`Bad step "${stepStr}" in ${field.name}`);
    let lo: number;
    let hi: number;
    if (range === "*" || range === "?") [lo, hi] = [field.min, field.max];
    else if (range!.includes("-")) {
      const [a, b, ...more] = range!.split("-");
      if (more.length) throw new Error(`"${range}" is not a range in ${field.name}`);
      lo = num(a!);
      // Sunday is 0 and 7: at the end of a range (MON-SUN) it is 7.
      hi = b!.toLowerCase() === "sun" ? 7 : num(b!);
      if (lo > hi) throw new Error(`"${range}" goes backwards in ${field.name}: write ${a}-${field.max},${field.min}-${b}`);
    } else {
      lo = num(range!);
      hi = stepStr === undefined ? lo : field.max;
    }
    for (let v = lo; v <= hi; v += step) values.add(field.name === "day of week" && v === 7 ? 0 : v);
  }
  return Array.from(values).sort((a, b) => a - b);
}

const list = (items: string[]) =>
  items.length <= 2 ? items.join(" and ") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
const pad = (n: number) => String(n).padStart(2, "0");

export interface CronExplanation {
  text: string;
  next: Date[];
}

export function explainCron(input: string, from = new Date(), count = 5): CronExplanation {
  const expr = ALIASES[input.trim().toLowerCase()] ?? input.trim();
  const parts = expr.split(/\s+/);
  if (parts.length !== 5) throw new Error(`Expected 5 fields (minute hour day month weekday), got ${parts.length}`);
  const [mins, hours, doms, months, dows] = parts.map((p, i) => expandField(p, FIELDS[i]!)) as [
    number[],
    number[],
    number[],
    number[],
    number[],
  ];
  const [mP, , domP, , dowP] = parts as [string, string, string, string, string];
  const allHours = hours.length === 24;
  const allDoms = doms.length === 31;
  const allDows = dows.length === 7;
  // "*/45" runs at 0 and 45: every n minutes only when n divides the hour.
  const every = Number(/^(?:\*|0|0-59)\/(\d+)$/.exec(mP)?.[1]);

  let time: string;
  if (mins.length === 60 && allHours) time = "every minute";
  else if (60 % every === 0 && mins.length > 1 && allHours) time = `every ${every} minutes`;
  else if (mins.length === 60) time = `every minute past hour ${list(hours.map(String))}`;
  else if (allHours) time = `at minute ${list(mins.map(String))} of every hour`;
  else if (mins.length === 1 && hours.length <= 6) time = `at ${list(hours.map((h) => `${pad(h)}:${pad(mins[0]!)}`))}`;
  else time = `at minute ${list(mins.map(String))} past hour ${list(hours.map(String))}`;

  // Cron's rule: when both day fields are restricted, either one matching is enough. A field that starts with *
  // counts as not restricted, "*/2" too: then both must match.
  const star = (p: string) => p.startsWith("*") || p === "?";
  const either = !star(domP) && !star(dowP);
  const dayOk = (d: Date) => {
    const dom = doms.includes(d.getDate());
    const dow = dows.includes(d.getDay());
    return either ? dom || dow : dom && dow;
  };

  const when: string[] = [];
  const domText = `on day ${list(doms.map(String))} of the month`;
  const dowText = `on ${list(dows.map((d) => DAYS[d]!))}`;
  if (!allDoms && !allDows) when.push(either ? `${domText} or ${dowText}` : `${dowText} when it falls ${domText}`);
  else if (!either && !allDoms) when.push(domText);
  else if (!either && !allDows) when.push(dowText);
  if (months.length < 12) when.push(`in ${list(months.map((m) => MONTHS[m - 1]!))}`);
  const text = [time, ...when].join(", ").replace(/^./, (c) => c.toUpperCase());

  const next: Date[] = [];
  const d = new Date(from.getTime());
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  for (let guard = 0; next.length < count && guard < 600_000; guard++) {
    if (!months.includes(d.getMonth() + 1) || !dayOk(d)) {
      d.setDate(d.getDate() + 1);
      d.setHours(0, 0, 0, 0);
      continue;
    }
    if (!hours.includes(d.getHours())) {
      d.setHours(d.getHours() + 1, 0, 0, 0);
      continue;
    }
    if (mins.includes(d.getMinutes())) next.push(new Date(d.getTime()));
    d.setMinutes(d.getMinutes() + 1);
  }
  return { text, next };
}
