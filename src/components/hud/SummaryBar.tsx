// src/components/hud/SummaryBar.tsx
// A bottom dashboard strip of live "summary / scene / quick-action" tiles —
// the row of Weather / AC / Lights / Energy / Locks / Scene cards (the top bar's family order, summaryTiles). Everything is
// AUTO-DERIVED from whatever HA entities exist (no per-villa config needed to
// get value out of the box): scene.* become one-tap scene buttons, all
// light.* collapse into a single "Lights — N on" toggle, climate.* into an
// "AC" summary, power sensors into an "Energy" reading, a door lock into an
// open-panel tile, and the villa's weather station into a Weather tile.
//
// RBAC: an ACTION tile (toggle/scene/open) is only interactive when the
// profile may control that category; otherwise it renders as a read-only
// info tile (never hidden — seeing "Lights: all on" is useful even to a
// viewer who can't change it). Purely-informational tiles (Energy, an AC
// reading with no panel) are always shown.
//
// This is the DOM counterpart to the 3D floating badges — same design
// tokens (glassy card, category accent), laid out as a horizontally
// scrollable centre strip so it never fights the corner controls
// (view toggle / joystick) in the bottom bar.

import Opening from "@/components/common/Opening";
import { Suspense, useMemo, useState, type RefObject } from "react";
import { Sparkles } from "lucide-react";
import TileMenu, { type TileMenuItem } from "./TileMenu";
import { useHA } from "@/ha/HAStateStore";
import { useConfig } from "@/config/ConfigContext";
import { useProfile } from "@/auth/ProfileContext";
import { categorySurface, type DeviceSurfaceState } from "@/config/EntityCategories";
import { useResolvedTheme } from "@/hooks/useResolvedTheme";
import { markImage } from "@/babylon/badgeIcons";
import type { HaSceneInfo } from "@/config/haScenes";
import { findWeatherStation } from "@/config/weatherStation";
import WeatherPanel from "@/components/panels/WeatherPanel";
import SummaryGroupPanel from "@/components/panels/SummaryGroupPanel";
import { lazyReloading } from "@/utils/lazyReloading";
import { useSceneConfirm } from "@/hooks/useSceneConfirm";
import { useVillaModel } from "@/config/VillaModel";
import { deriveTiles, loneDevice, type SummaryTile } from "@/config/summaryTiles";
import { countOf } from "@/utils/countOf";
import { camerasToWatch, cameraMenu } from "@/utils/panelRules";
import { lastCamera } from "@/utils/viewPrefs";
import { useEntityLabel } from "@/hooks/useEntityLabel";
import { isOffline } from "@/utils/deviceHealth";
import { LOCK_FACT_WORDS } from "@/config/villaSummary";

// The Energy window (its charts and figures) is its own file, read the first time it opens: the villa's first screen
// does not wait for it.
const EnergyPanel = lazyReloading(() => import("@/components/panels/EnergyPanel"));

// ⚠️ THE WALKING JOYSTICK STAYS ABOVE THIS BAR (owner, 2026-12-05: on a phone it covered the bar's first tile): how far
// the bar's top edge sits above the bottom of the area both are placed in, as --summary-bar-clear on the page, kept
// current as the bar resizes (a tile appears, the phone turns). 02-hud.css lifts .bottom-bar's joystick by it. One
// stable function, React calls it with the element and with null as the bar comes and goes.
let barEl: HTMLElement | null = null;
let barObserver: ResizeObserver | null = null;
function measureBar(): void {
  const el = barEl;
  if (!el) return;
  const bottom = (el.offsetParent as HTMLElement | null)?.getBoundingClientRect().bottom ?? window.innerHeight;
  const clear = Math.max(0, Math.round(bottom - el.getBoundingClientRect().top));
  document.documentElement.style.setProperty("--summary-bar-clear", `${clear}px`);
}
function trackSummaryBar(el: HTMLDivElement | null): void {
  if (el === barEl) return;
  barObserver?.disconnect();
  window.removeEventListener("resize", measureBar);
  barEl = el;
  if (!el) { document.documentElement.style.removeProperty("--summary-bar-clear"); return; }
  barObserver = new ResizeObserver(measureBar);
  barObserver.observe(el);
  window.addEventListener("resize", measureBar);
  measureBar();
}

interface Props {
  /** Open an entity's full control panel (wired to Dashboard's setActivePanel). */
  onOpenEntity: (entityId: string) => void;
  /** The scenes this profile may run (haScenes.runnableScenes), computed once in Dashboard: Search and a room's
   *  scenes list the same ones. */
  scenes: HaSceneInfo[];
}

/** A device tile. `menu`: it opens a TileMenu (the Cameras tile), whose anchor it is. */
function Tile({ t, onOpen, menu, lone = false }: {
  t: SummaryTile;
  /** It opens its one device, not a list. */
  lone?: boolean;
  onOpen: () => void;
  menu?: { ref: RefObject<HTMLButtonElement>; open: boolean };
}) {
  const Icon = t.icon;
  // Neutral by default (VESTA-DESIGN.md §0): the icon chip only takes its
  // category's hue once the tile's own tone says something in it is
  // actually on. ⚠️ A PROBLEM IS NEVER THE CHIP'S COLOUR (owner, 2026-11-21):
  // "warn" (an unlocked lock, a high energy draw) painted the whole chip amber,
  // so "Locks 1 Unlocked" looked like "Lights 3 On". The chip keeps its family's
  // colour, and the problem is the map badges' own amber "!" corner mark
  // (badgeIcons.markImage) and the tile's amber capsule.
  const state: DeviceSurfaceState = t.tone === "warn" || t.tone === "on" ? "active" : "off";
  const mark = t.tone === "warn" ? markImage("fault") : null;
  // categorySurface composites an OPAQUE fill in JS from the theme's tokens,
  // so unlike a plain var() it is frozen at render time. This bar is on screen
  // permanently, which makes it the worst place for that to go stale — an
  // "auto" kiosk crossing into night would keep light-theme chips until some
  // unrelated HA update happened to re-render it.
  useResolvedTheme();
  const surface = categorySurface(t.category, state);
  return (
    <button
      ref={menu?.ref}
      type="button"
      className={`summary-tile tone-${t.tone}`}
      // --tile-fill/--tile-glyph: the icon chip's state-driven colours.
      // --tile-ring: the solid ring colour, used only for the capsule of what is on (02-hud.css .tone-on)
      // (color-mix needs a solid colour, not the translucent fill).
      style={{
        ["--tile-fill" as string]: surface.fill,
        ["--tile-glyph" as string]: surface.glyph,
        ...(surface.ring ? { ["--tile-ring" as string]: surface.ring } : {}),
      }}
      onClick={onOpen}
      aria-haspopup={menu ? "menu" : undefined}
      aria-expanded={menu ? menu.open : undefined}
      data-tip={`${t.label}: ${t.value}, ${menu ? "tap to select one" : lone ? "tap to open it" : "tap to view and control all included devices"}`}
    >
      <span className="summary-tile-icon">
        <Icon size={20} />
        {mark && (
          <img className="summary-tile-mark" src={mark.src} alt="" aria-hidden="true" style={{
            ["--mark-size" as string]: `${mark.size * 100}%`, ["--mark-out" as string]: `${-mark.out * 100}%` }} />
        )}
      </span>
      <span className="summary-tile-text">
        <span className="eyebrow summary-tile-label">{t.label}</span>
        <span className="summary-tile-value">{t.value}</span>
      </span>
    </button>
  );
}

/** ONE "Scenes" tile for however many live scenes exist: its list (TileMenu) runs the one picked. Reads the villa's
 *  own scene.* entities (config/haScenes.ts): the villa's system does not say which scene the house is in now, so no
 *  row is marked. */
function SceneMenu({ scenes, apply }: {
  scenes: HaSceneInfo[];
  apply: (s: HaSceneInfo) => void;
}) {
  useResolvedTheme(); // its tile chip is composited in JS too — see Tile
  return (
    <TileMenu
      label="Scenes"
      items={() => scenes.map((s): TileMenuItem => ({ id: s.entityId, name: s.name, icon: Sparkles }))}
      onPick={(id) => { const s = scenes.find((x) => x.entityId === id); if (s) apply(s); }}
    >
      {({ ref, open, toggle }) => (
        <button
          ref={ref}
          type="button"
          className="summary-tile tone-neutral"
          style={{
            // Same reason as Tile above: composited in JS, so re-theming needs
            // a re-render rather than the cascade.
            ["--tile-fill" as string]: categorySurface("others", "off").fill,
            // .ink, not .glyph: the Scene tile is the app's OWN chrome, not a
            // device, and CATEGORY_COLORS hues are reserved for devices (a room
            // chip once drew in the Energy blue and read as a mis-tagged badge).
            // Every other tile passes a real category through Tile above.
            ["--tile-glyph" as string]: categorySurface("others", "off").ink,
          }}
          aria-haspopup="menu"
          aria-expanded={open}
          // The count belongs in the tooltip and the name, not on the bar: the menu this opens IS the list, so printing
          // its length beside it said the same thing twice, which is what was reported as clutter.
          aria-label={`Scenes (${scenes.length})`}
          data-tip={`${countOf(scenes.length, "scene")}, tap to run one`}
          onClick={toggle}
        >
          <span className="summary-tile-icon"><Sparkles size={20} /></span>
          {/* ⚠️ ITS WORD, AS EVERY TILE HAS ITS VALUE (owner, 2026-12-06): a bare sparkle told nobody it ran scenes */}
          <span className="summary-tile-text"><span className="summary-tile-value">Scenes</span></span>
        </button>
      )}
    </TileMenu>
  );
}

/** The Cameras tile: its list names every camera it counts, in the camera window's order, and the one picked opens
 *  in the camera window (onOpenEntity, as a map badge opens it). ⚠️ A LIST, NOT THE LAST CAMERA (owner, 2026-12-06:
 *  "Normal click on the camera icon in the bottom bar shall open a dropdown with all the cameras, so user can select
 *  which one to open the camera view modal"): the camera watched last on this device is marked in it
 *  (panelRules.cameraMenu), no longer opened straight away. */
function CameraMenu({ t, onOpenEntity }: { t: SummaryTile; onOpenEntity: (entityId: string) => void }) {
  const { entities } = useHA();
  const entityLabel = useEntityLabel();
  return (
    <TileMenu
      label="Cameras"
      items={() => cameraMenu(t.entityIds, lastCamera(), entityLabel, (id) => id in entities && isOffline(entities[id]))
        .map((c): TileMenuItem => ({
          id: c.id, name: c.name, icon: t.icon, current: c.last,
          attention: c.lost ? LOCK_FACT_WORDS.lost : undefined,
          tip: c.last ? "Last viewed on this device" : undefined,
        }))}
      onPick={onOpenEntity}
    >
      {({ ref, open, toggle }) => <Tile t={t} onOpen={toggle} menu={{ ref, open }} />}
    </TileMenu>
  );
}

/** The bar's device tiles for the signed-in profile, and the weather station the Weather tile opens. Read by the bar
 *  and by the Quick tips (FirstRunTips: the lock tile's own word), so the tips name a tile only as the bar draws it. */
export function useSummaryTiles(): { deviceTiles: SummaryTile[]; station: ReturnType<typeof findWeatherStation> } {
  const { entityDeviceIds, haConfig } = useHA();
  const { role } = useProfile();
  const { config, resolvedRooms } = useConfig();
  // The villa's own devices — the same set the offline badge and the Facility
  // device count use; each counted as the kind it is placed as (villaSummary).
  // `visibleEntities`, not the raw store: this bar counts what the profile can
  // actually see. The set is the value's own now — no caller builds one.
  // Entities hidden in HA, or filed under entity_category config/diagnostic,
  // are excluded up front (the villa model's visibleEntities) so a tile's
  // "3 On" count never disagrees with the (also-filtered, see
  // SummaryGroupPanel) list its tap opens.
  const { visibleDevices, visibleEntities, accessFor, placedIds } = useVillaModel();
  const entityLabel = useEntityLabel();
  // What this profile may list, switch and watch: the one answer (auth/deviceAccess). The tiles count only what it
  // lists — the SAME set the list a tile opens shows (SummaryGroupPanel), so a guest's tile cannot count an off-map
  // device their list leaves out, nor one whose window refuses them (deriveTiles asks it of every count).
  const access = useMemo(() => accessFor(role), [accessFor, role]);
  // Each PART of the villa's devices (VillaDevices.hasPart): a tile counts lamps, locks and AC units, and three lamps on
  // one wall switch are one device (owner, 2026-11-25: Patio2F Bottom on, the Lights tile "All Off").
  const villaDeviceSet = useMemo(() => ({ has: visibleDevices.hasPart }), [visibleDevices]);

  // The station the Weather tile opens — the same derivation the tile used.
  // ⚠️ STABLE WHILE THE STATION IS THE SAME. `visibleEntities` changes on every
  // state push anywhere in the villa, so a station memoised on it was a NEW
  // object several times a second — and the Weather modal's charts re-fetched
  // their history on each one, cancelling the last: a 7-day request never
  // finished (the owner's "the range stops changing", the add-on log full of
  // the same six history requests). Keyed by what the station IS instead.
  const found = useMemo(() => findWeatherStation(visibleEntities, entityDeviceIds), [visibleEntities, entityDeviceIds]);
  const stationKey = found ? JSON.stringify(found) : "";
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const station = useMemo(() => found, [stationKey]);

  // The Cameras tile's cameras: the camera window's list, those this profile may watch (panelRules.camerasToWatch)
  const cameras = useMemo(
    () => camerasToWatch(access.watches, placedIds, entityLabel),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visibleEntities, config.entityMap, placedIds, access],
  );
  const deviceTiles = useMemo(
    () => deriveTiles(visibleEntities, config.entityMap, resolvedRooms, access, station, villaDeviceSet, haConfig?.unit_system?.temperature, cameras),
    // ⚠️ villaDeviceSet, NOT villaDevices. This read `villaDevices` — the
    // imported FUNCTION, a module constant that never changes — so the two
    // inputs unique to the set above (mappedEntityIds, entityDeviceIds) could
    // not invalidate the tiles. mappedEntityIds arrives late, when the GLB
    // finishes loading, which is exactly the moment the counts must move (`access` is rebuilt with it).
    [visibleEntities, config.entityMap, resolvedRooms, access, station, villaDeviceSet, cameras],
  );

  return { deviceTiles, station };
}

export default function SummaryBar({ onOpenEntity, scenes }: Props) {
  const { ask: askScene, dialog: sceneDialog } = useSceneConfirm();
  const { config } = useConfig();
  const { deviceTiles, station } = useSummaryTiles();
  const { villaRead } = useVillaModel();

  const [openGroup, setOpenGroup] = useState<SummaryTile | null>(null);

  // Hidden via Settings, or nothing to show. (The view-mode/default-view
  // buttons used to live in a left section here — they're back to always
  // rendering standalone via HUD instead, see ViewControls' own docstring —
  // so this bar goes back to being purely the device/scene tiles.)
  // ⚠️ NOT BEFORE THE VILLA HAS BEEN READ WHOLE (VillaModel.villaRead; owner, 2026-12-11: a friend's iPhone on
  // 4G showed the Cameras tile alone, the others waiting for states that had not come): every tile at once, or none.
  if (!villaRead || config.showSummaryBar === false || (!deviceTiles.length && !scenes.length)) return null;

  /** A tile's device list. ⚠️ Drilling into one of its rows does NOT close
   *  it: it stays mounted underneath the entity's own panel (rendered later in
   *  Dashboard's tree, so stacked on top on the same .modal-backdrop system),
   *  and closing that panel reveals the group again with no "return to
   *  parent" bookkeeping. Only the group's OWN close clears it. One element for
   *  the plain tiles and Energy's fallback (written out twice until 2.496.263). */
  const groupList = (tile: SummaryTile) => (
    <SummaryGroupPanel
      group={{ title: tile.title, icon: tile.icon, entityIds: tile.entityIds }}
      canControl={tile.canControl}
      onClose={() => setOpenGroup(null)}
      onOpenEntity={onOpenEntity}
    />
  );

  return (
    <>
      <div className="summary-bar" ref={trackSummaryBar} role="toolbar" aria-label="Controls and Summaries">
        {deviceTiles.map((t) => {
          const lone = loneDevice(t);
          if (lone) return <Tile key={t.id} t={t} lone onOpen={() => onOpenEntity(lone)} />;
          return t.kind === "cameras"
            ? <CameraMenu key={t.id} t={t} onOpenEntity={onOpenEntity} />
            : <Tile key={t.id} t={t} onOpen={() => setOpenGroup(t)} />;
        })}
        {scenes.length > 0 && (
          <SceneMenu
            scenes={scenes}
            // ⚠️ ASKS FIRST, THROUGH THE SHARED HOOK. This used to send the
            // scene on the tap that selected it. The haptic and the call now
            // live in `useSceneConfirm` so this surface and the room panel's
            // scene row cannot answer the same question differently.
            apply={askScene}
          />
        )}
      </div>
      {sceneDialog}
      {openGroup?.kind === "weather" && station && (
        <WeatherPanel station={station} onClose={() => setOpenGroup(null)} />
      )}
      {/* Energy: Home Assistant's Energy dashboard, laid out (EnergyPanel) — or,
          on an install with none, the list of power sensors as before. */}
      {openGroup?.kind === "energy" && (
        <Suspense fallback={<Opening />}>
          <EnergyPanel onClose={() => setOpenGroup(null)} fallback={() => groupList(openGroup)} />
        </Suspense>
      )}
      {/* Deliberately DON'T close the group when drilling into one of its
          rows — leave this modal mounted underneath (groupList). */}
      {openGroup && openGroup.kind !== "weather" && openGroup.kind !== "energy" && groupList(openGroup)}
    </>
  );
}
