// measure-real-app.ts - measures the running desktop app with the board capture set's own measurer.
//
// The capture set (`e2e-live/board.capture.ts`) runs in Chromium. The app people install runs in
// WebKitGTK. This tool takes the same captures from the real binary, so the two engines can be
// compared cell by cell: for each zoom it sets the camera through the shipped controls, holds the
// render clock, reads the capture facts, captures the X display's root window, crops it to the
// webview and runs the same measuring and grading functions the capture set's grading project uses
// (`boardMeasure.ts`, with `{ dpr, aa, zoom }` as the cell, `aa` read off the live WebGL context).
// Where the board overflows the webview it pans through the same tile plan the capture set uses
// (`tilePlan`), so every subject is graded from a tile that holds it whole, as in CI.
//
// IT NEVER LAUNCHES THE APP. Start the self-contained binary yourself, on a private X display (an
// Xvfb server, with the GTK backend forced to X11 so no window opens anywhere else), with WebKit's
// inspector server bound to 127.0.0.1 on a free port (the WebKitGTK environment variable that turns
// on its HTTP inspector). While that variable is set, any local process can run script in the page,
// so set it only for the length of a walk, and never commit a launcher that sets it.
//
// HOW IT TALKS TO THE APP. Through the inspector's WebSocket, with `Runtime.evaluate` wrapped in
// `Target.sendMessageToTarget` (the page's Runtime domain is only reachable through Target). The
// in-page functions it sends (`resetZoomInPage`, `ctrlWheelInPage`, `panWheelInPage`,
// `collectCaptureFacts`) are self-contained, so their source text is sent as is. The only writes it
// makes are the ones a user makes: the toolbar's Pause and Play, the zoom reset, wheels on the
// board canvas, and the render-clock pin the capture set also uses.
//
// HOW IT REACHES THE MEASURER. The support files use extensionless imports and pull SVG assets in
// through Vite's `?raw` suffix, which plain Node can't load, so they are loaded through a Vite
// server in middleware mode (no port, no HMR socket) and the server is closed at the end.
//
// Usage, from frontend/:
//   node scripts/measure-real-app.ts --port <inspector port> --display <:N> --origin <x,y> \
//     --zooms <list> --out <dir> [--reload] [--camera-from <manifest.json>]
//
//   --origin  the webview's top-left corner in the root window, in device px
//   --zooms   comma-separated: `boot`, `fullscreen-boot`, numbers, or `all` for the capture set's zooms
//   --reload  reload the page first, so the board's own fit runs at the window's current size
//   --camera-from <manifest.json>
//             after each numbered zoom lands, pan so tile 0's camera equals that capture-set
//             manifest's tile 0 camera at the same zoom, and take the manifest's tiles in place
//             of this page's own tile plan. Where the two engines' fits or chrome sizes differ,
//             the numbered zooms and the tiles otherwise sit at different pans, and a hard edge
//             then lands on a different sub-pixel phase; matching the cameras leaves only the
//             engine's own drawing as a difference. The boot zoom is always the app's own fit.
//   --items   after the board zooms, play until item dots are on the belts, hold them with one
//             Step and capture the dot zooms again, graded for dot-in-cell only (the capture set's
//             items pass). Without it the walk holds a drained board and dot-in-cell has no subject.
//   --rings <hover>,<select>
//             then the capture set's rings pass: Step to a tick where a machine reads FAULTED,
//             click machine <select> to select it and, at each rings zoom, pan the three machines
//             into the free canvas and rest the pointer on machine <hover>, with the render clock
//             pinned near the top of the alert ring's blink. Graded for overlay-rings and
//             alert-ring only. The click and the pointer are real X input on `--display` (xdotool),
//             so only ever point this at a private display. With --camera-from the rings tiles take
//             the manifest's rings cameras, boot included.
//
// Writes `<out>/z-<zoom>-t<tile>.png` (the root window), `<out>/z-<zoom>-t<tile>.facts.json` and
// `<out>/results.json`: one entry per pass and zoom with the camera, ratio, backing and client size,
// the live WebGL attributes, a verdict per property and every tile's measurements. Items and rings
// captures are named `z-<zoom>-items-t<tile>` and `z-<zoom>-rings-t<tile>`.

import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'playwright-core/lib/utilsBundle';
import { createServer, type ViteDevServer } from 'vite';
import type * as BoardMeasure from '../e2e-live/support/boardMeasure';
import type * as CaptureFactsModule from '../e2e-live/support/captureFacts';
import type * as CaptureMatrix from '../e2e-live/support/captureMatrix';
import type * as CaptureZoom from '../e2e-live/support/captureZoom';
import type * as Geometry from '../shared/geometry';

const FRONTEND_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------

const argv = process.argv.slice(2);
function flag(name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : undefined;
}
function usage(why: string): never {
  console.error(`measure-real-app: ${why}`);
  console.error(
    'usage: node scripts/measure-real-app.ts --port <n> --display <:N> --origin <x,y> --zooms <list> --out <dir> [--reload] [--camera-from <manifest.json>] [--items] [--rings <hover>,<select>]',
  );
  process.exit(2);
}

const port = Number(flag('port'));
const display = flag('display') ?? '';
const originArg = (flag('origin') ?? '').split(',').map(Number);
const zoomsArg = flag('zooms') ?? '';
const outDir = resolve(flag('out') ?? '');
const reload = argv.includes('--reload');
const cameraFrom = flag('camera-from');
const itemsPass = argv.includes('--items');
const ringsArg = flag('rings');
const ringIds = ringsArg === undefined ? null : ringsArg.split(',').map(Number);
if (ringIds !== null && (ringIds.length !== 2 || !ringIds.every((n) => Number.isInteger(n) && n >= 0) || ringIds[0] === ringIds[1])) {
  usage('--rings must be two different machine ids, <hover>,<select>');
}
if (!Number.isInteger(port) || port <= 0) usage('--port must be a positive integer');
if (!/^:\d+$/.test(display)) usage('--display must look like :N');
if (originArg.length !== 2 || !originArg.every((n) => Number.isInteger(n) && n >= 0)) usage('--origin must be two whole numbers, x,y');
if (zoomsArg === '') usage('--zooms is required');
if (flag('out') === undefined) usage('--out is required');
const origin = { x: originArg[0], y: originArg[1] };

/** How long one inspector call may take before the walk stops. */
const EVAL_TIMEOUT_MS = 20_000;
/** The spacing of the two camera reads that must agree before a capture. */
const SETTLE_GAP_MS = 250;
/** How long the camera, the tick and the render loop each get to settle. */
const SETTLE_LIMIT_MS = 15_000;
/** How close a pan must land to where the tile plan put the board, in CSS px. */
const PAN_TOLERANCE = 1e-6;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// The inspector client
// ---------------------------------------------------------------------------

interface Inspector {
  evaluate<T>(expression: string): Promise<T>;
  close(): void;
}

async function connectInspector(): Promise<Inspector> {
  const listing = await (await fetch(`http://127.0.0.1:${port}/`)).text();
  const path = /\/socket\/\d+\/\d+\/WebPage/.exec(listing)?.[0];
  if (path === undefined) throw new Error(`no WebPage socket listed at http://127.0.0.1:${port}/`);
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`);
  let targetId: string | null = null;
  let nextOuter = 1;
  let nextInner = 100;
  const pending = new Map<number, (inner: { error?: unknown; result: { wasThrown?: boolean; result: { value?: unknown; description?: string } } }) => void>();
  let targetReady: (id: string) => void = () => undefined;
  const ready = new Promise<string>((r) => {
    targetReady = r;
  });
  ws.onmessage = (m: MessageEvent) => {
    const msg = JSON.parse(String(m.data));
    if (msg.method === 'Target.targetCreated' && targetId === null) {
      targetId = msg.params.targetInfo.targetId as string;
      targetReady(targetId);
    }
    if (msg.method === 'Target.dispatchMessageFromTarget') {
      const inner = JSON.parse(msg.params.message);
      const p = pending.get(inner.id);
      if (p !== undefined) {
        pending.delete(inner.id);
        p(inner);
      }
    }
  };
  await new Promise<void>((res, rej) => {
    ws.onopen = () => res();
    ws.onerror = () => rej(new Error('inspector WebSocket error'));
  });
  await Promise.race([ready, sleep(EVAL_TIMEOUT_MS).then(() => Promise.reject(new Error('no Target.targetCreated from the inspector')))]);
  return {
    evaluate<T>(expression: string): Promise<T> {
      return new Promise<T>((res, rej) => {
        const id = nextInner++;
        const timer = setTimeout(() => {
          pending.delete(id);
          rej(new Error(`Runtime.evaluate timed out: ${expression.slice(0, 80)}`));
        }, EVAL_TIMEOUT_MS);
        pending.set(id, (inner) => {
          clearTimeout(timer);
          if (inner.error !== undefined) return rej(new Error(JSON.stringify(inner.error)));
          if (inner.result.wasThrown === true) return rej(new Error(`the page threw: ${inner.result.result.description ?? JSON.stringify(inner.result.result)}`));
          res(inner.result.result.value as T);
        });
        ws.send(
          JSON.stringify({
            id: nextOuter++,
            method: 'Target.sendMessageToTarget',
            params: { targetId, message: JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }) },
          }),
        );
      });
    },
    close: () => ws.close(),
  };
}

/** The expression that calls a self-contained in-page function with JSON arguments. */
function call(fn: (...a: never[]) => unknown, ...args: unknown[]): string {
  return `(${fn.toString()})(${args.map((a) => JSON.stringify(a)).join(', ')})`;
}

// ---------------------------------------------------------------------------
// In-page reads and writes
// ---------------------------------------------------------------------------

interface Camera {
  x: number;
  y: number;
  scale: number;
}

const CAMERA = 'window.__fabrico.camera()';
const TICK = 'window.__fabrico.scene().tick';
const TICKER_TIME = 'window.__fabrico.tickerTime()';
const READY = `(() => { const h = window.__fabrico; if (!h || typeof h.scene !== 'function') return 0; return h.scene().nodes.length; })()`;
const TRANSPORT_LABEL = `(() => { const b = Array.from(document.querySelectorAll('button')).find((e) => /^(Play|Pause)$/.test(e.getAttribute('aria-label') ?? '')); return b ? b.getAttribute('aria-label') : null; })()`;
const TRANSPORT_CLICK = `(() => { const b = Array.from(document.querySelectorAll('button')).find((e) => /^(Play|Pause)$/.test(e.getAttribute('aria-label') ?? '')); if (!b) throw new Error('no Play/Pause control in the toolbar'); b.click(); return b.getAttribute('aria-label'); })()`;
const VIEW = '({ dpr: window.devicePixelRatio, inner: { width: window.innerWidth, height: window.innerHeight } })';
const STEP_BUTTON = `Array.from(document.querySelectorAll('button')).find((e) => e.getAttribute('aria-label') === 'Step')`;
const STEP_CLICK = `(() => { const b = ${STEP_BUTTON}; if (!b) throw new Error('no Step control in the toolbar'); b.click(); return true; })()`;
const STEP_CENTRE = `(() => { const b = ${STEP_BUTTON}; if (!b) throw new Error('no Step control in the toolbar'); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`;
const DOT_COUNT = 'window.__fabrico.itemDots().length';
const FAULTED = '(() => { const s = window.__fabrico.scene(); return { tick: s.tick, ids: s.nodes.filter((n) => n.state === 2).map((n) => n.id) }; })()';
const SELECTED = 'window.__fabrico.selectedNode()';

/** Item dots the items pass waits for before it holds the board (the capture set's `ITEMS_PASS_MIN_DOTS`). */
const ITEMS_MIN_DOTS = 12;
/** How long the items pass waits for them while the board plays. */
const ITEMS_WAIT_MS = 60_000;
/** Steps tried while looking for a FAULTED tick (the capture set's `FAULT_STEP_BOUND`). */
const FAULT_STEP_BOUND = 400;
/** Model state byte for a faulted machine. */
const STATE_FAULTED = 2;
/** Room kept around the rings machines when they are panned into the free canvas, world px and CSS px (`board.capture.ts`). */
const RINGS_ROOM_WORLD = 20;
const RINGS_ROOM_CSS = 12;

const sameCamera = (a: Camera, b: Camera) => a.x === b.x && a.y === b.y && a.scale === b.scale;

/** Wait until two reads `gap` ms apart agree, and answer the agreed value. */
async function settled<T>(read: () => Promise<T>, same: (a: T, b: T) => boolean, what: string, gap = SETTLE_GAP_MS): Promise<T> {
  const until = Date.now() + SETTLE_LIMIT_MS;
  let last = await read();
  for (;;) {
    await sleep(gap);
    const now = await read();
    if (same(last, now)) return now;
    if (Date.now() > until) throw new Error(`${what} did not settle within ${SETTLE_LIMIT_MS} ms (last two reads ${JSON.stringify(last)} and ${JSON.stringify(now)})`);
    last = now;
  }
}

/**
 * Render health on a held board: the ticker finishes new frames while the tick stays put. A dead
 * renderer would leave every model read correct and the capture stale, so this runs before each one.
 */
async function expectRenderLoopAlive(page: Inspector, heldTick: number, label: string): Promise<void> {
  const t0 = await page.evaluate<number>(TICKER_TIME);
  const until = Date.now() + SETTLE_LIMIT_MS;
  const seen = new Set<number>([t0]);
  while (seen.size < 3) {
    if (Date.now() > until) throw new Error(`${label}: the render loop did not finish two new frames within ${SETTLE_LIMIT_MS} ms`);
    await sleep(20);
    seen.add(await page.evaluate<number>(TICKER_TIME));
  }
  const tick = await page.evaluate<number>(TICK);
  if (tick !== heldTick) throw new Error(`${label}: the board moved off the held tick (${heldTick} to ${tick})`);
}

// ---------------------------------------------------------------------------
// Capture
// ---------------------------------------------------------------------------

/** Capture the X root window to `file` and answer it decoded. */
function captureRoot(file: string): { width: number; height: number; data: Uint8Array } {
  const r = spawnSync('import', ['-window', 'root', '-display', display, file], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`import -window root failed (exit ${r.status}): ${r.stderr}`);
  const png = PNG.sync.read(readFileSync(file));
  return { width: png.width, height: png.height, data: png.data };
}

/** The webview's part of a root capture: `width` by `height` device px from `origin`. */
function crop(image: { width: number; height: number; data: Uint8Array }, width: number, height: number) {
  const w = Math.min(width, image.width - origin.x);
  const h = Math.min(height, image.height - origin.y);
  if (w <= 0 || h <= 0) throw new Error(`the origin ${origin.x},${origin.y} lies outside the ${image.width}x${image.height} root capture`);
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const from = ((origin.y + y) * image.width + origin.x) * 4;
    data.set(image.data.subarray(from, from + w * 4), y * w * 4);
  }
  return { width: w, height: h, data };
}

/**
 * Move the X pointer on `--display` to a point given in page CSS px, and click there if asked.
 * Real input on the private display: the app sees the same pointer events a user's mouse makes.
 */
function pointerTo(css: { x: number; y: number }, dpr: number, click = false): void {
  const x = Math.round(origin.x + css.x * dpr);
  const y = Math.round(origin.y + css.y * dpr);
  const args = ['mousemove', '--sync', String(x), String(y), ...(click ? ['click', '1'] : [])];
  const r = spawnSync('xdotool', args, { encoding: 'utf8', env: { ...process.env, DISPLAY: display } });
  if (r.status !== 0) throw new Error(`xdotool ${args.join(' ')} failed (exit ${r.status}): ${r.stderr}`);
}

// ---------------------------------------------------------------------------
// The walk
// ---------------------------------------------------------------------------

interface Verdict {
  /** True where a requirement promises the property at this zoom (the capture set grades it). */
  graded: boolean;
  pass: boolean;
  offenders: string[];
  unmeasured: string[];
  explain: string;
}

async function main(): Promise<void> {
  mkdirSync(outDir, { recursive: true });
  const vite: ViteDevServer = await createServer({
    root: FRONTEND_DIR,
    appType: 'custom',
    logLevel: 'error',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  });
  let page: Inspector | null = null;
  let pinned = false;
  let pausedHere = false;
  try {
    const bm = (await vite.ssrLoadModule('/e2e-live/support/boardMeasure.ts')) as typeof BoardMeasure;
    const cf = (await vite.ssrLoadModule('/e2e-live/support/captureFacts.ts')) as typeof CaptureFactsModule;
    const cm = (await vite.ssrLoadModule('/e2e-live/support/captureMatrix.ts')) as typeof CaptureMatrix;
    const cz = (await vite.ssrLoadModule('/e2e-live/support/captureZoom.ts')) as typeof CaptureZoom;
    const geo = (await vite.ssrLoadModule('/shared/geometry.ts')) as typeof Geometry;

    const zooms: CaptureMatrix.CaptureZoom[] =
      zoomsArg === 'all'
        ? [...cm.CAPTURE_ZOOMS]
        : zoomsArg.split(',').map((t) => {
            if (t === 'boot') return 'boot';
            if (t === 'fullscreen-boot') return cm.FULLSCREEN_BOOT_ZOOM;
            const n = Number(t);
            if (!Number.isFinite(n) || n <= 0) usage(`unknown zoom ${JSON.stringify(t)}`);
            return n;
          });

    const matchCameras: CaptureMatrix.CaptureManifest | null =
      cameraFrom === undefined ? null : (JSON.parse(readFileSync(resolve(cameraFrom), 'utf8')) as CaptureMatrix.CaptureManifest);
    const manifestTiles = (pass: CaptureMatrix.CapturePass, zoom: CaptureMatrix.CaptureZoom) =>
      matchCameras?.entries.filter((e) => e.cell.zoom === zoom && e.pass === pass).sort((a, b) => a.tile - b.tile);

    page = await connectInspector();
    if (reload) {
      await page.evaluate('(location.reload(), true)');
      page.close();
      await sleep(3000);
      page = await connectInspector();
    }
    const p = page;
    await settled(() => p.evaluate<number>(READY), (a, b) => a > 0 && a === b, 'the board loading');
    const bootCamera = await settled(() => p.evaluate<Camera>(CAMERA), sameCamera, 'the boot camera');

    const settleCamera = (what: string) => settled(() => p.evaluate<Camera>(CAMERA), sameCamera, what);
    /** Hold the board on the tick it rests on now and pin the render clock there (or at `clock`). */
    const hold = async (what: string, clock?: (tick: number) => number): Promise<number> => {
      if ((await p.evaluate<string | null>(TRANSPORT_LABEL)) !== 'Play') throw new Error(`${what}: the toolbar does not offer Play, so the board isn't held`);
      const tick = await settled(() => p.evaluate<number>(TICK), (a, b) => a === b, `${what}: the host tick`, 200);
      await p.evaluate(`window.__fabrico.pinClock(${clock === undefined ? tick : clock(tick)})`);
      pinned = true;
      return tick;
    };
    const unpin = async () => {
      await p.evaluate('window.__fabrico.pinClock(null)');
      pinned = false;
    };
    /** Pan the board by (dx, dy) CSS px on screen through the wheel's pan branch, and check where it landed. */
    const panBy = async (dx: number, dy: number, what: string): Promise<Camera> => {
      const before = await p.evaluate<Camera>(CAMERA);
      if (dx === 0 && dy === 0) return before;
      // A pan wheel moves the board by minus its delta (the pan branch of the wheel handler).
      await p.evaluate(call(cz.panWheelInPage, { dx: -dx, dy: -dy }));
      const cam = await settleCamera(`${what}: the pan`);
      const off = Math.max(Math.abs(cam.x - (before.x + dx)), Math.abs(cam.y - (before.y + dy)));
      if (cam.scale !== before.scale || off > PAN_TOLERANCE) throw new Error(`${what}: the pan landed ${off} CSS px off, scale ${cam.scale}`);
      return cam;
    };
    /** Reset the zoom and wheel to `scale` about the board's centre, through the shipped controls. */
    const zoomTo = async (scale: number, what: string): Promise<Camera> => {
      await p.evaluate(call(cz.resetZoomInPage));
      let cam = await settleCamera(`${what}: the reset`);
      const nodes = await p.evaluate<[number, number][][]>('window.__fabrico.scene().nodes.map((n) => n.cells)');
      const cells = nodes.flat();
      const xs = cells.map(([x]) => x);
      const ys = cells.map(([, y]) => y);
      const wx = ((Math.min(...xs) + Math.max(...xs) + 1) * geo.CELL) / 2;
      const wy = ((Math.min(...ys) + Math.max(...ys) + 1) * geo.CELL) / 2;
      const at = { x: wx * cam.scale + cam.x, y: wy * cam.scale + cam.y };
      for (let wheel = 0; wheel < 2 && Math.abs(cam.scale - scale) > cz.ZOOM_TOLERANCE; wheel++) {
        await p.evaluate(call(cz.ctrlWheelInPage, { x: at.x, y: at.y, dy: cz.wheelDeltaFor(scale, cam.scale) }));
        cam = await settleCamera(`${what}: the wheel`);
      }
      if (Math.abs(cam.scale - scale) > cz.ZOOM_TOLERANCE) throw new Error(`${what}: the camera reads ${cam.scale} after a reset and two wheels`);
      return cam;
    };
    /** Pan so the camera equals `want` (a manifest's camera at the same scale). */
    const panOnto = async (want: Camera, what: string): Promise<Camera> => {
      const cam = await p.evaluate<Camera>(CAMERA);
      return panBy(want.x - cam.x, want.y - cam.y, `${what}: the matching pan`);
    };

    // Pause from the toolbar and hold the render clock on the tick the host stopped on.
    if ((await p.evaluate<string | null>(TRANSPORT_LABEL)) === 'Pause') {
      await p.evaluate(TRANSPORT_CLICK);
      pausedHere = true;
    }
    const pausedAt = await hold('the boot pause');

    const view = await p.evaluate<{ dpr: number; inner: { width: number; height: number } }>(VIEW);
    const viewport = view.inner;
    const cropW = Math.round(viewport.width * view.dpr);
    const cropH = Math.round(viewport.height * view.dpr);
    console.log(`WALK dpr=${view.dpr} inner=${viewport.width}x${viewport.height} crop=${cropW}x${cropH} at ${origin.x},${origin.y} boot scale=${bootCamera.scale} paused at tick ${pausedAt}`);

    type Record_ = BoardMeasure.TileRecord & { tile: number; png: string; camera: Camera };
    const results: unknown[] = [];

    /** Capture and measure one tile at the camera the page holds now. */
    const captureTile = async (
      label: string,
      png: string,
      heldTick: number,
      camera: Camera,
      rings?: BoardMeasure.RingTargets,
    ): Promise<{ record: Record_; facts: CaptureFactsModule.CaptureFacts }> => {
      await expectRenderLoopAlive(p, heldTick, label);
      const root = captureRoot(join(outDir, png));
      const facts = await p.evaluate<CaptureFactsModule.CaptureFacts>(call(cf.collectCaptureFacts));
      if (!sameCamera(facts.camera, camera)) throw new Error(`${label}: the camera moved between the pan and the capture`);
      if (facts.tick !== heldTick) throw new Error(`${label}: the board left the held tick`);
      writeFileSync(join(outDir, png.replace(/\.png$/, '.facts.json')), `${JSON.stringify(facts)}\n`);
      const image = crop(root, cropW, cropH);
      return { record: { tile: Number(/-t(\d+)\.png$/.exec(png)?.[1]), png, camera: facts.camera, ...bm.measureTileProperties(image, facts, rings) }, facts };
    };

    /** Grade `properties` over a zoom's tiles and record the entry. */
    const record = (pass: CaptureMatrix.CapturePass, zoom: CaptureMatrix.CaptureZoom, zoomCamera: Camera, first: CaptureFactsModule.CaptureFacts, records: Record_[], properties: readonly CaptureMatrix.PropertyId[], extra: object = {}) => {
      const zid = cm.zoomId(zoom);
      // The cell's label follows the live context, never an assumption about the build: a binary
      // whose context has antialiasing on is the `shipped` cell, and one with it off (a binary
      // built before antialiasing shipped) is the `off` cell, so its declared rows are the off
      // boot's (`gradeCell` picks the rule from every tile's `gl.antialias` too). A context that
      // reports neither is refused.
      if (typeof first.gl.antialias !== 'boolean') throw new Error(`zoom=${zid}: the WebGL context reports antialias ${String(first.gl.antialias)}, so the walk can't say which rule grades it`);
      const cell: CaptureMatrix.CaptureCell = { dpr: first.dpr, aa: first.gl.antialias ? 'shipped' : 'off', zoom };
      const verdicts: Record<string, Verdict> = {};
      for (const property of properties) {
        const g = bm.gradeCell(property, cell, records);
        verdicts[property] = {
          graded: cm.propertyGradedAt(property, zoom),
          pass: g.offenders.length === 0,
          offenders: g.offenders.map((o) => o.key),
          unmeasured: g.offenders.filter((o) => o.unmeasured).map((o) => o.key),
          explain: g.explain,
        };
      }
      results.push({
        pass,
        zoom,
        zoomId: zid,
        bootScale: bootCamera.scale,
        camera: zoomCamera,
        cameraMatched: matchCameras !== null && (zoom !== 'boot' || pass === 'rings'),
        dpr: first.dpr,
        backing: first.backing,
        client: first.client,
        inner: viewport,
        gl: first.gl,
        tick: first.tick,
        ...extra,
        tiles: records.length,
        overflows: records.length > 1,
        verdicts,
        measurements: records,
      });
      writeFileSync(join(outDir, 'results.json'), `${JSON.stringify(results, null, 2)}\n`);
      const summary = properties.map((pr) => `${pr}=${verdicts[pr].pass ? 'pass' : `fail(${verdicts[pr].offenders.length})`}${verdicts[pr].graded ? '' : '*'}`).join(' ');
      console.log(`WALK_ZOOM ${pass} ${zid} scale=${zoomCamera.scale} tiles=${records.length}${records.length > 1 ? ' (tiled)' : ''} ${summary}`);
    };

    /** The board and items passes: land the zoom, cover the board with the tile plan, measure, grade. */
    const walkBoardZoom = async (pass: 'board' | 'items', zoom: CaptureMatrix.CaptureZoom, heldTick: number, properties: readonly CaptureMatrix.PropertyId[]) => {
      const zid = cm.zoomId(zoom);
      const tag = pass === 'board' ? '' : `-${pass}`;
      let zoomCamera: Camera;
      if (zoom === 'boot') {
        zoomCamera = await p.evaluate<Camera>(CAMERA);
        if (!sameCamera(zoomCamera, bootCamera)) throw new Error(`zoom=boot: the camera is no longer the boot camera; ask for boot first`);
      } else {
        zoomCamera = await zoomTo(zoom, `${pass} zoom=${zid}`);
        const tiles = manifestTiles(pass, zoom);
        if (matchCameras !== null && (tiles === undefined || tiles.length === 0)) throw new Error(`${pass} zoom=${zid}: --camera-from has no ${pass} tile at this zoom`);
        if (tiles !== undefined && tiles.length > 0) zoomCamera = await panOnto(tiles[0].camera, `${pass} zoom=${zid}`);
      }
      let plan: CaptureZoom.TileOffset[] = [{ dx: 0, dy: 0 }];
      let atTile: CaptureZoom.TileOffset = { dx: 0, dy: 0 };
      const records: Record_[] = [];
      let first: CaptureFactsModule.CaptureFacts | null = null;
      for (let tile = 0; tile < plan.length; tile++) {
        const label = `${pass} zoom=${zid} tile=${tile}`;
        let camera = zoomCamera;
        if (tile > 0) {
          const want = plan[tile];
          camera = await panBy(want.dx - atTile.dx, want.dy - atTile.dy, label);
          atTile = want;
          const off = Math.max(Math.abs(camera.x - (zoomCamera.x + want.dx)), Math.abs(camera.y - (zoomCamera.y + want.dy)));
          if (off > PAN_TOLERANCE) throw new Error(`${label}: the pan landed ${off} CSS px off the tile plan`);
        }
        const { record: r, facts } = await captureTile(label, `z-${zid}${tag}-t${tile}.png`, heldTick, camera);
        records.push(r);
        if (tile === 0) {
          first = facts;
          const tiles = manifestTiles(pass, zoom);
          plan =
            tiles === undefined || zoom === 'boot'
              ? cz.tilePlan(facts, viewport)
              : tiles.map((e) => ({ dx: e.camera.x - tiles[0].camera.x, dy: e.camera.y - tiles[0].camera.y }));
        }
      }
      if (first === null) throw new Error(`${pass} zoom=${zid}: no tile captured`);
      record(pass, zoom, zoomCamera, first, records, properties);
    };

    // THE BOARD PASS: the drained board held at boot, every property but the dot and ring ones.
    const boardProperties = cm.PROPERTY_IDS.filter((pr) => pr !== 'dot-in-cell' && pr !== 'overlay-rings' && pr !== 'alert-ring');
    for (const zoom of zooms) await walkBoardZoom('board', zoom, pausedAt, boardProperties);

    // THE ITEMS PASS: play until dots are on the belts, hold them with one Step, grade dot-in-cell.
    if (itemsPass) {
      await unpin();
      if ((await p.evaluate<string | null>(TRANSPORT_LABEL)) === 'Play') await p.evaluate(TRANSPORT_CLICK);
      const until = Date.now() + ITEMS_WAIT_MS;
      let dots = 0;
      while ((dots = await p.evaluate<number>(DOT_COUNT)) < ITEMS_MIN_DOTS) {
        if (Date.now() > until) throw new Error(`items pass: only ${dots} item dots on the belts after ${ITEMS_WAIT_MS} ms of play`);
        await sleep(200);
      }
      await p.evaluate(STEP_CLICK);
      const itemsAt = await hold('items pass: the Step');
      console.log(`WALK_ITEMS held at tick ${itemsAt} with ${await p.evaluate<number>(DOT_COUNT)} dots`);
      for (const zoom of cm.MARKER_BOUND_ZOOMS) await walkBoardZoom('items', zoom, itemsAt, ['dot-in-cell']);
    }

    // THE RINGS PASS: a faulted tick, one machine selected by a real click, one under the real pointer.
    if (ringIds !== null) {
      const [hoverId, selectId] = ringIds;
      await unpin();
      if ((await p.evaluate<string | null>(TRANSPORT_LABEL)) === 'Pause') await p.evaluate(TRANSPORT_CLICK);
      await settled(() => p.evaluate<number>(TICK), (a, b) => a === b, 'rings pass: the pause', 200);
      let faultTick = -1;
      let faultIds: number[] = [];
      for (let i = 0; i <= FAULT_STEP_BOUND; i++) {
        const s = await p.evaluate<{ tick: number; ids: number[] }>(FAULTED);
        if (s.ids.length > 0) {
          faultTick = s.tick;
          faultIds = s.ids;
          console.log(`WALK_RINGS faulted tick=${s.tick} after ${i} steps nodes=${s.ids.join(',')}`);
          break;
        }
        if (i === FAULT_STEP_BOUND) throw new Error(`rings pass: no machine read FAULTED within ${FAULT_STEP_BOUND} steps`);
        await p.evaluate(STEP_CLICK);
        await settled(() => p.evaluate<number>(TICK), (a, b) => a === b && a > s.tick, `rings pass: step ${i + 1}`, 100);
      }
      const faultId = faultIds[0];
      if (faultId === hoverId || faultId === selectId) throw new Error(`rings pass: machine ${faultId} faulted, which is also the hover or the select target`);
      const atFault = await p.evaluate<CaptureFactsModule.CaptureFacts>(call(cf.collectCaptureFacts));
      const nodeOf = (id: number) => {
        const n = atFault.nodes.find((m) => m.id === id);
        if (n === undefined) throw new Error(`rings pass: no machine ${id} on the board`);
        return n;
      };
      const worldBox = (n: CaptureFactsModule.CaptureNode) => {
        const xs = n.cells.map(([x]) => x);
        const ys = n.cells.map(([, y]) => y);
        return { x0: Math.min(...xs) * geo.CELL, y0: Math.min(...ys) * geo.CELL, x1: (Math.max(...xs) + 1) * geo.CELL, y1: (Math.max(...ys) + 1) * geo.CELL };
      };
      const fault = nodeOf(faultId);
      const select = nodeOf(selectId);
      const hover = nodeOf(hoverId);
      /** Pan so the machines sit centred in the canvas area chrome leaves free (`board.capture.ts` panToCentre). */
      const panToCentre = async (nodes: readonly CaptureFactsModule.CaptureNode[], what: string) => {
        const facts = await p.evaluate<CaptureFactsModule.CaptureFacts>(call(cf.collectCaptureFacts));
        const cam = facts.camera;
        const boxes = nodes.map(worldBox);
        const x0 = (Math.min(...boxes.map((b) => b.x0)) - RINGS_ROOM_WORLD) * cam.scale + cam.x - RINGS_ROOM_CSS;
        const y0 = (Math.min(...boxes.map((b) => b.y0)) - RINGS_ROOM_WORLD) * cam.scale + cam.y - RINGS_ROOM_CSS;
        const x1 = (Math.max(...boxes.map((b) => b.x1)) + RINGS_ROOM_WORLD) * cam.scale + cam.x + RINGS_ROOM_CSS;
        const y1 = (Math.max(...boxes.map((b) => b.y1)) + RINGS_ROOM_WORLD) * cam.scale + cam.y + RINGS_ROOM_CSS;
        const free = cz.freeCanvasArea(facts, viewport);
        const fits = x1 - x0 <= free.x1 - free.x0 && y1 - y0 <= free.y1 - free.y0;
        const dx = Math.round((free.x0 + free.x1) / 2 - (x0 + x1) / 2);
        const dy = Math.round((free.y0 + free.y1) / 2 - (y0 + y1) / 2);
        return { camera: await panBy(dx, dy, what), fits, clientRect: facts.clientRect };
      };
      const centreOnPage = (n: CaptureFactsModule.CaptureNode, camera: Camera, clientRect: CaptureFactsModule.CaptureRect) => {
        const b = worldBox(n);
        return { x: ((b.x0 + b.x1) / 2) * camera.scale + camera.x + clientRect.left, y: ((b.y0 + b.y1) / 2) * camera.scale + camera.y + clientRect.top };
      };

      // Select with a real click on the machine's centre at zoom 1, panned clear of the chrome first.
      await zoomTo(1, 'rings pass: before the select');
      const atOne = await panToCentre([select], 'rings pass: before the select');
      pointerTo(centreOnPage(select, atOne.camera, atOne.clientRect), view.dpr, true);
      await settled(() => p.evaluate<number | null>(SELECTED), (a, b) => a === b && a === selectId, `rings pass: the click selecting machine ${selectId}`);

      // Pin the render clock where the alert ring's blink is at its peak (`board.capture.ts` alertPeakClock).
      const interp = (await vite.ssrLoadModule('/src/render/interp.ts')) as typeof import('../src/render/interp');
      const blink = (await vite.ssrLoadModule('/src/render/faultBlink.ts')) as typeof import('../src/render/faultBlink');
      const ms = (await vite.ssrLoadModule('/src/render/layers/machineState.ts')) as typeof import('../src/render/layers/machineState');
      const ox = Math.min(...fault.cells.map(([x]) => x));
      const oy = Math.min(...fault.cells.map(([, y]) => y));
      let peak = { clock: faultTick, alpha: -1 };
      for (let n = faultTick; n < faultTick + blink.FRAMES * interp.SIM_TICKS_PER_FRAME; n++) {
        const alpha = ms.alertRingAlpha(interp.quantizedFrame(n), ox, oy);
        if (alpha > peak.alpha) peak = { clock: n, alpha };
      }
      await hold('rings pass: the faulted tick and the select', () => peak.clock);
      console.log(`WALK_RINGS fault=${faultId} select=${selectId} hover=${hoverId} pinClock=${peak.clock} alpha=${peak.alpha}`);
      const targets: BoardMeasure.RingTargets = { hover: hoverId, select: selectId, fault: faultId, faultAlpha: peak.alpha };

      for (const zoom of cm.RINGS_ZOOMS) {
        const zid = cm.zoomId(zoom);
        const tiles = manifestTiles('rings', zoom);
        if (matchCameras !== null && (tiles === undefined || tiles.length === 0)) throw new Error(`rings zoom=${zid}: --camera-from has no rings tile at this zoom`);
        const scale = tiles !== undefined && tiles.length > 0 ? tiles[0].camera.scale : zoom === 'boot' ? bootCamera.scale : zoom;
        const zoomCamera = await zoomTo(scale, `rings zoom=${zid}`);
        const all = [fault, select, hover];
        let groups: CaptureFactsModule.CaptureNode[][];
        let together: Awaited<ReturnType<typeof panToCentre>> | null = null;
        if (tiles !== undefined && tiles.length > 0) {
          groups = tiles.length === 1 ? [all] : all.map((n) => [n]);
        } else {
          together = await panToCentre(all, `rings zoom=${zid}: the pan to all three`);
          groups = together.fits ? [all] : all.map((n) => [n]);
        }
        const records: Record_[] = [];
        let first: CaptureFactsModule.CaptureFacts | null = null;
        for (let tile = 0; tile < groups.length; tile++) {
          const label = `rings zoom=${zid} tile=${tile}`;
          let camera: Camera;
          let clientRect: CaptureFactsModule.CaptureRect;
          if (tiles !== undefined && tiles.length > 0) {
            camera = await panOnto(tiles[tile].camera, label);
            clientRect = (await p.evaluate<CaptureFactsModule.CaptureFacts>(call(cf.collectCaptureFacts))).clientRect;
          } else if (together !== null && together.fits) {
            camera = together.camera;
            clientRect = together.clientRect;
          } else {
            const at = await panToCentre(groups[tile], `${label}: the pan`);
            camera = at.camera;
            clientRect = at.clientRect;
          }
          if (camera.scale !== zoomCamera.scale) throw new Error(`${label}: a pan changed the scale`);
          // Rest the real pointer on the hovered machine, clear of every nub's hit radius (the point
          // `board.capture.ts` rests it on), when this tile holds it, and on the Step control when
          // it doesn't, so a tile never shows a hover ring on some other machine.
          const holdsHover = groups[tile].includes(hover);
          if (holdsHover) {
            const hp = cz.hoverPoint(atFault, hover, camera.scale);
            pointerTo({ x: hp.x * camera.scale + camera.x + clientRect.left, y: hp.y * camera.scale + camera.y + clientRect.top }, view.dpr);
          } else pointerTo(await p.evaluate<{ x: number; y: number }>(STEP_CENTRE), view.dpr);
          const { record: r, facts } = await captureTile(label, `z-${zid}-rings-t${tile}.png`, faultTick, camera, targets);
          if (facts.selectedNode !== selectId) throw new Error(`${label}: machine ${selectId} is no longer selected (${String(facts.selectedNode)})`);
          if (facts.nodes.find((n) => n.id === faultId)?.state !== STATE_FAULTED) throw new Error(`${label}: machine ${faultId} no longer reads FAULTED`);
          // The app asked for the hover ring on the hovered machine's cell, and on no cell when the
          // pointer is off the board, as the capture set requires.
          const wantHover = holdsHover ? { cx: hover.cells[0][0], cy: hover.cells[0][1] } : null;
          if (JSON.stringify(facts.hoveredCell ?? null) !== JSON.stringify(wantHover)) throw new Error(`${label}: the hover ring is on ${JSON.stringify(facts.hoveredCell ?? null)}, not ${JSON.stringify(wantHover)}`);
          records.push(r);
          if (first === null) first = facts;
        }
        if (first === null) throw new Error(`rings zoom=${zid}: no tile captured`);
        record('rings', zoom, zoomCamera, first, records, ['overlay-rings', 'alert-ring'], { rings: targets, pinClock: peak.clock });
      }
    }
    console.log(`WALK_DONE ${results.length} entries written to ${join(outDir, 'results.json')} (* = not graded at that zoom by the capture set)`);
  } finally {
    if (page !== null) {
      const p = page;
      if (pinned) await p.evaluate('window.__fabrico.pinClock(null)').catch(() => undefined);
      if (pausedHere && (await p.evaluate<string | null>(TRANSPORT_LABEL).catch(() => null)) === 'Play') await p.evaluate(TRANSPORT_CLICK).catch(() => undefined);
      p.close();
    }
    await vite.close();
  }
}

main().catch((err: unknown) => {
  console.error(`measure-real-app: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
  process.exit(1);
});
