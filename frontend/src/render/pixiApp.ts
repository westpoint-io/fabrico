import { Application, Container, ParticleContainer, UPDATE_PRIORITY } from 'pixi.js';
import { createCamera, type Camera } from './camera';
import { createDprFollower } from './dprFollow';
import { cameraSnapOffset } from './cameraSnap';
import { antialiasForBoot } from './testAntialias';
import { createGridLayer } from './layers/grid';
import { createMachineLayer, type MachineLayer } from './layers/machines';
import { createBeltLayer, type BeltLayer } from './layers/belts';
import { SHIPPED_DOTS, createItemLayer, pixiDotPainter, type ItemLayer } from './layers/items';
import { createWireLayer, type WireLayer } from './layers/wires';
import { createOverlay, type OverlayApi } from './layers/overlay';
import { startRenderLoop } from './loop';
import { quantizedFrame } from './interp';
import { createSceneState, type SceneState } from './sceneState';
import { LOCKED_SKIN } from './synth/skins/locked';

/**
 * The per-layer Containers, bottom-to-top (Pattern 2). 07-09's gesture controller
 * and 07-08's loop attach to these via the scene handle.
 */
export interface SceneLayers {
  grid: Container;
  belts: Container;
  machines: Container;
  /** The item ParticleContainer (thousands-at-60fps batch path). */
  items: ParticleContainer;
  /**
   * The overhead electrical wire layer (WUI-01), SPLIT IN TWO since plan 66-05:
   * `cables` holds only the resting cable stroke, `terminals` holds the prong, the
   * nub, the endpoint inlet glyph and both comets. They are ADJACENT camera children
   * in that order, so the composite is byte-identical to the single Container they
   * replaced, and a future underlay is a one-line move of `cables` alone. See
   * `layers/wires.ts`'s `createWireLayer` docblock for the whole reason.
   */
  cables: Container;
  /** The wire terminals + comets (WUI-01, plan 66-05). Directly above `cables`. */
  terminals: Container;
  overlay: Container;
}

/**
 * The camera-composition view of {@link SceneLayers}: the same keys, each widened to
 * the base `Container`. DERIVED from `SceneLayers` by a mapped type rather than
 * restated as a second list of names, so the two can never drift apart. The widening
 * is deliberate: `ParticleContainer extends Container`, `composeCamera` uses nothing
 * but `addChild`, and that is what lets a GPU-free unit test pass seven tagged
 * stand-ins without faking a renderer capability.
 */
export type CameraLayers = { [K in keyof SceneLayers]: Container };

/**
 * THE camera z-order contract, as one callable statement.
 *
 * Bottom to top: grid < belts < items < machines < cables < terminals < overlay.
 * Items sit BELOW machines so dots slide under machine bodies at ingestion (D-16
 * locked contract); BOTH WIRE layers sit ABOVE machines so a cable reads as OVERHEAD
 * (crossing over a machine or a belt un-occluded) yet BELOW the board-drawn affordance
 * overlay so a selection or alert ring, a ghost or a DeleteControl always stays on top
 * (UI-SPEC z-order).
 *
 * `cables` and `terminals` are the split halves of the old single `wires` Container and
 * they are ADJACENT, in that order, so the composite is byte-identical to what shipped
 * before the split. The split exists so a future underlay is a one-line move of `cables`
 * below `machines`; the underlay is not taken (wires stay overhead).
 *
 * TWO LEVELS. The seven layers go on `snap`, and `snap` is the camera's only child. The
 * camera writes its pan unrounded, so without `snap` every edge on the board lands between
 * two screen pixels and shows a grey fringe with antialiasing on. `bootPixi` moves `snap`
 * each frame by `cameraSnapOffset`, which puts the drawn pan on a whole device pixel while
 * the camera keeps its exact pan for pointer math. Every layer moves together, so their
 * relative placement is the same as before.
 *
 * This call IS the z-order contract. Nothing else in the renderer states the layer order,
 * and reordering the arguments below changes what occludes what on a real board. It is
 * lifted out of `bootPixi` so a test can drive it: `bootPixi` can't run under vitest's
 * node environment (no window, no WebGL, and `createItemLayer` throws without a renderer).
 * `pixiApp.test.ts` drives THIS function and reads the resulting children by identity.
 */
export function composeCamera(camera: Container, snap: Container, l: CameraLayers): void {
  snap.addChild(l.grid, l.belts, l.items, l.machines, l.cables, l.terminals, l.overlay);
  camera.addChild(snap);
}

/**
 * The stable handle a booted Fabrico scene exposes. 07-09 drives `cam`
 * (screen↔cell) + `overlay` (ghost/route/selection); 07-08 feeds `sceneState`
 * with decoded packets and the Ticker loop draws it. The canvas is owned by Pixi
 * and never re-rendered by React (07-09's chrome floats over it).
 */
export interface SceneHandle {
  app: Application;
  /** Root camera Container (pan = position, zoom = scale). */
  camera: Container;
  /** Camera controller — screen↔world↔cell helpers for the overlay + 07-09. */
  cam: Camera;
  /** Per-layer Containers (bottom→top). */
  layers: SceneLayers;
  /** Overlay affordance draws (showGhost/showRoute/showSelection) for 07-09. */
  overlay: OverlayApi;
  /**
   * The machine layer itself, exposed for the SAME reason `overlay` is: it owns a
   * read-only paint probe (`loadGaugesPainted`) that only the layer can answer, and
   * `window.__fabrico.backedUpMarksPainted` delegates to it rather than duplicating the
   * bookkeeping in the App (71-06). Handing the layer over does not hand a Pixi object
   * to the page: the App reads a NUMBER off it and exposes a boolean.
   */
  machines: MachineLayer;
  /**
   * The belt layer itself, exposed for the SAME reason `machines` is: it owns a
   * read-only paint probe (`endInstructionsOn`) that only the layer can answer, and
   * `window.__fabrico.beltEndInstructionsOn` delegates to it rather than duplicating
   * the bookkeeping in the App (74-09). Handing the layer over does not hand a Pixi
   * object to the page: the App reads a NUMBER off it.
   */
  belts: BeltLayer;
  /**
   * The wire layer itself, exposed for the SAME reason `belts` is: it owns a read-only
   * plot probe (`rerouteMarkStrokes`, plan 75-06) that only the layer can answer, and
   * `window.__fabrico.rerouteMarkStrokes` delegates to it. The App reads a NUMBER off it.
   */
  wires: WireLayer;
  /**
   * The item layer itself, exposed for the SAME reason `belts` and `wires` are: it owns a
   * read-only plot probe (`plottedDots`, plan 77-02) that only the layer can answer, and
   * `window.__fabrico.itemDots` delegates to it. The App reads plain NUMBERS off it; no
   * Pixi object reaches the page.
   */
  items: ItemLayer;
  /** The mutable scene buffer 07-08 applies decoded packets into. */
  sceneState: SceneState;
  /** Force a one-shot redraw of the given (or internal) scene. */
  drawScene(scene?: SceneState): void;
  /**
   * MOTION-04 deterministic frame readout — the quantized MOTION-01 frame index of
   * the loop's effective render clock. Pass-through of `RenderLoop.frame()`; the
   * `window.__fabrico` probe surface reads it.
   */
  frame(): number;
  /**
   * MOTION-04 render-clock pin (production-inert) — pass-through of
   * `RenderLoop.pinClock`. Controls ONLY the render frame (a display concern);
   * never writes scene.tick / a command / the log (threat T-26-01).
   */
  pinClock(n: number | null): void;
  /**
   * SAFE-02 second reduced-motion gate — pass-through of `RenderLoop.pinOverlay`.
   * `pinOverlay(true)` quiets the overlay's wall-clock PULSES (the seam `pinClock`
   * deliberately does NOT cover); `pinOverlay(false)` restores them. Since Phase 64
   * it is a flag handed to `overlay.tick`, not a frozen timestamp fed in place of
   * the clock, so the reject flash and the alert TTL still expire under reduced
   * motion (D-25). It writes ONLY the overlay's motion flag — never scene.tick / a
   * command / the log (threat T-34-DET). The App matchMedia effect pins this
   * together with pinClock.
   */
  pinOverlay(frozen: boolean): void;
  /**
   * SLOT-04 trailing item-interpolation toggle (production-inert, D-10) - pass-through
   * of `RenderLoop.setItemInterpolation`, which is where the full argument lives. It
   * writes ONLY a render-side boolean the item layer reads when placing dots; never
   * scene.tick, a GridCommand or the log (threat T-62-15). Default OFF, so the shipped
   * draw is byte-identical to the pre-Phase-62 one.
   */
  setItemInterpolation(on: boolean): void;
  /**
   * Shows or hides the item layer (production-inert, on `pinClock`'s model). The board spec's
   * negative control hides it to show that its pixel check can fail while the model still
   * reports items. It writes ONLY the visibility of a render-side container; never scene.tick,
   * a GridCommand or the log. Visible by default, and nothing in the app calls it.
   */
  setItemLayerVisible(on: boolean): void;
  /**
   * SLOT-03 pre-Phase-62 tread-appearance override (production-inert, D-18) -
   * pass-through of `RenderLoop.setTreadAppearanceOverride`, which is where the full
   * argument lives. It writes ONLY a render-side number the belt layer reads when
   * deriving a march advance; never scene.tick, a GridCommand or the log (threat
   * T-62-15). NULL by default, so the shipped tread is the wire-derived one, and it
   * carries no figure of its own at any layer of this pass-through.
   */
  setTreadAppearanceOverride(pxPerTick: number | null): void;
  /**
   * This board's camera as a NEW plain object on every call (pan from the root Container,
   * zoom from `cam.worldScale()`). Each board answers for its own camera, so the app's
   * overlays and a page's read-only board read the board they sit on, not a page-wide
   * hook. Nothing returned is live, so it can't become a write path into the camera.
   */
  cameraSnapshot(): CameraSnapshot;
  /**
   * The render clock's pace, pass-through of `RenderLoop.setRenderPace`. A page's read-only
   * board calls it on every speed change so the belts and items keep up at 4x and glide at
   * 0.25x. Render-only, defaults to 1, and the app never calls it.
   */
  setRenderPace(speed: number): void;
  /** Stop the render loop + detach camera listeners. */
  stop(): void;
}

/**
 * A copy of one board's camera at the moment it was read: the root Container's pan in
 * canvas px and the uniform zoom. Plain numbers, so a reader holding it can't move the
 * camera.
 */
export interface CameraSnapshot {
  x: number;
  y: number;
  scale: number;
}

/** Backward-compatible alias (App.tsx imports `PixiScene`). */
export type PixiScene = SceneHandle;

/** What {@link bootPixi} needs from its caller. */
export interface BootOptions {
  /**
   * True for the app (drag pans, the wheel zooms). False for a read-only board on a page:
   * the camera attaches no pointer or wheel listener, so the page keeps its scroll.
   */
  interactive: boolean;
  /**
   * What the canvas sizes itself to. Pixi only re-reads it on a window `resize` event, so a
   * caller passing an element that changes size on its own has to call `app.resize()` itself
   * (a `ResizeObserver` on that element does it).
   */
  resizeTo: Window | HTMLElement;
  /**
   * A scene to draw instead of a fresh one. A board that comes back after its renderer was
   * destroyed passes the scene it kept, because the player only sends a keyframe at the start.
   */
  scene?: SceneState;
}

/**
 * Boot ONE Pixi v8 Application, build the layered camera scene + Ticker loop, and append
 * the canvas to `container` as the last step.
 *
 * v8 init is async (`await app.init`). The app passes its host div, which React renders
 * but never reconciles children into, and guards the StrictMode double-invoke with a
 * `disposed` flag (Pattern 1 / Pitfall 5): a disposed boot calls `app.destroy(true)`,
 * which removes the canvas again.
 */
export async function bootPixi(container: HTMLElement, opts: BootOptions): Promise<SceneHandle> {
  const app = new Application();
  await app.init({
    resizeTo: opts.resizeTo,
    // The canvas background reads the darkest ramp step (index 0) of the ONE locked
    // skin, so the void behind the floor belongs to the same data-driven world.
    background: LOCKED_SKIN.palette.ramp[0],
    // Antialiasing is on in every build, so belt corners, port nubs, rings and slanted
    // glyph strokes draw without a staircase. WebGL fixes antialiasing when it creates the
    // context, so the value is decided here, before `app.init` builds it; nothing can
    // change it afterwards. In the Vite dev server a URL flag turns it off, so the capture
    // set and the real-app walk can photograph the old look for a before and after;
    // `antialiasForBoot` ignores the URL in a built bundle.
    // roundPixels stays off for the whole scene. Item dots already snap their own
    // positions to device pixels in the item layer; a global snap would move the whole
    // scene in whole-pixel steps and kill the dots' smooth glide.
    antialias: antialiasForBoot(location.search),
    autoDensity: true,
    resolution: window.devicePixelRatio || 1,
  });

  // Follow a pixel-ratio change without a reload (the window moved to another monitor, the
  // desktop's scaling changed). `resolution` above is read once, and no event reports a
  // ratio change everywhere, so the follower compares the ratio with the renderer's
  // resolution once per frame and calls `app.renderer.resize` on a difference. HIGH runs it
  // before the render, which Pixi adds at LOW, so the frame that sees the change draws at
  // the new ratio. `renderer.resize` emits the `resize` event the grid redraw listens to and
  // never touches the camera container; the belt, item and wire layers read
  // `app.renderer.resolution` fresh on every draw. The CSS size is read the way Pixi's
  // ResizePlugin reads it, so a later window resize keeps the new resolution.
  const resizeTo = opts.resizeTo;
  const followDpr = createDprFollower(
    () => window.devicePixelRatio,
    app.renderer,
    () =>
      resizeTo === window
        ? { width: window.innerWidth, height: window.innerHeight }
        : { width: (resizeTo as HTMLElement).clientWidth, height: (resizeTo as HTMLElement).clientHeight },
  );
  app.ticker.add(followDpr, undefined, UPDATE_PRIORITY.HIGH);

  const sceneState = opts.scene ?? createSceneState();
  const getScene = (): SceneState => sceneState;

  // Grid re-tiles on every camera change; create it after the camera via a
  // hoisted closure so the camera's onChange can call it.
  let redrawGrid = (): void => {};
  // NAV-06: camera onChange fires many times per drag frame; route it through an
  // rAF dirty-flag coalescer (defined below, after `grid` exists) so the grid
  // re-tiles at most once per animation frame. Hoisted like `redrawGrid` for late
  // binding, since the camera is created before the grid.
  let scheduleGridRedraw = (): void => {};
  const cam = createCamera(app, () => scheduleGridRedraw(), { interactive: opts.interactive });

  const grid = createGridLayer();
  // FLOW-03/06/07: thread the LIVE camera zoom into the belt layer twice - `scale`
  // (zoom alone, for LOD selection + the cap floor) and `quantum` (DPR * zoom, for
  // the device-pixel tread snap). `undefined` selects the default GPU cache. Both
  // read fresh each draw via the closures; renderer-only, no schema change. Both are
  // consumed each draw: scale -> LOD selection + dock cap floor, quantum -> device-pixel
  // tread snap.
  const belts = createBeltLayer(
    LOCKED_SKIN,
    undefined,
    () => cam.worldScale(),
    () => app.renderer.resolution * cam.worldScale(),
  );
  // READ-05: thread the LIVE camera zoom into the machine layer (the last render
  // layer not yet zoom-threaded - belts and items already are). Below the LOD cut
  // each machine sprite swaps to a solid kind-tinted, state-pipped block. Read fresh
  // each draw via the closure; renderer-only, one-way display-only, never assigned
  // back into the camera/scene/command/tick (T-33-DET), mirroring the belt wiring.
  // The quantum (DPR * zoom) goes in too: the chassis edges are drawn on whole device
  // pixels at it, and the root, body position and pivot snap to it.
  const machines = createMachineLayer(
    LOCKED_SKIN,
    () => cam.worldScale(),
    undefined,
    () => app.renderer.resolution * cam.worldScale(),
  );
  // MOTION-07: thread the LIVE device-pixel quantum (DPR * continuous zoom) into the
  // item layer so its per-dot snap tracks both display density and zoom. Read fresh
  // each draw via the closure; renderer-only, no schema change. FLOW-03: also thread
  // the camera zoom ALONE (`scale`) for the 31-07 item dot zoom-floor, kept separate
  // from the DPR*zoom quantum.
  // VEC-01 (plan 61-05): the dot is VECTOR now, so the layer needs a rasteriser to
  // turn its geometry into the Texture a Particle binds - `pixiDotPainter` wraps the ONE
  // renderer capability it uses (render a container into a render target) and nothing
  // else. There is no working default: an unwired layer throws at construction rather
  // than silently falling back to the retired pixel bake. It PAINTS INTO the layer's one
  // long-lived RenderTexture rather than minting one per zoom bucket - see the painter's
  // docblock for why freeing the outgoing texture killed the renderer.
  const items = createItemLayer(
    LOCKED_SKIN,
    () => app.renderer.resolution * cam.worldScale(),
    () => cam.worldScale(),
    SHIPPED_DOTS,
    pixiDotPainter(app.renderer),
  );
  // WUI-01 overhead wire layer: thread the SAME live camera zoom (LOD cut + low-zoom
  // dot floor) and DPR*zoom quantum (device-pixel snap) as the belt/item layers.
  // Renderer-only closures, read fresh each draw, never written back (T-31-DET).
  const wires = createWireLayer(
    LOCKED_SKIN,
    () => cam.worldScale(),
    () => app.renderer.resolution * cam.worldScale(),
  );
  // The overlay takes the zoom and the device quantum (ratio times zoom): its rings sit on whole
  // device pixels and keep the one-pixel floor. Read fresh each draw, never written back.
  const overlay = createOverlay(
    getScene,
    () => cam.worldScale(),
    () => app.renderer.resolution * cam.worldScale(),
  );

  const layers: SceneLayers = {
    grid: grid.layer,
    belts: belts.layer,
    machines: machines.layer,
    items: items.layer,
    cables: wires.cables,
    terminals: wires.terminals,
    overlay: overlay.layer,
  };

  // Compose bottom to top into the camera per the UI-SPEC layer contract. The whole
  // z-order rationale now lives on `composeCamera` above, which is the ONE statement
  // that states the order and the one thing `pixiApp.test.ts` can drive. The `layers`
  // handle is built HERE, a few lines earlier than it used to be, purely so this call
  // can pass it; nothing between here and its old position reads it.
  const snap = new Container();
  snap.label = 'camera-snap';
  composeCamera(cam.container, snap, layers);

  // The camera translate snap. Each frame, before the render, move `snap` so the drawn pan
  // lands on a whole device pixel; the camera keeps its exact pan (see `composeCamera`).
  // Registered after `followDpr` at the same priority, so a frame that changes the ratio
  // snaps against the new resolution. The offset is written to `snap` only, never into
  // `cam.container`, the scene, a GridCommand or scene.tick.
  const snapCamera = (): void => {
    const o = cameraSnapOffset(
      cam.container.x,
      cam.container.y,
      cam.worldScale(),
      app.renderer.resolution,
    );
    snap.position.set(o.x, o.y);
  };
  snapCamera();
  app.ticker.add(snapCamera, undefined, UPDATE_PRIORITY.HIGH);

  redrawGrid = (): void => grid.redraw(cam, app.screen.width, app.screen.height, app.renderer.resolution);

  // rAF dirty-flag coalescer (NAV-06): a burst of camera/resize changes within one
  // frame collapses into a single grid re-tile. It rebuilds the Graphics geometry
  // ONLY — the grid Container is isRenderGroup:true and Pixi's ticker (startRenderLoop
  // below) presents the dirtied render group, so we must NOT call app.render() here
  // (that would double-drive the ticker and regress the perf baseline).
  let gridDirty = false;
  let gridRaf = 0;
  scheduleGridRedraw = (): void => {
    gridDirty = true;
    if (gridRaf) return; // already scheduled this frame
    gridRaf = requestAnimationFrame(() => {
      gridRaf = 0;
      if (!gridDirty) return;
      gridDirty = false;
      grid.redraw(cam, app.screen.width, app.screen.height, app.renderer.resolution);
    });
  };

  // Frame-0 synchronous tile so the floor exists before any fit runs.
  redrawGrid();
  app.renderer.on('resize', scheduleGridRedraw);

  // One-shot redraw of a static/replayed scene (07-08 uses this for a frozen
  // scene); the live Ticker loop below drives the continuous animation.
  const drawScene = (scene: SceneState = sceneState): void => {
    // A frozen/replayed one-shot still gets a sensible resting frame derived from
    // the scene tick (MOTION-01/02), not a wall clock. The belt tread reads the
    // SAME frame index as the machines so a one-shot draw shows a consistent phase.
    const frame = quantizedFrame(scene.tick);
    machines.draw(scene, frame);
    belts.draw(scene, frame);
    items.draw(scene, scene.tick);
    // WUI-01: a one-shot/replayed frame draws the overhead wire cable + any pulse at
    // the scene tick (the same clock the belt tread reads), consistent phase. The
    // re-route mark (plan 75-06) reads the same tick: a one-shot frame has no other clock.
    wires.draw(scene, scene.tick, scene.tick);
  };
  drawScene();

  const loop = startRenderLoop(app, getScene, machines, belts, items, wires, overlay);

  container.appendChild(app.canvas);

  return {
    app,
    camera: cam.container,
    cam,
    layers,
    overlay,
    machines,
    belts,
    wires,
    items,
    sceneState,
    drawScene,
    cameraSnapshot: (): CameraSnapshot => ({
      x: cam.container.x,
      y: cam.container.y,
      scale: cam.worldScale(),
    }),
    // MOTION-04: surface the loop's pinned-clock hook end to end (the local `loop`
    // already holds them) so window.__fabrico can read/control the render clock.
    frame: (): number => loop.frame(),
    pinClock: (n: number | null): void => loop.pinClock(n),
    // SAFE-02: surface the second reduced-motion gate end to end so the App
    // matchMedia effect can freeze the overlay pulse alongside the render clock.
    pinOverlay: (frozen: boolean): void => loop.pinOverlay(frozen),
    // SLOT-04 (D-10): surface the trailing-interpolation toggle end to end so the pace
    // sitting can compare smoothed and raw motion back to back on IDENTICAL geometry,
    // in the real binary, without a rebuild. Whether it ships is decided there.
    setItemInterpolation: (on: boolean): void => loop.setItemInterpolation(on),
    // Review 93 WR-02: the negative control's switch. A container's visibility, nothing else.
    setItemLayerVisible: (on: boolean): void => {
      layers.items.visible = on;
    },
    // SLOT-03 (D-18): surface the pre-Phase-62 tread-appearance override end to end so
    // FEEL row 60-a can be asked at the sitting on a board that still LOOKS like today's.
    // Null-defaulted at every layer; the only value ever passed comes from the
    // define-gated sitting panel.
    setTreadAppearanceOverride: (pxPerTick: number | null): void =>
      loop.setTreadAppearanceOverride(pxPerTick),
    setRenderPace: (speed: number): void => loop.setRenderPace(speed),
    stop: (): void => {
      app.ticker.remove(followDpr);
      app.ticker.remove(snapCamera);
      loop.stop();
      // Cancel any pending grid re-tile so it never fires on a renderer torn down by
      // the StrictMode double-boot (mirror the pollRaf cleanup discipline in App.tsx).
      if (gridRaf) {
        cancelAnimationFrame(gridRaf);
        gridRaf = 0;
      }
      app.renderer.off('resize', scheduleGridRedraw);
      cam.destroy();
    },
  };
}
