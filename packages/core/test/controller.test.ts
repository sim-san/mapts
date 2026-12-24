// Seam 3: TileController against a fake in-memory transport.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { TileController, type TileControllerOptions, type Transport, type View } from "../src/index.js";
import { fakeTransport, type Row } from "./fake-transport.js";

const rows: Row[] = [
  { t: 100n, a: 1, b: 10 },
  { t: 150n, a: 2, b: 20 },
  { t: 400n, a: 3, b: 30 },
];

const nextData = (controller: TileController) => new Promise<View>((resolve) => controller.on("data", resolve));

test("on creation, requests the overview (the whole source) and emits it as a data view", async () => {
  const { transport, requests } = fakeTransport(rows, ["a", "b"]);
  const controller = new TileController({ transport, signals: ["b", "a"] });

  const view = await nextData(controller);

  // No bounds: the whole source, whatever its first time (even a negative one, which the protocol forbids as a bound).
  expect(requests).toEqual([{ signals: ["b", "a"], maxPoints: 32_768 }]);
  expect(requests.map((r) => [r.start, r.end])).toEqual([[undefined, undefined]]);
  expect(view).toEqual({
    time: new BigInt64Array([100n, 150n, 400n]),
    values: [new Float64Array([10, 20, 30]), new Float64Array([1, 2, 3])],
  });
  expect(controller.view).toBe(view);
});

test("the overview request uses the maxPoints override", async () => {
  const { transport, requests } = fakeTransport(rows, ["a"]);
  await nextData(new TileController({ transport, signals: ["a"], maxPoints: 500 }));

  expect(requests.map((r) => r.maxPoints)).toEqual([500]);
});

test("a failed overview fetch emits error and no view", async () => {
  const failure = new Error("server down");
  const { transport } = fakeTransport(rows, ["a"], () => failure);
  const controller = new TileController({ transport, signals: ["a"] });
  let data = 0;
  controller.on("data", () => data++);

  expect(await new Promise((resolve) => controller.on("error", resolve))).toBe(failure);
  expect([data, controller.view]).toEqual([0, undefined]);
});

test("reset cancels the meta request under way", async () => {
  const { transport } = fakeTransport(rows, ["a"]);
  const signals: (AbortSignal | undefined)[] = [];
  const hanging: Transport = { ...transport, meta: (signal) => (signals.push(signal), new Promise(() => {})) };
  const controller = new TileController({ transport: hanging, signals: ["a"] });

  controller.reset();

  expect(signals.map((s) => s?.aborted)).toEqual([true, false]);
});

test("exposes the source's time unit by the first data view", async () => {
  const { transport } = fakeTransport(rows, ["a"]);
  const inMs: Transport = { ...transport, meta: async () => ({ ...(await transport.meta()), timeUnit: "ms" }) };
  const controller = new TileController({ transport: inMs, signals: ["a"] });
  expect(controller.timeUnit).toBeUndefined();

  const units: unknown[] = [];
  controller.on("data", () => units.push(controller.timeUnit));
  await nextData(controller);

  expect(units).toEqual(["ms"]);
});

describe("viewport changes", () => {
  // t = 0..1000 (R = 1000), a = 10·t. With P = 40, one signal and a 10 px canvas the
  // ideal level is log2(4 · 10 · 1000 / (40 · span)) = log2(1000 / span).
  const source: Row[] = Array.from({ length: 1001 }, (_, t) => ({ t: BigInt(t), a: 10 * t }));
  // Prefetch is off here so request lists show only the visible tiles; the prefetch tests turn it on.
  const options = { signals: ["a"], maxPoints: 40, prefetchCap: 0 };

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  async function loaded(transport = fakeTransport(source, ["a"]), overrides: Partial<TileControllerOptions> = {}) {
    const controller = new TileController({ transport: transport.transport, ...options, ...overrides });
    await vi.advanceTimersByTimeAsync(0);
    transport.requests.length = 0;
    return { controller, ...transport };
  }

  test("are debounced until the gesture settles, then the visible tiles are requested at the planned level", async () => {
    const { controller, requests } = await loaded();

    controller.setViewport(0, 500, 10);
    await vi.advanceTimersByTimeAsync(200);
    // span 62 → ideal log2(16.13) = 4.01 → level 4, tiles 62.5 wide: [70, 132] touches tiles 1 and 2.
    controller.setViewport(70, 132, 10);
    await vi.advanceTimersByTimeAsync(249);
    expect(requests).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);
    // Tile windows [62.5, 125] and [125, 187.5], widened outward to integers.
    expect(requests).toEqual([
      { signals: ["a"], start: 62n, end: 125n, maxPoints: 40 },
      { signals: ["a"], start: 125n, end: 188n, maxPoints: 40 },
    ]);
  });

  test("a viewport set before the overview arrived is planned once it does", async () => {
    const { transport, requests } = fakeTransport(source, ["a"]);
    const controller = new TileController({ transport, ...options });

    controller.setViewport(70, 132, 10);
    await vi.advanceTimersByTimeAsync(0);

    expect(requests.map((r) => [r.start, r.end])).toEqual([[undefined, undefined], [62n, 125n], [125n, 188n]]);
  });

  const times = (view: View | undefined) => Array.from(view!.time, Number);
  const between = (ts: number[], lo: number, hi: number) => ts.filter((t) => lo <= t && t <= hi);
  const range = (lo: number, hi: number) => Array.from({ length: hi - lo + 1 }, (_, k) => lo + k);
  /** What the fake transport answers for a tile window: the independent source of expected rows. */
  const answer = async (transport: Transport, start: bigint, end: bigint) =>
    times(await transport.window({ signals: ["a"], start, end, maxPoints: 40 }));

  test("the view is the overview outside the planned tiles and the tiles inside, with no duplicate at a seam", async () => {
    const { controller } = await loaded();
    const overview = times(controller.view);

    // span 31 → ideal log2(32.26) = 5.01 → level 5, tiles 31.25 wide: tiles 3 [93, 125] and 4 [125, 157].
    // Both are raw (≤ 40 rows) and both hold t = 125.
    controller.setViewport(100, 131, 10);
    await vi.advanceTimersByTimeAsync(250);

    const view = times(controller.view);
    expect(view).toEqual([...overview.filter((t) => t < 93), ...range(93, 157), ...overview.filter((t) => t > 157)]);
    expect(controller.view!.values[0]).toEqual(Float64Array.from(view, (t) => 10 * t));
  });

  test("before its tiles arrive, the view is re-emitted at once from the overview", async () => {
    const { controller } = await loaded();
    const overview = times(controller.view);
    const views: View[] = [];
    controller.on("data", (view) => views.push(view));

    controller.setViewport(100, 131, 10);

    expect(views.map(times)).toEqual([overview]);
  });

  test("a gap fills from the nearest cached ancestor before the overview", async () => {
    const { controller, transport } = await loaded();
    const overview = times(controller.view);
    controller.setViewport(70, 132, 10);
    await vi.advanceTimersByTimeAsync(250); // caches level-4 tiles 1 [62, 125] and 2 [125, 188], both downsampled

    // Level 5 tiles 3 [93, 125] and 4 [125, 157] are not cached; their parents are level-4 tiles 1 and 2.
    controller.setViewport(100, 131, 10);

    const [parent1, parent2] = [await answer(transport, 62n, 125n), await answer(transport, 125n, 188n)];
    expect(times(controller.view)).toEqual([
      ...overview.filter((t) => t < 93),
      ...between(parent1, 93, 125),
      ...between(parent2, 126, 157),
      ...overview.filter((t) => t > 157),
    ]);
  });

  test("a view is strictly increasing in time", async () => {
    const { controller } = await loaded();
    for (const [start, end] of [[70, 132], [100, 131], [300, 900], [0, 40]]) {
      controller.setViewport(start, end, 10);
      await vi.advanceTimersByTimeAsync(250);
      const view = times(controller.view);
      expect(view.every((t, i) => i === 0 || view[i - 1] < t)).toBe(true);
    }
  });

  /** Settle on `[start, end]` and return the tile windows requested meanwhile. */
  async function settle(controller: TileController, requests: { start?: bigint; end?: bigint }[], start: number, end: number) {
    const before = requests.length;
    controller.setViewport(start, end, 10);
    await vi.advanceTimersByTimeAsync(250);
    return requests.slice(before).map((r) => [r.start, r.end]);
  }

  describe("cache", () => {
    // Level-4 tiles hold 63-64 rows, so each comes back as 40 downsampled rows: 40 · (8 + 8) = 640 bytes.
    test("a byte budget evicts the least recently used tile", async () => {
      const { controller, requests } = await loaded(undefined, { cacheBytes: 1300 });
      await settle(controller, requests, 70, 132); // level-4 tiles 1 and 2: 1280 bytes
      // [320, 370] is level-4 tile 5 alone; caching it exceeds the budget, so tile 1 (used least recently) goes.
      expect(await settle(controller, requests, 320, 370)).toEqual([[312n, 375n]]);

      expect(await settle(controller, requests, 70, 132)).toEqual([[62n, 125n]]);
    });

    test("a zero budget keeps only the overview and the visible tiles", async () => {
      const { controller, requests, transport } = await loaded(undefined, { cacheBytes: 0 });
      const overview = times(controller.view);
      await settle(controller, requests, 70, 132);
      await settle(controller, requests, 320, 370); // level-4 tiles 1 and 2 are evicted, tile 5 is kept

      expect(times(controller.view)).toEqual([
        ...overview.filter((t) => t < 312),
        ...(await answer(transport, 312n, 375n)),
        ...overview.filter((t) => t > 375),
      ]);
      expect(await settle(controller, requests, 70, 132)).toEqual([[62n, 125n], [125n, 188n]]);
      expect(await settle(controller, requests, 0, 1000)).toEqual([]); // level 0: the overview is still cached
      expect(times(controller.view)).toEqual(overview);
    });
  });

  describe("requests in flight", () => {
    const slow = () => fakeTransport(source, ["a"], undefined, 1000);

    test("a tile requested again while in flight is fetched once", async () => {
      const { controller, requests } = await loaded(slow());
      await vi.advanceTimersByTimeAsync(1000); // the overview
      await settle(controller, requests, 70, 132);

      expect(await settle(controller, requests, 71, 133)).toEqual([]); // same tiles, still in flight
      await vi.advanceTimersByTimeAsync(1000);
      expect(requests.map((r) => [r.start, r.end])).toEqual([[62n, 125n], [125n, 188n]]);
    });

    test("tiles no longer planned have their requests aborted, without an error", async () => {
      const { controller, requests, aborted } = await loaded(slow());
      await vi.advanceTimersByTimeAsync(1000);
      const errors: unknown[] = [];
      controller.on("error", (error) => errors.push(error));
      await settle(controller, requests, 70, 132); // level-4 tiles 1 and 2 in flight

      controller.setViewport(130, 180, 10); // tile 2 only
      await vi.advanceTimersByTimeAsync(0);
      expect(aborted.map((r) => [r.start, r.end])).toEqual([[62n, 125n]]);

      await vi.advanceTimersByTimeAsync(2000);
      expect(errors).toEqual([]);
      // Tile 1 was not cached: going back fetches it again.
      expect(await settle(controller, requests, 70, 132)).toEqual([[62n, 125n]]);
    });
  });

  describe("prefetch", () => {
    test("once the visible tiles arrive, prefetches neighbours, then parents, then children, up to the cap", async () => {
      const { controller, requests } = await loaded(fakeTransport(source, ["a"], undefined, 1000), { prefetchCap: 6 });
      await vi.advanceTimersByTimeAsync(1000);

      expect(await settle(controller, requests, 70, 132)).toEqual([[62n, 125n], [125n, 188n]]); // level-4 tiles 1 and 2
      const before = requests.length;
      await vi.advanceTimersByTimeAsync(1000);

      expect(requests.slice(before).map((r) => [r.start, r.end])).toEqual([
        [0n, 63n], // level-4 neighbours: tile 0 [0, 62.5] and tile 3 [187.5, 250]
        [187n, 250n],
        [0n, 125n], // level-3 parents: tiles 0 and 1
        [125n, 250n],
        [62n, 94n], // level-5 children: tiles 2 and 3 (4 and 5 are past the cap)
        [93n, 125n],
      ]);
    });

    test("skips tiles already cached", async () => {
      const { controller, requests } = await loaded(undefined, { prefetchCap: 2 });
      await settle(controller, requests, 70, 132); // prefetches level-4 tiles 0 and 3

      // [130, 180] is level-4 tile 2; its neighbours 1 and 3 and parent 3:1 come next, but 1 and 3 are cached.
      expect(await settle(controller, requests, 130, 180)).toEqual([[125n, 250n], [125n, 157n]]);
    });
  });

  describe("errors", () => {
    /** Fails the first request for the window `[start, end]` only. */
    const failOnce = (start: bigint, end: bigint, failure: Error) => {
      let failed = false;
      return (r: { start?: bigint; end?: bigint }) => {
        if (failed || r.start !== start || r.end !== end) return undefined;
        failed = true;
        return failure;
      };
    };

    test("a failed tile emits error and leaves the view as it was", async () => {
      const failure = new Error("tile lost");
      const { controller } = await loaded(fakeTransport(source, ["a"], failOnce(62n, 125n, failure)));
      const overview = times(controller.view);
      const errors: unknown[] = [];
      controller.on("error", (error) => errors.push(error));

      controller.setViewport(70, 120, 10); // span 50 → level 4, tile 1 [62, 125] alone
      await vi.advanceTimersByTimeAsync(250);

      expect(errors).toEqual([failure]);
      expect(times(controller.view)).toEqual(overview);
    });

    test("a failed tile is not retried when another tile arrives, only on the next viewport change", async () => {
      const { controller, requests } = await loaded(fakeTransport(source, ["a"], failOnce(62n, 125n, new Error("tile lost")), 1000));
      const { transport } = fakeTransport(source, ["a"]); // the same rows, answered at once
      controller.on("error", () => {});
      await vi.advanceTimersByTimeAsync(1000); // the overview
      const overview = times(controller.view);

      await settle(controller, requests, 70, 132); // level-4 tiles 1 (fails) and 2
      await vi.advanceTimersByTimeAsync(5000);
      expect(requests.map((r) => [r.start, r.end])).toEqual([[62n, 125n], [125n, 188n]]);
      // Tile 1 keeps the overview; tile 2 arrived.
      expect(between(times(controller.view), 62, 124)).toEqual(between(overview, 62, 124));

      expect(await settle(controller, requests, 71, 133)).toEqual([[62n, 125n]]);
      await vi.advanceTimersByTimeAsync(1000);
      expect(between(times(controller.view), 62, 188)).toEqual([
        ...(await answer(transport, 62n, 125n)),
        ...(await answer(transport, 125n, 188n)).filter((t) => t > 125),
      ]);
    });
  });

  describe("reset", () => {
    test("clears the cache, raw tiles included, and fetches the overview again", async () => {
      const { controller, requests } = await loaded();
      await settle(controller, requests, 100, 131); // level-5 tiles 3 and 4 come back raw
      requests.length = 0;
      let resets = 0;
      controller.on("reset", () => resets++);

      controller.reset();
      expect([resets, controller.view, controller.timeUnit]).toEqual([1, undefined, undefined]);
      await vi.advanceTimersByTimeAsync(0);
      expect(requests.map((r) => [r.start, r.end])).toEqual([[undefined, undefined]]);

      // span 10 → ideal 6.64 → level 7, no longer under a cached raw tile: tiles 12, 13 and 14 [93.75, 117.19].
      expect(await settle(controller, requests, 100, 110)).toEqual([[93n, 102n], [101n, 110n], [109n, 118n]]);
    });

    test("aborts the requests in flight, without an error", async () => {
      const { controller, requests, aborted } = await loaded(fakeTransport(source, ["a"], undefined, 1000));
      await vi.advanceTimersByTimeAsync(1000); // the overview
      const errors: unknown[] = [];
      controller.on("error", (error) => errors.push(error));
      await settle(controller, requests, 70, 132); // level-4 tiles 1 and 2 in flight

      controller.reset();
      await vi.advanceTimersByTimeAsync(2000);

      expect(aborted.map((r) => [r.start, r.end])).toEqual([[62n, 125n], [125n, 188n]]);
      expect(errors).toEqual([]);
      expect(times(controller.view)).toEqual(await answer(fakeTransport(source, ["a"]).transport, 0n, 1000n));
    });
  });

  describe("changing the source or signal set", () => {
    // Another source over t = 0..2000 with signals a = -t and b = 1.
    const other: Row[] = Array.from({ length: 2001 }, (_, t) => ({ t: BigInt(t), a: -t, b: 1 }));

    test("a new source resets state and shows only its own overview, then its own tiles", async () => {
      const { controller } = await loaded();
      await settle(controller, [], 70, 132); // old level-4 tiles cached
      const next = fakeTransport(other, ["a", "b"]);
      const views: View[] = [];
      controller.on("data", (view) => views.push(view));

      controller.select({ transport: next.transport });
      expect(controller.view).toBeUndefined();
      await vi.advanceTimersByTimeAsync(0);

      expect(next.requests.map((r) => [r.signals, r.start, r.end])).toEqual([[["a"], undefined, undefined]]);
      const overview = await answer(fakeTransport(other, ["a"]).transport, 0n, 2000n);
      expect(views.map(times)).toEqual([overview]);

      // span 62 on R = 2000 → ideal log2(32.26) = 5.01 → level 5, tiles 62.5 wide: 1 [62, 125] and 2 [125, 188].
      next.requests.length = 0;
      expect(await settle(controller, next.requests, 70, 132)).toEqual([[62n, 125n], [125n, 188n]]);
      expect(controller.view!.values[0].every((v) => v <= 0)).toBe(true); // a = -t: no row of the old source
    });

    test("a new signal set refetches the overview with those signals", async () => {
      const { controller, requests } = await loaded(fakeTransport(other, ["a", "b"]));
      await settle(controller, requests, 70, 132);
      requests.length = 0;

      controller.select({ signals: ["b", "a"] });
      await vi.advanceTimersByTimeAsync(0);

      expect(requests.map((r) => [r.signals, r.start, r.end])).toEqual([[["b", "a"], undefined, undefined]]);
      expect(controller.view!.values.map((v) => v[1])).toEqual([1, -Number(controller.view!.time[1])]);
    });

    test("a late response from the old source is dropped", async () => {
      const { controller, requests } = await loaded(fakeTransport(source, ["a"], undefined, 1000));
      await vi.advanceTimersByTimeAsync(1000);
      await settle(controller, requests, 70, 132); // old tiles in flight
      const next = fakeTransport(other, ["a"]);
      const errors: unknown[] = [];
      controller.on("error", (error) => errors.push(error));

      controller.select({ transport: next.transport });
      await vi.advanceTimersByTimeAsync(2000);

      expect(errors).toEqual([]);
      expect(times(controller.view)).toEqual(await answer(next.transport, 0n, 2000n));
    });

    test("the old source's overview arriving after the change is dropped", async () => {
      const old = fakeTransport(source, ["a"], undefined, 1000);
      const controller = new TileController({ transport: old.transport, ...options });
      const next = fakeTransport(other, ["a"]);

      await vi.advanceTimersByTimeAsync(0);
      controller.select({ transport: next.transport }); // the old overview is still in flight
      await vi.advanceTimersByTimeAsync(2000);

      expect(old.aborted.map((r) => [r.start, r.end])).toEqual([[undefined, undefined]]);
      expect(times(controller.view)).toEqual(await answer(next.transport, 0n, 2000n));
    });
  });

  test("the settle delay and hysteresis are overridable", async () => {
    const { controller, requests } = await loaded(undefined, { settleMs: 100, hysteresis: 0 });
    controller.setViewport(70, 132, 10); // level 4
    await vi.advanceTimersByTimeAsync(100);
    requests.length = 0;

    // span 41 → ideal log2(24.39) = 4.61: kept at level 4 by the default hysteresis, level 5 without it.
    controller.setViewport(70, 111, 10);
    await vi.advanceTimersByTimeAsync(100);
    expect(requests.map((r) => [r.start, r.end])).toEqual([[62n, 94n], [93n, 125n]]);
  });

  describe("listeners that change the controller", () => {
    test.each(["reset", "select"] as const)("%s inside a data listener while a tile is delivered ends that delivery quietly", async (method) => {
      const { controller, requests } = await loaded();
      const errors: unknown[] = [];
      controller.on("error", (error) => errors.push(error));
      controller.setViewport(70, 132, 10);
      const stop = controller.on("data", () => {
        stop();
        if (method === "reset") controller.reset();
        else controller.select({ signals: ["a"] });
      });

      await vi.advanceTimersByTimeAsync(250); // the first tile arrives; its view resets the controller
      await vi.advanceTimersByTimeAsync(1000);

      expect(errors).toEqual([]);
      expect(requests.map((r) => [r.start, r.end])).toEqual([[62n, 125n], [125n, 188n], [undefined, undefined]]);
      expect(times(controller.view)).toEqual(await answer(fakeTransport(source, ["a"]).transport, 0n, 1000n));
    });

    test("a reset inside a data listener during setViewport fetches nothing for the dropped viewport", async () => {
      const { controller, requests } = await loaded(undefined, { prefetchCap: 6 });
      const stop = controller.on("data", () => (stop(), controller.reset()));

      controller.setViewport(70, 132, 10);
      await vi.advanceTimersByTimeAsync(1000);

      expect(requests.map((r) => [r.start, r.end])).toEqual([[undefined, undefined]]); // the new overview only
    });

    test("an exception thrown by a listener is rethrown on its own, and the controller carries on", async () => {
      const rethrown: VoidFunction[] = [];
      const queue = vi.spyOn(globalThis, "queueMicrotask").mockImplementation((callback) => void rethrown.push(callback));
      try {
        const { controller, requests } = await loaded(undefined, { prefetchCap: 2 });
        const failure = new Error("listener bug");
        const errors: unknown[] = [];
        const views: View[] = [];
        controller.on("error", (error) => errors.push(error));
        controller.setViewport(70, 132, 10);
        controller.on("data", () => {
          throw failure;
        });
        controller.on("data", (view) => views.push(view));

        await vi.advanceTimersByTimeAsync(250);

        expect(errors).toEqual([]);
        expect(rethrown).toHaveLength(views.length);
        expect(() => rethrown[0]()).toThrow(failure);
        // Every tile arrived and was drawn, and prefetch (after the last one) went ahead.
        expect(requests.map((r) => [r.start, r.end])).toEqual([[62n, 125n], [125n, 188n], [0n, 63n], [187n, 250n]]);
        expect(views.at(-1)).toBe(controller.view);
      } finally {
        queue.mockRestore();
      }
    });
  });

  describe("invalid viewports are ignored", () => {
    test.each([
      [NaN, 132, 10],
      [70, Infinity, 10],
      [-Infinity, 132, 10],
      [132, 70, 10],
      [70, 132, 0],
      [70, 132, -10],
      [70, 132, NaN],
      [70, 132, Infinity],
    ])("setViewport(%s, %s, %s)", async (start, end, widthPx) => {
      const { controller, requests } = await loaded();
      await settle(controller, requests, 70, 132); // level-4 tiles 1 and 2
      const [view, before] = [controller.view, requests.length];
      let data = 0;
      controller.on("data", () => data++);

      controller.setViewport(start, end, widthPx);
      await vi.advanceTimersByTimeAsync(250);

      expect([data, requests.length, controller.view]).toEqual([0, before, view]);
    });
  });

  describe("destroy", () => {
    test("aborts the tiles in flight; afterwards nothing is fetched or emitted", async () => {
      const { controller, requests, aborted } = await loaded(fakeTransport(source, ["a"], undefined, 1000));
      await vi.advanceTimersByTimeAsync(1000); // the overview
      await settle(controller, requests, 70, 132); // level-4 tiles 1 and 2 in flight
      const events: unknown[] = [];
      for (const event of ["data", "error", "reset"] as const) controller.on(event, () => events.push(event));
      const before = requests.length;

      controller.destroy();
      controller.setViewport(300, 400, 10);
      controller.select({ signals: ["a"] });
      controller.reset();
      await vi.advanceTimersByTimeAsync(5000);

      expect(aborted.map((r) => [r.start, r.end])).toEqual([[62n, 125n], [125n, 188n]]);
      expect(requests.length).toBe(before);
      expect([events, controller.view, controller.timeUnit]).toEqual([[], undefined, undefined]);
    });

    test("inside a reset listener, nothing more is fetched", async () => {
      const { controller, requests } = await loaded();
      controller.on("reset", () => controller.destroy());

      controller.reset();
      await vi.advanceTimersByTimeAsync(1000);

      expect(requests).toEqual([]);
    });

    test("aborts the overview load under way", async () => {
      const { transport, requests, aborted } = fakeTransport(source, ["a"], undefined, 1000);
      const controller = new TileController({ transport, ...options });
      await vi.advanceTimersByTimeAsync(0);
      const events: unknown[] = [];
      for (const event of ["data", "error", "reset"] as const) controller.on(event, () => events.push(event));

      controller.destroy();
      controller.setViewport(70, 132, 10);
      await vi.advanceTimersByTimeAsync(5000);

      expect(aborted.map((r) => [r.start, r.end])).toEqual([[undefined, undefined]]);
      expect(requests).toHaveLength(1);
      expect([events, controller.view]).toEqual([[], undefined]);
    });
  });

  describe("deep levels", () => {
    // R = 2^40 with every t in the last 1000: level-35 tiles are 32 wide, hold at most 33 rows, and come back raw.
    const E = 2n ** 40n;
    const deep: Row[] = [{ t: 0n, a: 0 }, ...Array.from({ length: 1000 }, (_, k) => ({ t: E - 999n + BigInt(k), a: k }))];
    const e = Number(E);

    test("tile indices past 2^31 keep their parents and raw ancestors", async () => {
      const { controller, requests } = await loaded(fakeTransport(deep, ["a"]), { prefetchCap: 6 });

      // span 32 → ideal log2(2^40 / 32) = 35: tiles 2^35 - 4 and 2^35 - 3.
      expect(await settle(controller, requests, e - 100, e - 68)).toEqual([
        [E - 128n, E - 96n], // visible level-35 tiles
        [E - 96n, E - 64n],
        [E - 160n, E - 128n], // neighbours
        [E - 64n, E - 32n],
        [E - 128n, E - 64n], // their level-34 parent; no level-36 children under the raw tiles
      ]);

      // span 4 → level 38: tiles [E - 120, E - 116] and [E - 116, E - 112] lie under raw level-35 tile 2^35 - 4,
      // so nothing is requested and that tile serves them.
      expect(await settle(controller, requests, e - 120, e - 116)).toEqual([]);
      expect(between(times(controller.view), e - 120, e - 112)).toEqual(range(e - 120, e - 112));
    });

    test("the visible tiles are found exactly even where times exceed float precision", async () => {
      // R = 2^20 from S = 2^60 + 123, which a float rounds to 2^60. span 1024 → ideal level 10, tiles 1024 wide:
      // the viewport starts 901 into tile 0 and ends 901 into tile 1.
      const S = 2n ** 60n + 123n;
      const rows = Array.from({ length: 1025 }, (_, k) => ({ t: S + 1024n * BigInt(k), a: k }));
      const { controller, requests } = await loaded(fakeTransport(rows, ["a"]));

      expect(await settle(controller, requests, 2 ** 60 + 1024, 2 ** 60 + 2048)).toEqual([
        [S, S + 1024n],
        [S + 1024n, S + 2048n],
      ]);
    });

    test("levels stop where tile indices would pass 2^53, so every tile stays inside the source", async () => {
      const end = 2n ** 62n;
      const rows = [{ t: 0n, a: 0 }, ...Array.from({ length: 100 }, (_, k) => ({ t: end - 99n + BigInt(k), a: k }))];
      const { controller, requests } = await loaded(fakeTransport(rows, ["a"]));

      const windows = await settle(controller, requests, Number(end) - 10, Number(end));

      expect(windows).toEqual([[end - 1024n, end]]); // level 52, the deepest: tiles 2^10 wide
    });
  });

  describe("raw tiles", () => {
    test("no tile beneath a raw tile is requested or prefetched; the raw tile serves it", async () => {
      const { controller, requests } = await loaded(undefined, { prefetchCap: 6 });

      // Level-5 tiles hold at most 33 rows, so they come back raw.
      expect(await settle(controller, requests, 100, 131)).toEqual([
        [93n, 125n], // visible level-5 tiles 3 and 4
        [125n, 157n],
        [62n, 94n], // neighbours 2 and 5
        [156n, 188n],
        [62n, 125n], // level-4 parents 1 and 2; no level-6 children
        [125n, 188n],
      ]);

      // span 10 → ideal log2(100) = 6.64 → level 7: tiles 12, 13 and 14 [93, 118] lie under raw level-5 tile 3,
      // and so do their neighbours, parents and children, so nothing is requested.
      expect(await settle(controller, requests, 100, 110)).toEqual([]);
      expect(between(times(controller.view), 93, 118)).toEqual(range(93, 118));
    });

    test("a raw tile in a data gap does not stop another region from reaching deeper levels", async () => {
      // Every t in 0..499, then only 750 and 1000: level-2 tiles 2 [500, 750] and 3 [750, 1000] hold a few rows each.
      const gappy = source.filter(({ t }) => t < 500n || t === 750n || t === 1000n);
      const { controller, requests } = await loaded(fakeTransport(gappy, ["a"]));

      // span 300 → ideal log2(3.33) = 1.74 → level 2: tiles 2 and 3 come back raw.
      expect(await settle(controller, requests, 600, 900)).toEqual([[500n, 750n], [750n, 1000n]]);

      // span 31 → level 5: tiles 3 [93, 125] and 4 [125, 157] are under no raw tile, so they are requested.
      expect(await settle(controller, requests, 100, 131)).toEqual([[93n, 125n], [125n, 157n]]);
    });

    test("a raw overview is the whole source: nothing more is requested", async () => {
      const { controller, requests } = await loaded(fakeTransport(source.slice(0, 40), ["a"]), { prefetchCap: 6 });

      expect(await settle(controller, requests, 10, 12)).toEqual([]);
      expect(times(controller.view)).toEqual(range(0, 39));
    });
  });
});
