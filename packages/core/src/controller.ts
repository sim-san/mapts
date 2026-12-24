import { deepestLevel, idealLevel, planLevel, tileWindow, visibleTiles, type Pyramid } from "./planner.js";
import { firstAtOrAfter, type Rows } from "./rows.js";
import type { TimeUnit, Transport } from "./transport.js";

/** The stitched rows for the visible window, as handed to a chart. A null value is NaN. */
export interface View {
  time: BigInt64Array;
  /** One array per signal, in the controller's signal order. */
  values: Float64Array[];
}

export interface TileControllerOptions {
  transport: Transport;
  /** The signals to show, in order. */
  signals: readonly string[];
  /** Most rows requested per tile. Default 32,768. */
  maxPoints?: number;
  /** Extra distance from the ideal level before switching levels. Default 0.2. */
  hysteresis?: number;
  /** How long viewport changes must pause before tiles are fetched, in ms. Default 250. */
  settleMs?: number;
  /** Most tiles prefetched beyond the visible ones after each settle. Default 6. */
  prefetchCap?: number;
  /** Byte budget of the tile cache over decoded sizes; the overview is not counted. Default 64 MB. */
  cacheBytes?: number;
}

interface Events {
  data: View;
  error: unknown;
  /** All state was dropped: the next `data` is the overview of the (possibly new) source. */
  reset: void;
}

interface Viewport {
  start: number;
  end: number;
  widthPx: number;
}

/** The planned level and the indices of its tiles that the viewport touches. */
interface Plan {
  level: number;
  indices: number[];
}

/** A cached tile: its rows, and whether they are every source row in its window. */
interface Tile extends Rows {
  raw: boolean;
}

const key = (level: number, index: number) => `${level}:${index}`;
const OVERVIEW = key(0, 0);
const byteSize = ({ time, values }: Rows) => values.reduce((n, v) => n + v.byteLength, time.byteLength);

/** Keeps the tile pyramid of one source and emits the best view at hand. */
export class TileController {
  #listeners: { [E in keyof Events]: Set<(payload: Events[E]) => void> } = { data: new Set(), error: new Set(), reset: new Set() };
  #options: Required<TileControllerOptions>;
  #view: View | undefined;
  #timeUnit: TimeUnit | undefined;
  #pyramid: Pyramid | undefined;
  /** Decoded tiles by `level:index`, least recently used first; the overview is `0:0`. */
  #tiles = new Map<string, Tile>();
  /** Bytes held by `#tiles`, not counting the overview. */
  #cachedBytes = 0;
  /** Tile requests under way, by key, with the controller that aborts them. */
  #inFlight = new Map<string, AbortController>();
  /** Tiles whose fetch failed since the last viewport change; not retried until the next one. */
  #failed = new Set<string>();
  #viewport: Viewport | undefined;
  #plan: Plan = { level: 0, indices: [0] };
  #settleTimer: ReturnType<typeof setTimeout> | undefined;
  /** Aborts the overview load under way, so nothing it fetched outlives a reset. */
  #overviewRequest = new AbortController();
  /** Set by `destroy()`: the controller does nothing more. */
  #destroyed = false;

  constructor(options: TileControllerOptions) {
    this.#options = { maxPoints: 32_768, hysteresis: 0.2, settleMs: 250, prefetchCap: 6, cacheBytes: 64 * 2 ** 20, ...options };
    this.#startOverview();
  }

  /** The latest emitted view, if any. */
  get view(): View | undefined {
    return this.#view;
  }

  /** The source's time unit, known by the first `data` event. */
  get timeUnit(): TimeUnit | undefined {
    return this.#timeUnit;
  }

  /**
   * Subscribe to `data` (a new view), `error` (a failed fetch) or `reset`. Returns an unsubscribe function.
   * A listener that throws does not stop the other listeners or the controller: its exception
   * is rethrown on its own (in a microtask), as an uncaught error.
   */
  on<E extends keyof Events>(event: E, listener: (payload: Events[E]) => void): () => void {
    this.#listeners[event].add(listener);
    return () => this.#listeners[event].delete(listener);
  }

  /**
   * Show the window `[start, end]` (source time units) on a plot `widthPx` device pixels wide.
   * The best view already at hand is emitted at once; missing tiles are fetched once
   * viewport changes pause for `settleMs`. A call with a non-finite argument, `end < start`
   * or `widthPx <= 0` is ignored: the previous viewport stays.
   */
  setViewport(start: number, end: number, widthPx: number): void {
    const valid = Number.isFinite(start) && Number.isFinite(end) && start <= end && Number.isFinite(widthPx) && widthPx > 0;
    if (this.#destroyed || !valid) return;
    this.#viewport = { start, end, widthPx };
    this.#failed.clear();
    if (!this.#pyramid) return;
    this.#replan();
    // Armed before emitting, so a reset (or another viewport) from a data listener clears it.
    clearTimeout(this.#settleTimer);
    this.#settleTimer = setTimeout(() => {
      this.#settleTimer = undefined;
      this.#fetchPlanned();
    }, this.#options.settleMs);
    this.#emitView();
  }

  /**
   * Show another source (through its transport) and/or another signal set; resets all state.
   * The chart must then match: a new signal count needs new series in the chart, a new time unit a new x axis.
   */
  select({ transport = this.#options.transport, signals = this.#options.signals }: Partial<Pick<TileControllerOptions, "transport" | "signals">>): void {
    if (this.#destroyed) return;
    this.#options = { ...this.#options, transport, signals };
    this.reset();
  }

  /**
   * Drop all state (view, viewport, cached tiles, time unit) and abort every
   * request under way, then fetch the overview again as on creation. Also the way to
   * retry after a failed overview fetch.
   */
  reset(): void {
    if (this.#destroyed) return;
    this.#teardown();
    this.#emit("reset", undefined);
    if (!this.#destroyed) this.#startOverview(); // a reset listener may have destroyed it
  }

  /**
   * Abort every request under way and drop all state and listeners for good: afterwards
   * `setViewport`, `select` and `reset` do nothing, and nothing is fetched or emitted.
   */
  destroy(): void {
    this.#destroyed = true;
    this.#teardown();
    for (const listeners of Object.values(this.#listeners)) listeners.clear();
  }

  /** Abort every request under way and drop all state but the options and listeners. */
  #teardown(): void {
    this.#overviewRequest.abort();
    for (const request of this.#inFlight.values()) request.abort();
    clearTimeout(this.#settleTimer);
    this.#settleTimer = undefined;
    this.#inFlight.clear();
    this.#failed.clear();
    this.#tiles.clear();
    this.#cachedBytes = 0;
    this.#view = undefined;
    this.#timeUnit = undefined;
    this.#pyramid = undefined;
    this.#viewport = undefined;
    this.#plan = { level: 0, indices: [0] };
  }

  #startOverview(): void {
    const request = (this.#overviewRequest = new AbortController());
    this.#loadOverview(request.signal).catch((error: unknown) => {
      if (!request.signal.aborted) this.#emit("error", error);
    });
  }

  #emit<E extends keyof Events>(event: E, payload: Events[E]): void {
    for (const listener of this.#listeners[event]) {
      try {
        listener(payload);
      } catch (error) {
        queueMicrotask(() => {
          throw error;
        });
      }
    }
  }

  /** The overview is the tile at level 0: the whole source. */
  async #loadOverview(signal: AbortSignal): Promise<void> {
    const { transport, signals, maxPoints } = this.#options;
    const meta = await transport.meta(signal);
    if (signal.aborted) return;
    this.#timeUnit = meta.timeUnit;
    // No bounds: the whole source, without sending its first time (which may be negative) as a bound.
    const { time, values, samplingMode } = await transport.window({ signals, maxPoints, signal });
    if (signal.aborted) return;
    this.#tiles.set(OVERVIEW, { time, values, raw: samplingMode === "raw" });
    if (meta.start !== null && meta.end !== null) this.#pyramid = { start: meta.start, span: meta.end - meta.start };
    if (this.#pyramid && this.#viewport) {
      this.#replan();
      this.#fetchPlanned();
    }
    this.#emitView();
  }

  #replan(): void {
    const pyramid = this.#pyramid!;
    const { start, end, widthPx } = this.#viewport!;
    const ideal = idealLevel({
      signalCount: this.#options.signals.length,
      canvasPx: widthPx,
      sourceSpan: Number(pyramid.span),
      maxPoints: this.#options.maxPoints,
      span: Math.max(end - start, 1),
    });
    const level = planLevel({ ideal, current: this.#plan.level, hysteresis: this.#options.hysteresis, maxLevel: deepestLevel(pyramid) });
    this.#plan = { level, indices: visibleTiles(pyramid, level, start, end) };
    const wanted = new Set([...this.#plan.indices.map((index) => key(level, index)), ...this.#prefetchKeys()]);
    for (const [k, request] of this.#inFlight) {
      if (wanted.has(k)) continue;
      request.abort();
      this.#inFlight.delete(k);
    }
  }

  /** Whether a cached ancestor of the tile is raw: it already holds every row, so the tile is never fetched. */
  #underRaw(level: number, index: number): boolean {
    for (level--, index = Math.floor(index / 2); level >= 0; level--, index = Math.floor(index / 2)) {
      if (this.#tiles.get(key(level, index))?.raw) return true;
    }
    return false;
  }

  /** Fetch the missing visible tiles, except failed ones; once all are at hand, prefetch. */
  #fetchPlanned(): void {
    const { level, indices } = this.#plan;
    const missing = indices.filter((index) => !this.#underRaw(level, index)).map((index) => key(level, index)).filter((k) => !this.#tiles.has(k));
    for (const k of missing) if (!this.#inFlight.has(k) && !this.#failed.has(k)) this.#fetchTile(k);
    if (missing.length === 0) this.#prefetch();
  }

  #prefetch(): void {
    for (const k of this.#prefetchKeys()) {
      if (this.#inFlight.has(k) || this.#failed.has(k)) continue;
      this.#fetchTile(k);
    }
  }

  /**
   * The uncached tiles to prefetch, up to the cap: the neighbours on each side at the planned
   * level, then the covering parents one level up, then the visible tiles' children one level down.
   */
  #prefetchKeys(): string[] {
    const { level, indices } = this.#plan;
    const candidates: [number, number][] = [
      [level, indices[0] - 1],
      [level, indices.at(-1)! + 1],
      ...[...new Set(indices.map((index) => Math.floor(index / 2)))].map((index): [number, number] => [level - 1, index]),
      ...indices.flatMap((index): [number, number][] => [[level + 1, 2 * index], [level + 1, 2 * index + 1]]),
    ];
    return candidates
      .filter(([l, index]) => l >= 1 && l <= deepestLevel(this.#pyramid!) && index >= 0 && index < 2 ** l && !this.#underRaw(l, index))
      .map(([l, index]) => key(l, index))
      .filter((k) => !this.#tiles.has(k))
      .slice(0, this.#options.prefetchCap);
  }

  async #fetchTile(k: string): Promise<void> {
    const [level, index] = k.split(":").map(Number);
    const { transport, signals, maxPoints } = this.#options;
    const request = new AbortController();
    this.#inFlight.set(k, request);
    try {
      const { time, values, samplingMode } = await transport.window({
        signals,
        ...tileWindow(this.#pyramid!, level, index),
        maxPoints,
        signal: request.signal,
      });
      if (request.signal.aborted) return;
      this.#store(k, { time, values, raw: samplingMode === "raw" });
      if (this.#plan.level === level && this.#plan.indices.includes(index)) {
        this.#emitView();
        // A data listener may have reset the controller, which aborts this request too.
        if (!request.signal.aborted && this.#settleTimer === undefined) this.#fetchPlanned();
      }
    } catch (error) {
      if (request.signal.aborted) return;
      this.#failed.add(k);
      this.#emit("error", error);
    } finally {
      if (this.#inFlight.get(k) === request) this.#inFlight.delete(k);
    }
  }

  /** Cache a tile, then evict least recently used tiles over the byte budget, sparing the overview and the visible tiles. */
  #store(k: string, tile: Tile): void {
    this.#tiles.set(k, tile);
    this.#cachedBytes += byteSize(tile);
    const visible = new Set(this.#plan.indices.map((index) => key(this.#plan.level, index)));
    for (const [old, oldTile] of this.#tiles) {
      if (this.#cachedBytes <= this.#options.cacheBytes) break;
      if (old === OVERVIEW || visible.has(old)) continue;
      this.#tiles.delete(old);
      this.#cachedBytes -= byteSize(oldTile);
    }
  }

  /** The cached tile, marked as most recently used. */
  #use(k: string): Tile | undefined {
    const tile = this.#tiles.get(k);
    if (tile && k !== OVERVIEW) {
      this.#tiles.delete(k);
      this.#tiles.set(k, tile);
    }
    return tile;
  }

  #emitView(): void {
    const { time, values } = this.#stitch();
    this.#view = { time, values };
    this.#emit("data", this.#view);
  }

  /**
   * The overview outside the planned tiles; inside each, the tile itself, else its nearest
   * cached ancestor (ending at the overview). Rows are kept only while time strictly increases.
   */
  #stitch(): Rows {
    const overview = this.#tiles.get(OVERVIEW)!;
    if (!this.#pyramid || this.#plan.level === 0) return overview;
    const { level, indices } = this.#plan;
    const windows = indices.map((index) => tileWindow(this.#pyramid!, level, index));
    const parts: { rows: Rows; start: bigint; end: bigint }[] = [];
    parts.push({ rows: overview, start: -(2n ** 63n), end: windows[0].start - 1n });
    indices.forEach((index, k) => parts.push({ rows: this.#bestCached(level, index), ...windows[k] }));
    parts.push({ rows: overview, start: windows.at(-1)!.end + 1n, end: 2n ** 63n - 1n });
    return concatIncreasing(parts, this.#options.signals.length);
  }

  #bestCached(level: number, index: number): Tile {
    for (; level > 0; level--, index = Math.floor(index / 2)) {
      const tile = this.#use(key(level, index));
      if (tile) return tile;
    }
    return this.#tiles.get(OVERVIEW)!;
  }
}

/** Each part's rows within `[start, end]`, in order, appended only while time strictly increases. */
function concatIncreasing(parts: { rows: Rows; start: bigint; end: bigint }[], signalCount: number): Rows {
  const capacity = parts.reduce((n, p) => n + p.rows.time.length, 0);
  const time = new BigInt64Array(capacity);
  const values = Array.from({ length: signalCount }, () => new Float64Array(capacity));
  let n = 0;
  for (const { rows, start, end } of parts) {
    for (let i = firstAtOrAfter(rows.time, start); i < rows.time.length && rows.time[i] <= end; i++) {
      if (n > 0 && rows.time[i] <= time[n - 1]) continue;
      time[n] = rows.time[i];
      for (let s = 0; s < signalCount; s++) values[s][n] = rows.values[s][i];
      n++;
    }
  }
  return { time: time.subarray(0, n), values: values.map((v) => v.subarray(0, n)) };
}
