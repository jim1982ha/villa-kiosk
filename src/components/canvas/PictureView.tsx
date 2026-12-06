// src/components/canvas/PictureView.tsx
// THE VILLA PICTURES (owner, 2026-11-24): what a device too weak for the 3D villa (utils/deviceVerdict) shows in its
// place. A still picture of each floor (villaPictures.ts: made by a capable device, stored on the add-on), 2F stacked
// over 1F, in the area the 3D view leaves free of the HUD; over it, in HTML, the badges this profile may see, live
// from the villa's system, the rooms glowing by the 3D view's own rules (motionRouting), and each kind pictureOverlays
// draws (lamps lit, ceiling fans turning, curtains drawn). No Babylon here: this
// file and everything it imports are loaded by a device that never downloads the 3D engine.
//
// THE 3D VILLA'S GROUPING (owner, 2026-12-06): the badges go through the 3D map's own placement pass
// (pictureLayout.placePictureBadges), so what touches becomes the same group card, a crowded room the same chip with
// its name and count, chips merge and fold behind a `+N` pill, and nothing overlaps; their sizes are the 3D map's
// metrics at the HUD's Bigger/Smaller. Drawn here in HTML with the 3D map's own pictures (badgeImage, the count and
// `+N` pills) and its summaries' models (summaryLook). A badge or a card's cell does what the 3D one does: a tap is
// Dashboard's onEntityPicked (the profile decides look or control), a hold its onEntityLongPressed. A card off its
// cells and a held chip open the devices' list (onClusterPicked); a chip's line chooses its room (onRoomPicked: its
// strip, owner 2026-12-06), as a tap on a 3D room chip does, with no room to fly to. A TV is driven by a remote: every badge, cell, chip line and pill is a button, the arrows move between
// them, OK (Enter) taps and holding it holds.

import { onWake } from "@/utils/deviceWake";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useConfig } from "@/config/ConfigContext";
import { useHA } from "@/ha/HAStateStore";
import { useProfile } from "@/auth/ProfileContext";
import { profileView, roleCan } from "@/auth/permissions";
import { useVillaModel } from "@/config/VillaModel";
import { ROLE_LABELS, ROLE_ORDER } from "@/auth/roles";
import { linkedIndex, motionLit, motionRoutingOf, type MotionSource } from "@/babylon/motionRouting";
import { deviceBadge } from "@/utils/deviceBadge";
import { deviceTypeOf } from "@/config/EntityMap";
import { deviceRoom } from "@/config/devicePlace";
import { roomKey } from "@/config/roomKey";
import { badgeImage } from "@/babylon/badgeIcons";
import { countBadgeImage, GUI_FONT_FAMILY, tabBadgeImage } from "@/babylon/countPills";
import { healthPill } from "@/babylon/healthPill";
import { groupCardModel, roomChipModel, summaryFrameState } from "@/babylon/summaryLook";
import { badgeMetricsFor, CHIP_COUNT_INSET_PX, detectPointerClass, observePointerClass } from "@/babylon/badgeMetrics";
import { BADGE_CORNER_FRACTION, PICTURE_SCALE, badgeRing } from "@/babylon/badgeLook";
import { glyphScaleFor } from "@/babylon/badgeLayout";
import { chipLineCell, chipTabZone, drawnLayout } from "@/babylon/roomChips";
import { MAP_Z } from "@/babylon/hitResolution";
import { cssBadgeShadow } from "@/babylon/badgeShadow";
import { categorySurface } from "@/config/EntityCategories";
import {
  deviceLook, isUrgent, lookMarks, storeLookSource, type DeviceMarks,
} from "@/utils/deviceActivity";
import { STATUS_COLOR } from "@/utils/stateColors";
import { modelLifecycle } from "@/utils/modelLifecycle";
import { readAddonConfig } from "@/utils/centralModel";
import { readStoredPictures, viewUrl, type PicturesManifest } from "@/utils/villaPictures";
import { lampLook } from "@/utils/lampLook";
import { PICTURE_OVERLAYS, type OverlayLive } from "./pictureOverlays";
import VillaLoading from "./VillaLoading";
import { useEntityLabel } from "@/hooks/useEntityLabel";
import { useNow } from "@/hooks/useInterval";
import { useResolvedTheme } from "@/hooks/useResolvedTheme";
import { useLongPress } from "@/hooks/useLongPress";
import { LONG_PRESS_MS } from "@/utils/tapThresholds";
import type { CoverRect } from "@/components/hud/mapCover";
import {
  badgeToward, containRect, floorBands, moonPath, pictureSky, picturedBadges, placePictureBadges, roomAt, showsNight,
  type Arrow, type PicturePlacement, type PictureSpot, type Rect,
} from "./pictureLayout";

/** What the pictures tell the page of the villa's devices: which ones are drawn ("on the map", as the 3D model's
 *  objects say it) and the room a drawn one stands in, for a device the villa's system gives no area. */
export interface PicturePlaces { mapped: Set<string>; roomOf: (entityId: string) => string | null }

interface Props {
  onEntityPicked: (entityId: string, clientX: number, clientY: number) => void;
  onEntityLongPressed: (entityId: string, clientX: number, clientY: number) => void;
  /** A group card off its cells or a held chip: its devices' list (Dashboard's
   *  handleClusterHeld, as on the 3D map). */
  onClusterPicked: (room: string, entityIds: string[], roomNames: string[]) => void;
  /** A room chip's line: that room chosen (pages/chosenRoom: its strip, nothing to frame). */
  onRoomPicked: (room: string) => void;
  /** The map's marks (VillaModel `marks`), as the 3D badges wear them. */
  marks: DeviceMarks;
  /** What the HUD covers of the map (mapCover): the pictures are drawn clear of it. */
  cover: CoverRect[];
  onPlaces: (places: PicturePlaces | null) => void;
}

/** Who makes the pictures, by the role table's own names (a role in text comes from its setting): every profile that
 *  may manage the model ("the Owner"). */
const MAKERS = ROLE_ORDER.filter((r) => roleCan(r, "manageModel")).map((r) => `the ${ROLE_LABELS[r]}`).join(" or ");

/** No pictures yet: asked again this often, so a screen left on shows them once a capable device has made them. */
const RECHECK_MS = 5 * 60_000;
/** A read that did not reach the add-on (it is starting) is asked again after this, then twice as long each time. */
const RETRY_FIRST_MS = 3_000;
/** Between the floors, and around the free area. */
const GAP_PX = 10;

type Pictures = { kind: "loading" } | { kind: "none" } | { kind: "ready"; manifest: PicturesManifest; version: string | undefined };

/** The add-on's manifest of the pictures (viewUrl, stamped with the version it reports), asked again every
 *  RECHECK_MS while there is none. */
function usePictures(): Pictures {
  const [got, setGot] = useState<Pictures>({ kind: "loading" });
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // ⚠️ NOT REACHED IS NOT "NO PICTURES" (owner, 2026-12-05: "The pictures of the villa are not ready yet" after a
    // restart of VESTA). A page opened while the add-on was still starting read its failure as "none made" and asked
    // again 5 minutes later. Only the add-on's own word (no version, or no manifest: 404) is "none"; a read that did
    // not reach it keeps the spinner and asks again in seconds, and at once when the page comes back.
    let wait = RETRY_FIRST_MS;
    const again = (ms: number) => { clearTimeout(timer); timer = setTimeout(() => void look(true), ms); };
    const look = async (fresh: boolean) => {
      // the first look shares the page's one answer; a later one asks again (the version moves when pictures are made)
      const cfg = fresh ? await readAddonConfig().then((a) => (a.ok ? a.cfg : null)) : await modelLifecycle.addonConfig();
      if (!alive) return;
      const stored = cfg ? await readStoredPictures(cfg.views_version ) : { kind: "unreached" as const };
      if (!alive) return;
      if (stored.kind === "ready") { setGot(stored); return; }
      if (stored.kind === "unreached") {
        again(wait);
        wait = Math.min(wait * 2, RECHECK_MS);
        return;
      }
      wait = RETRY_FIRST_MS;
      setGot({ kind: "none" });
      again(RECHECK_MS);
    };
    const offWake = onWake(() => void look(true));
    void look(false);
    return () => { alive = false; clearTimeout(timer); offWake(); };
  }, []);
  return got;
}

/** The element's size, kept as it changes. */
function useBoxSize(ref: React.RefObject<HTMLElement | null>): { w: number; h: number } {
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const sync = () => setSize((s) => (s.w === el.clientWidth && s.h === el.clientHeight ? s : { w: el.clientWidth, h: el.clientHeight }));
    sync();
    const watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    watch?.observe(el);
    window.addEventListener("resize", sync);
    return () => { watch?.disconnect(); window.removeEventListener("resize", sync); };
  }, [ref]);
  return size;
}

/** The map's free area: the viewport less the bars across its top and bottom (the top bar, the summary tiles). */
function freeArea(w: number, h: number, cover: readonly CoverRect[]): Rect {
  let top = 0, bottom = h;
  for (const r of cover) {
    if (r.right - r.left < w / 2) continue;
    if (r.top <= h / 3) top = Math.max(top, r.bottom);
    else if (r.bottom >= (2 * h) / 3) bottom = Math.min(bottom, r.top);
  }
  if (bottom - top < 4 * GAP_PX) { top = 0; bottom = h; }
  return { x: GAP_PX, y: top + GAP_PX, w: Math.max(0, w - 2 * GAP_PX), h: Math.max(0, bottom - top - 2 * GAP_PX) };
}

/** A picture's rect in its band, moved clear of the narrow HUD pieces on the left (the presence rail) when it would
 *  run under one. */
function pictureRect(band: Rect, picW: number, picH: number, cover: readonly CoverRect[], viewW: number): Rect {
  const rect = containRect(band, picW, picH);
  const rail = cover.filter((r) => r.right - r.left < viewW / 2 && r.left < viewW / 4
    && r.bottom > band.y && r.top < band.y + band.h && r.right > rect.x);
  if (rail.length === 0) return rect;
  const left = Math.max(...rail.map((r) => r.right)) + GAP_PX;
  return containRect({ x: left, y: band.y, w: band.x + band.w - left, h: band.h }, picW, picH);
}

export default function PictureView({ onEntityPicked, onEntityLongPressed, onClusterPicked, onRoomPicked, marks, cover, onPlaces }: Props) {
  const pictures = usePictures();
  const { config, resolvedRooms } = useConfig();
  const { entities } = useHA();
  const { role } = useProfile();
  // what this profile may see of each device, and on the map now: the one answer the 3D map asks too (auth/deviceAccess)
  const { accessFor } = useVillaModel();
  const access = useMemo(() => accessFor(role), [accessFor, role]);
  const label = useEntityLabel();
  useResolvedTheme(); // the badge pictures are baked in the theme's colours: drawn again when it changes
  const now = useNow(60_000);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const { w, h } = useBoxSize(boxRef);
  const manifest = pictures.kind === "ready" ? pictures.manifest : null;

  // the drawn devices and their rooms, for the page (Dashboard: "on the map", the room of a device with no area)
  useEffect(() => {
    if (!manifest) { onPlaces(null); return; }
    const at = new Map(manifest.badges.map((b) => [b.id, b]));
    onPlaces({
      mapped: new Set(at.keys()),
      roomOf: (id) => { const b = at.get(id); return b ? roomAt(manifest.rooms, b.floor, b.u, b.v) : null; },
    });
  }, [manifest, onPlaces]);

  const night = showsNight(new Date(now), config, config.render?.dayNightPreview ?? "auto",
    entities["sun.sun"] ? entities["sun.sun"].state === "above_horizon" : null);
  const sky = pictureSky(new Date(now), config, config.render?.dayNightPreview ?? "auto",
    entities["sun.sun"] ? entities["sun.sun"].state === "above_horizon" : null);

  // ── The room glow: the 3D view's routing, its inputs read as the 3D view reads them (motionRoutingOf), every
  // sensor as it stands now. The pictures draw no cones (no hasBeam): a camera's detector glows the camera's room. Its
  // colour is the status table's: a room in use red, an alarm's room amber (RoomHighlight).
  const linked = useMemo(() => linkedIndex(config.entityMap), [config.entityMap]);
  // ⚠️ READ AGAIN ONLY WHEN A SENSOR'S "ON" CHANGES (speed audit): `entities` is a new object at every push from the
  // villa's system. A sensor not "on" lights nothing (motionLit), and of a sensor motionRoutingOf reads only its id,
  // its state and its device class: those of the sensors on are all the glow depends on, with the settings below.
  const onNow = Object.values(entities).filter((e) => e.state === "on");
  const onKey = onNow.map((e) => `${e.entity_id}\u0000${String(e.attributes?.device_class ?? "")}`).join("\u0001");
  const lit = useMemo(() => {
    const drawn = new Set(manifest?.badges.map((b) => b.id) ?? []);
    const source: MotionSource = {
      entityMap: config.entityMap,
      // a sensor on the pictures is drawn as the 3D map drew it when they were made: its saved type, else its domain's
      drawnType: (id) => (drawn.has(id) ? deviceTypeOf(id, null, config.entityMap[id]) : undefined),
      roomOf: (id) => deviceRoom(resolvedRooms, id),
      linkedFrom: (id) => linked.get(id) ?? [],
      motionAllowed: profileView(role).motion,
      enabled: config.roomGlowAndCones,
    };
    return motionLit(onNow.map((e) => motionRoutingOf(e, source)));
  }, [onKey, config.entityMap, config.roomGlowAndCones, resolvedRooms, role, linked, manifest]);

  // ── What is drawn live over the pictures (pictureOverlays: lamps, fans, curtains), each kind's stored items read
  // back by the kind itself, and what it draws them from ──────────────────────────────────────────────────────────
  const overlayItems = useMemo(() => PICTURE_OVERLAYS.map((kind) => ({
    kind, items: (manifest?.overlays?.[kind.key] ?? []).filter(kind.read),
  })), [manifest]);
  const live = useMemo((): OverlayLive => ({
    entities, mayShow: (id) => !!access.panel(id, { control: false }),
    lamp: (id) => { const e = entities[id]; return e ? lampLook(e, config.entityMap[id]?.lightIntensityRatio) : undefined; },
    lightStrength: config.render.lightPoolIntensity,
  }), [entities, config.entityMap, config.render.lightPoolIntensity, access]);

  // ── The badges this profile may see, as the 3D map draws them (EntityVisuals.updateLabel, classic style), and
  // what the 3D map's placement pass makes of them (pictureLayout.placePictureBadges) ─────────────────────────────
  const metrics = usePointerMetrics();
  const [openChip, setOpenChip] = useState<string | null>(null);
  const looks = useMemo(() => storeLookSource(entities, { ...config, ...lookMarks(marks) }), [entities, config, marks]);
  const floors = useMemo(() => {
    if (!manifest || w === 0 || h === 0) return [];
    const area = freeArea(w, h, cover);
    return floorBands(area, manifest.floors, GAP_PX).map(({ floor, band }) => ({ floor, rect: pictureRect(band, floor.width, floor.height, cover, w) }));
  }, [manifest, w, h, cover]);
  const badgeSpots = useMemo((): PictureSpot[] | null => {
    if (!manifest || floors.length === 0) return null;
    // drawn as on the 3D map: the ones this profile's one answer puts on the map now (pictureLayout.picturedBadges)
    const shown = picturedBadges(manifest.badges, access);
    return floors.flatMap(({ floor, rect }) => shown.filter((b) => b.floor === floor.floor).flatMap((b) => {
      // the badge as the 3D map draws it (utils/deviceBadge): its subject's category, pictogram and colour
      const { bake } = deviceBadge(b.id, looks);
      return [{ id: b.id, x: rect.x + b.u * rect.w, y: rect.y + b.v * rect.h, category: bake.category,
        type: deviceTypeOf(b.id, null, config.entityMap[b.id]), look: deviceLook(b.id, looks) }];
    }));
  }, [manifest, floors, config, access, looks]);
  // ⚠️ PLACED AGAIN ONLY WHEN WHAT IT PLACES CHANGES (speed audit): the spots are made again at every push from the
  // villa's system, the placement pass is the costly part. Their key is every field the pass reads (where, which,
  // and the whole look: a lamp switched on can change its room chip); JSON drops only the look's statusRule, a
  // function the pass never reads (a window's pills do). The drawing itself (each badge's picture, a card's cells)
  // is read from `looks` at every draw, so a badge whose look changes is drawn again either way.
  const spotsKey = badgeSpots ? JSON.stringify(badgeSpots) : "";
  const place = useMemo((): PicturePlacement | null => (badgeSpots
    ? placePictureBadges(badgeSpots, { w, h, cover }, { metrics, iconScale: config.entityIconScale, rooms: resolvedRooms, open: openChip })
    : null), [spotsKey, w, h, cover, metrics, config.entityIconScale, resolvedRooms, openChip]);
  // the opened chip is gone (its room went quiet, the screen changed): folded, so it does not spring open again
  const drawnOpen = place?.chips.find((c) => c.open)?.key ?? null;
  useEffect(() => { if (openChip && place && !drawnOpen) setOpenChip(null); }, [openChip, place, drawnOpen]);

  // ── Every button drawn, and where: a remote's arrows go from one to the next ───────────────────────────────────
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const spots = useRef(new Map<string, { x: number; y: number }>());
  const moveFocus = useCallback((from: string, arrow: Arrow) => {
    const at = spots.current.get(from);
    if (!at) return;
    const next = badgeToward(at, [...spots.current].filter(([k]) => k !== from).map(([id, p]) => ({ id, ...p })), arrow);
    if (next) buttons.current.get(next)?.focus();
  }, []);
  /** A button's ref and its centre, for the arrows (none for one the arrows skip). */
  const reg = (key: string, at: { x: number; y: number } | null) => (el: HTMLButtonElement | null) => {
    if (el) buttons.current.set(key, el); else buttons.current.delete(key);
    if (el && at) spots.current.set(key, at); else spots.current.delete(key);
  };
  // ⚠️ WHILE A CHIP IS OPEN, a tap anywhere off it only folds it (the 3D map's rule, SceneManager)
  const act = (inOpenChip: boolean, f: (x: number, y: number) => void) => (x: number, y: number) => {
    if (openChip && !inOpenChip) { setOpenChip(null); return; }
    f(x, y);
  };

  const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;

  return (
    <div ref={boxRef} className="picture-view"
      style={{ background: `linear-gradient(to bottom, ${sky.top}, ${sky.bottom})` }}
      onClick={(e) => { if (openChip && !(e.target as Element).closest("button")) setOpenChip(null); }}>
      {sky.body && w > 0 && (
        <svg className={`picture-sky-body ${sky.body.kind}`} aria-hidden="true" width={SKY_BODY_PX} height={SKY_BODY_PX}
          viewBox="-1.5 -1.5 3 3" style={{ left: sky.body.x * w, top: sky.body.y * h }}>
          {sky.body.kind === "sun" ? <circle r={1} /> : (
            <>
              <circle className="moon-dark" r={1} />
              <path className="moon-lit" d={moonPath(1, sky.body.fraction, sky.body.waxing)} />
            </>
          )}
        </svg>
      )}
      {pictures.kind === "none" && (
        <div className="picture-view-empty" role="status">
          <div className="body-text">The pictures of the villa are not ready yet.</div>
          <div className="muted body-text">They are made the next time {MAKERS} opens VESTA UI on a computer or phone.</div>
        </div>
      )}
      {pictures.kind === "loading" && (
        <VillaLoading />
      )}
      {floors.map(({ floor, rect }) => (
        <div key={floor.floor} className="picture-floor"
          style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}>
          <img className="picture-floor-image" alt={`Floor ${floor.label}`} draggable={false}
            src={viewUrl(night ? floor.night : floor.day, pictures.kind === "ready" ? pictures.version : undefined)} />
          <svg className="picture-rooms" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
            {manifest!.rooms.filter((r) => r.floor === floor.floor && lit.rooms.has(roomKey(r.name))).map((r) => (
              <polygon key={r.name} className="picture-room-glow" points={r.pts.map(([u, v]) => `${u},${v}`).join(" ")}
                fill={lit.alarms?.has(roomKey(r.name)) ? STATUS_COLOR.warn : STATUS_COLOR.active}
                stroke={lit.alarms?.has(roomKey(r.name)) ? STATUS_COLOR.warn : STATUS_COLOR.active} />
            ))}
          </svg>
          {overlayItems.map(({ kind, items }) => (
            <Fragment key={kind.key}>{kind.draw(items.filter((i) => i.floor === floor.floor), rect, live)}</Fragment>
          ))}
          <span className="picture-floor-label">{floor.label}</span>
        </div>
      ))}
      {place && (() => {
        const { scale, metrics: m, summary: sm } = place;
        const rest = categorySurface("others", "off");
        const shadow = cssBadgeShadow("surface", scale);
        const square = m.badgeDiameterPx * scale;
        return (
          <>
            {/* ── ROOM CHIPS: as renderChips draws them — one line per room shown (its name and its count pill in
                its health colour), a merged chip folded behind a `+N` pill on its bottom border ──────────────── */}
            {place.chips.map((chip) => {
              const model = roomChipModel(chip, false, () => false);
              const lay = drawnLayout(chip);
              const open = !!chip.open;
              const unit = sm.size * scale;
              const left = chip.x + lay.dx - lay.halfW, top = chip.y + lay.dy - 2 * lay.halfH;
              const colW = (2 * lay.halfW) / lay.cols;
              const ring = badgeRing(rest, m.cardHeightPx, m);
              const z = PICTURE_Z + (open ? MAP_Z.openChip : MAP_Z.foldedChip);
              const pillPx = sm.countSize * scale;
              const hold = act(open, () => onClusterPicked(model.displayName, model.entityIds, model.roomNames));
              const zone = chipTabZone(chip);
              return (
                <Fragment key={chip.key}>
                  <div className="picture-chip" aria-hidden="true" style={{ left, top, width: 2 * lay.halfW, height: lay.rows * unit, zIndex: z,
                    background: rest.fill, border: `${ring.px * scale}px solid ${ring.color}`, boxShadow: shadow,
                    borderRadius: sm.size * BADGE_CORNER_FRACTION * scale }} />
                  {model.slots.map((slot, i) => {
                    const line = model.lines[slot];
                    const { col, row } = chipLineCell(i, lay.rows);
                    const box = { left: left + col * colW, top: top + row * unit, width: colW, height: unit };
                    const key = `chip:${chip.key}:${line.key}`;
                    const pill = countBadgeImage({ text: line.count, ...healthPill(line.health),
                      drawnPx: Math.round(pillPx * dpr), fontOfSize: sm.countFont / sm.countSize });
                    return (
                      <PictureButton key={key} className="picture-chip-line" box={box} z={z} setRef={reg(key, centreOf(box))}
                        label={`${line.room}: ${line.count} ${line.entityIds.length === 1 ? "device" : "devices"}, show its controls`}
                        onTap={act(open, () => onRoomPicked(line.room))} onHold={hold}
                        onArrow={(a) => moveFocus(key, a)}>
                        <span className="picture-chip-name" style={{ paddingLeft: m.chipTextPadPx * scale, paddingRight: pillPx + m.chipTextPadPx * scale,
                          fontSize: sm.font * scale, lineHeight: `${unit}px`, color: rest.ink, fontFamily: GUI_FONT_FAMILY }}>{line.label}</span>
                        <img className={line.health === "alert" ? "urgent" : undefined} src={pill} alt="" draggable={false} style={{
                          width: pillPx, height: pillPx, right: CHIP_COUNT_INSET_PX * scale, top: (unit - pillPx) / 2 }} />
                      </PictureButton>
                    );
                  })}
                  {model.toggle && zone && (() => {
                    const key = `chip:${chip.key}:toggle`;
                    const img = tabBadgeImage({ label: model.toggle.label, ...healthPill(model.toggle.health),
                      drawnPx: Math.round(pillPx * dpr), fontOfSize: sm.countFont / sm.countSize });
                    const box = { left: zone.cx - zone.hw, top: zone.cy - zone.hh, width: 2 * zone.hw, height: 2 * zone.hh };
                    const pillW = (pillPx * img.w) / img.h;
                    // the pill straddles the lines' bottom border, its tap zone larger (roomChips.chipTabZone)
                    const pillTop = chip.y + lay.dy - lay.overhang - pillPx / 2 - box.top;
                    const hidden = chip.lines.length - model.slots.length;
                    return (
                      <PictureButton key={key} className="picture-chip-toggle" box={box}
                        z={PICTURE_Z + (open ? MAP_Z.openChipPill : MAP_Z.foldedChip)} setRef={reg(key, centreOf(box))}
                        label={open ? "Show fewer rooms" : `Show ${hidden} more ${hidden === 1 ? "room" : "rooms"}`}
                        onTap={act(open, () => setOpenChip(open ? null : chip.key))} onHold={hold}
                        onArrow={(a) => moveFocus(key, a)}>
                        <img className={model.toggle.health === "alert" ? "urgent" : undefined} src={img.url} alt="" draggable={false}
                          style={{ width: pillW, height: pillPx, left: (box.width - pillW) / 2, top: pillTop }} />
                      </PictureButton>
                    );
                  })()}
                </Fragment>
              );
            })}
            {/* ── GROUP CARDS: as updateEntityGroups draws them — each cell that device's own badge picture ───── */}
            {place.cards.map((card) => {
              const { lay } = card;
              const model = groupCardModel(card.ids.map((id) => ({ id, look: deviceLook(id, looks), reported: !!entities[id], occluded: false })),
                lay.cells, false);
              const surface = categorySurface("others", summaryFrameState(model.frame));
              const ring = badgeRing(surface, m.cardHeightPx, m);
              const openList = act(false, () => onClusterPicked(card.room, card.ids, []));
              const chipPx = lay.chip * scale;
              return (
                <Fragment key={card.key}>
                  {lay.cards.map((sub, k) => {
                    const box = { left: card.x + (sub.left - sub.width / 2) * scale, top: card.y + (sub.top - sub.height / 2) * scale,
                      width: sub.width * scale, height: sub.height * scale };
                    // off its cells, a card opens its devices' list; the arrows go to its cells
                    return (
                      <PictureButton key={`${card.key}:${k}`} className="picture-card" box={box} z={PICTURE_Z + MAP_Z.card} tabIndex={-1}
                        setRef={reg(`${card.key}:${k}`, null)} label={`${card.ids.length} devices in ${card.room}, open their list`}
                        onTap={openList} onHold={openList} onArrow={() => {}}
                        style={{ background: surface.fill, border: `${ring.px * scale}px solid ${ring.color}`, boxShadow: shadow,
                          borderRadius: lay.pitch * BADGE_CORNER_FRACTION * scale }} />
                    );
                  })}
                  {model.cells.map((cell, k) => {
                    const id = cell.id;
                    const cx = card.x + lay.cellLeft(k) * scale, cy = card.y + lay.cellTop(k) * scale;
                    const box = { left: cx - (lay.zoneW * scale) / 2, top: cy - (lay.zoneH * scale) / 2, width: lay.zoneW * scale, height: lay.zoneH * scale };
                    const { bake } = deviceBadge(id, looks);
                    const src = badgeImage({ ...bake, ring: "baked", bakePx: chipPx * dpr, glyphScale: glyphScaleFor(m, false, lay.chip) });
                    const key = `cell:${id}`;
                    return (
                      <PictureButton key={key} className="picture-cell" box={box} z={PICTURE_Z + MAP_Z.card} setRef={reg(key, { x: cx, y: cy })}
                        label={label(id)} entity={id}
                        onTap={act(false, (x, y) => onEntityPicked(id, x, y))} onHold={act(false, (x, y) => onEntityLongPressed(id, x, y))}
                        onArrow={(a) => moveFocus(key, a)}>
                        <img className={isUrgent(cell) ? "urgent" : undefined} src={src} alt="" draggable={false}
                          style={centredIn(box, chipPx * PICTURE_SCALE)} />
                      </PictureButton>
                    );
                  })}
                </Fragment>
              );
            })}
            {/* ── SINGLE BADGES: on their spots, the picture PICTURE_SCALE larger than its square (its pills' margin) ── */}
            {place.badges.map((b) => {
              const { bake } = deviceBadge(b.id, looks);
              const src = badgeImage({ ...bake, ring: "baked", bakePx: square * dpr });
              const box = { left: b.x - square / 2, top: b.y - square / 2, width: square, height: square };
              return (
                <PictureButton key={b.id} className="picture-badge" box={box} z={PICTURE_Z + MAP_Z.badge} setRef={reg(b.id, b)}
                  label={label(b.id)} entity={b.id}
                  onTap={act(false, (x, y) => onEntityPicked(b.id, x, y))} onHold={act(false, (x, y) => onEntityLongPressed(b.id, x, y))}
                  onArrow={(a) => moveFocus(b.id, a)}>
                  <img className={isUrgent(bake) ? "urgent" : undefined} src={src} alt="" draggable={false}
                    style={centredIn(box, square * PICTURE_SCALE)} />
                </PictureButton>
              );
            })}
          </>
        );
      })()}
    </div>
  );
}

/** The sun's or the moon's drawn size, its glow included. */
const SKY_BODY_PX = 72;

/** The badges' stacking over the floors: the 3D map's own ladder (hitResolution.MAP_Z) lifted above the pictures. */
const PICTURE_Z = 10;

const ARROWS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);

/** A square picture of `px` centred in a box (its pills' margin overhangs it). */
const centredIn = (b: { width: number; height: number }, px: number) => ({ width: px, height: px, left: (b.width - px) / 2, top: (b.height - px) / 2 });

const centreOf = (b: { left: number; top: number; width: number; height: number }) => ({ x: b.left + b.width / 2, y: b.top + b.height / 2 });

/** The 3D map's badge metrics for this screen's pointer (badgeMetrics: a finger's, or a mouse's), kept as it changes. */
function usePointerMetrics() {
  const [m, setM] = useState(() => badgeMetricsFor(detectPointerClass()));
  useEffect(() => observePointerClass((p) => setM(badgeMetricsFor(p))), []);
  return m;
}

/** One thing a person can press on the pictures — a badge, a card's cell or the card itself, a chip's line or its
 *  pill — a button over its box. A tap, a click, OK (Enter) or Space taps; a hold of the finger, the mouse, OK or
 *  Space holds (the 3D map's LONG_PRESS_MS); an arrow moves to the next one that way. */
function PictureButton({ box, z, className, label, entity, tabIndex, style, setRef, onTap, onHold, onArrow, children }: {
  box: { left: number; top: number; width: number; height: number }; z: number; className: string; label: string;
  entity?: string; tabIndex?: number; style?: React.CSSProperties;
  setRef: (el: HTMLButtonElement | null) => void;
  onTap: (x: number, y: number) => void; onHold: (x: number, y: number) => void; onArrow: (arrow: Arrow) => void;
  children?: React.ReactNode;
}) {
  const el = useRef<HTMLButtonElement | null>(null);
  const centre = (): [number, number] => {
    const r = el.current?.getBoundingClientRect();
    return r ? [r.left + r.width / 2, r.top + r.height / 2] : [box.left + box.width / 2, box.top + box.height / 2];
  };
  const hold = useLongPress(() => onHold(...centre()), { holdMs: LONG_PRESS_MS, nativeButton: true });
  // OK on a remote is Enter, whose native click comes on the key's DOWN: timed here instead (HUD's Rooms button),
  // so holding it is a hold and a press a tap
  const enter = useRef<{ timer: ReturnType<typeof setTimeout> | null; held: boolean }>({ timer: null, held: false });
  return (
    <button ref={(x) => { el.current = x; setRef(x); }} type="button" className={`picture-item ${className}`}
      data-entity={entity} aria-label={label} title={label} tabIndex={tabIndex}
      style={{ ...style, left: box.left, top: box.top, width: box.width, height: box.height, zIndex: z }}
      onClick={() => { if (!hold.consumeClick()) onTap(...centre()); }}
      onPointerDown={hold.onPointerDown} onPointerUp={hold.onPointerUp} onPointerLeave={hold.onPointerLeave}
      onPointerCancel={hold.onPointerCancel} onPointerMove={hold.onPointerMove}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (ARROWS.has(e.key)) { e.preventDefault(); onArrow(e.key as Arrow); return; }
        if (e.key === "Enter") {
          e.preventDefault();
          if (e.repeat || enter.current.timer) return;
          enter.current.held = false;
          enter.current.timer = setTimeout(() => { enter.current.timer = null; enter.current.held = true; onHold(...centre()); }, LONG_PRESS_MS);
          return;
        }
        hold.onKeyDown(e);
      }}
      onKeyUp={(e) => {
        if (e.key === "Enter") {
          // a tap only for a press this button timed (not the end of one that began elsewhere)
          if (enter.current.timer) { clearTimeout(enter.current.timer); enter.current.timer = null; onTap(...centre()); }
          enter.current.held = false;
          return;
        }
        hold.onKeyUp();
      }}>
      {children}
    </button>
  );
}
