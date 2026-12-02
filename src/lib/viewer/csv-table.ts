// The tables of the data viewer: CSV / TSV files (a sticky header, sort by column, a row filter, the
// header row guess with a toggle) and records (an array of objects from JSON, YAML or a query),
// both with rows built in chunks.
import { type CsvTable, csvTable, type Delimiter, delimiterName, filterRowIndexes, sortRowIndexes } from "../formats/csv";
import { CHUNK, isHttpUrl } from "../json-viewer";
import { type Body, linkTo, type ViewCtx } from "./ctx";

export interface CsvBody extends Body {
  /** Toolbar controls of the table: the header toggle and the size. */
  controls: HTMLElement[];
  table(): CsvTable;
}

export interface RecordBody extends Body {
  /** Toolbar controls of the table: its size. */
  controls: HTMLElement[];
}

const fmt = (n: number) => n.toLocaleString("en-US");
const plural = (n: number, word: string) => `${fmt(n)} ${word}${n === 1 ? "" : "s"}`;

/** What the grid shows: columns, rows of cell text, and per-row details. */
interface GridSource {
  columns: string[];
  rows: string[][];
  /** The row header's tooltip. */
  rowTitle(i: number): string;
  /** A problem with row `i` (highlighted, with this tooltip), if any. */
  rowProblem?(i: number): string | undefined;
}

interface Grid {
  render(): void;
  filter(q: string): number | null;
  /** Forgets the sort (the source changed). */
  reset(): void;
  rowCount(): number;
}

function createGrid(ctx: ViewCtx, source: () => GridSource): Grid {
  const { el, button, view } = ctx;
  let sort: { column: number; direction: "asc" | "desc" } | null = null;
  let query = "";
  let order: number[] = [];
  let rendered = 0;
  let tbody: HTMLTableSectionElement | null = null;
  let more: HTMLButtonElement | null = null;
  let src = source();

  const cell = (value: string): HTMLTableCellElement => {
    const td = el("td");
    if (isHttpUrl(value.trim())) td.append(linkTo(ctx, value.trim(), value));
    else td.textContent = value;
    if (value.length > 40) td.title = value;
    return td;
  };

  const renderMore = () => {
    if (!tbody) return;
    more?.remove();
    const end = Math.min(order.length, rendered + CHUNK);
    for (let k = rendered; k < end; k++) {
      const i = order[k]!;
      const row = src.rows[i]!;
      const tr = el("tr");
      const rn = el("th", "rn", String(i + 1));
      rn.scope = "row";
      rn.title = src.rowTitle(i);
      tr.append(rn, ...row.map(cell));
      const problem = src.rowProblem?.(i);
      if (problem) {
        tr.classList.add("ragged");
        tr.title = problem;
      }
      tbody.append(tr);
    }
    rendered = end;
    if (end < order.length) {
      const left = order.length - end;
      more = button(`Show ${fmt(Math.min(CHUNK, left))} more rows (${fmt(left)} left)`, "more");
      more.addEventListener("click", renderMore);
      view.append(more);
    } else more = null;
  };

  const render = () => {
    src = source();
    view.replaceChildren();
    const filtered = filterRowIndexes(src.rows, query);
    order = sort ? sortRowIndexes(src.rows, sort.column, sort.direction, filtered) : filtered;
    rendered = 0;
    const wrap = el("div", "table-wrap");
    const grid = el("table", "grid");
    const thead = el("thead");
    const head = el("tr");
    const corner = el("th", "rn", "#");
    corner.scope = "col";
    head.append(corner);
    src.columns.forEach((name, column) => {
      const th = el("th");
      th.scope = "col";
      const current = sort?.column === column ? sort.direction : null;
      th.setAttribute("aria-sort", current === "asc" ? "ascending" : current === "desc" ? "descending" : "none");
      const b = button(name, "sort", `Sort by ${name}`);
      b.append(el("span", "arrow", current === "asc" ? " ▲" : current === "desc" ? " ▼" : ""));
      b.addEventListener("click", () => {
        sort = current === null ? { column, direction: "asc" } : current === "asc" ? { column, direction: "desc" } : null;
        render();
      });
      th.append(b);
      head.append(th);
    });
    thead.append(head);
    tbody = el("tbody");
    grid.append(thead, tbody);
    wrap.append(grid);
    view.append(wrap);
    renderMore();
    if (query && !order.length) view.append(el("p", "empty", "No row matches the filter."));
  };

  return {
    render,
    filter(q) {
      query = q.trim();
      render();
      return query ? order.length : null;
    },
    reset() {
      sort = null;
    },
    rowCount: () => src.rows.length,
  };
}

export function createCsvTable(
  ctx: ViewCtx,
  text: string,
  opts: { delimiter?: Delimiter; preferTab?: boolean; table?: CsvTable },
): CsvBody {
  const { el, button } = ctx;
  let table = opts.table ?? csvTable(text, opts);
  const guessed = table.hasHeader;
  let ragged = new Set<number>();

  const headerBtn = button("Header row", undefined, "Use the first row as column names");
  const size = el("span", "meta");
  const describe = () => {
    headerBtn.setAttribute("aria-pressed", String(table.hasHeader));
    headerBtn.title = `Use the first row as column names (devkit guessed ${guessed ? "it is" : "it is not"} a header: a heuristic)`;
    size.textContent = `${plural(table.rows.length, "row")} × ${plural(table.columns.length, "column")}, ${delimiterName(table.delimiter)}-separated`;
  };

  const grid = createGrid(ctx, () => {
    ragged = new Set(table.ragged);
    return {
      columns: table.columns,
      rows: table.rows,
      rowTitle: (i) => `Line ${table.lines[i]} of the file`,
      rowProblem: (i) => {
        const line = table.lines[i]!;
        if (!ragged.has(line)) return undefined;
        return `Line ${line} has ${table.raw[i]} field${table.raw[i] === 1 ? "" : "s"}, ${table.hasHeader ? "the header has" : "the widest row has"} ${table.fields}`;
      },
    };
  });

  headerBtn.addEventListener("click", () => {
    table = csvTable(text, { delimiter: table.delimiter, header: !table.hasHeader });
    grid.reset();
    describe();
    grid.render();
  });
  describe();

  return {
    render: grid.render,
    filter: grid.filter,
    countLabel: (count) => `${fmt(count)} of ${fmt(table.rows.length)} rows`,
    controls: [headerBtn, size],
    table: () => table,
  };
}

/**
 * A table of prebuilt records (columns and rows of cell text), with the same sort, filter and
 * chunks as CSV; `sizeLabel` replaces the `3 rows × 2 columns` meta of the toolbar.
 */
export function createRecordTable(
  ctx: ViewCtx,
  records: { columns: string[]; rows: string[][] },
  opts: { sizeLabel?: string; rowTitle?: (i: number) => string } = {},
): RecordBody {
  const total = records.rows.length;
  const size = ctx.el("span", "meta", opts.sizeLabel ?? `${plural(total, "row")} × ${plural(records.columns.length, "column")}`);
  const grid = createGrid(ctx, () => ({
    columns: records.columns,
    rows: records.rows,
    rowTitle: opts.rowTitle ?? ((i) => `Item ${i}`),
  }));
  return {
    render: grid.render,
    filter: grid.filter,
    countLabel: (count) => `${fmt(count)} of ${fmt(total)} rows`,
    controls: [size],
  };
}
