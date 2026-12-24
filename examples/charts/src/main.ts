/**
 * The page around the charts: picks the library from the URL hash, opens the source,
 * and shows what the controller is doing. The mapts wiring itself is in `charts/*.ts`,
 * one short file per library.
 */
import { TileController, httpTransport, type Transport } from "@mapts/core";
import "./style.css";

export interface Demo {
  /** The element to draw in; it has a fixed height and follows the page width. */
  el: HTMLElement;
  /** Already holds its first view, so `controller.view` and `controller.timeUnit` are set. */
  controller: TileController;
  signals: string[];
  /** One color per signal. */
  colors: string[];
  /** The page's colors, for axes, legends and tooltips. */
  theme: { text: string; muted: string; grid: string; surface: string; border: string };
  /** False for a unitless source: x is then a plain number, not a time. */
  isTime: boolean;
}

interface ChartModule {
  hint: string;
  mount(demo: Demo): void;
}

const libraries: Record<string, [label: string, load: () => Promise<ChartModule>]> = {
  uplot: ["uPlot", () => import("./charts/uplot")],
  echarts: ["ECharts", () => import("./charts/echarts")],
  plotly: ["Plotly", () => import("./charts/plotly")],
  chartjs: ["Chart.js", () => import("./charts/chartjs")],
};

const byId = (id: string) => document.getElementById(id)!;
const count = new Intl.NumberFormat("en-US");
const current = location.hash.slice(1) in libraries ? location.hash.slice(1) : "uplot";

byId("libs").append(
  ...Object.entries(libraries).map(([id, [label]]) => {
    const a = Object.assign(document.createElement("a"), { href: `#${id}`, textContent: label });
    if (id === current) a.setAttribute("aria-current", "page");
    return a;
  }),
);
// Each library owns the chart element for the page's life, and the charts read the page's
// colors once: switching library or color scheme is a reload.
addEventListener("hashchange", () => location.reload());
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => location.reload());

let failed = false;
function fail(error: unknown): void {
  failed = true;
  byId("stat-status").textContent = "error";
  const el = byId("error");
  el.hidden = false;
  el.textContent = `${String(error)}\nIs the API running? In examples/charts: pnpm data, then pnpm run api.`;
}

// The same transport the controller would use alone, counting requests for the stats row.
const http = httpTransport("/api");
let requests = 0;
let pending = 0;
const showStatus = () => {
  byId("stat-requests").textContent = count.format(requests);
  if (!failed) byId("stat-status").textContent = pending ? `fetching ${pending} tile${pending > 1 ? "s" : ""}` : "idle";
};
const transport: Transport = {
  meta: http.meta,
  async window(request) {
    requests++;
    pending++;
    showStatus();
    try {
      return await http.window(request);
    } finally {
      pending--;
      showStatus();
    }
  },
};

async function start(): Promise<void> {
  const meta = await http.meta();
  byId("stat-source").textContent = count.format(meta.rowCount);

  // ?signals=a,b picks signals; default: the first four numeric or boolean ones.
  const numeric = meta.signals.filter(({ dtype }) => /INT|FLOAT|DOUBLE|DECIMAL|BOOLEAN/.test(dtype)).map(({ name }) => name);
  const signals = new URLSearchParams(location.search).get("signals")?.split(",") ?? numeric.slice(0, 4);

  const css = getComputedStyle(document.documentElement);
  const color = (name: string) => css.getPropertyValue(name).trim();

  const controller = new TileController({ transport, signals });
  controller.on("error", fail);
  controller.on("data", ({ time }) => {
    const share = meta.rowCount ? ` <small>${((100 * time.length) / meta.rowCount).toPrecision(2)}% of the source</small>` : "";
    byId("stat-view").innerHTML = count.format(time.length) + share;
  });

  // The x axis type depends on the source's time unit, known by the first view.
  const [, load] = libraries[current];
  const [{ hint, mount }] = await Promise.all([load(), new Promise<unknown>((resolve) => controller.on("data", resolve))]);
  byId("hint").textContent = hint;
  mount({
    el: byId("chart"),
    controller,
    signals,
    colors: signals.map((_, i) => color(`--series-${(i % 4) + 1}`)),
    theme: { text: color("--text"), muted: color("--muted"), grid: color("--grid"), surface: color("--surface"), border: color("--border") },
    isTime: controller.timeUnit !== "unitless",
  });
}

start().catch(fail);
