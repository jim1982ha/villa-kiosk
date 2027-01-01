// src/components/settings/SettingsModal.tsx
// Appearance + render/movement tuning. A footer button opens the full Config
// Editor (villa coordinates, entity metadata, bindings, 3D model source) as
// a modal over the live villa. Device badge icons are hardcoded, not
// editable here — see babylon/badgeIcons.ts + badgeIconKeys.ts.
//
// There's no HA URL/token here anymore: the kiosk always reaches Home Assistant
// token-less through the add-on's Supervisor proxy, so there's nothing to enter.

import Window, { WindowHeader } from "@/components/common/Window";
import { eyeHeightOf } from "@/babylon/walkerSpawn";
import ModalFooter, { footerExits } from "@/components/common/ModalFooter";
import RemoteReplacedNote from "./RemoteReplacedNote";
import { useAppNotice } from "@/components/hud/AppNotice";
import SegmentedGroup from "@/components/common/SegmentedGroup";
import InterfaceTheme from "@/components/common/InterfaceTheme";
import OnOffToggle from "@/components/common/OnOffToggle";
import SettingRow, { SettingSlider, settingValue } from "@/components/common/SettingRow";
import {
  ALargeSmall, GlassWater, Sliders, Sunrise, Moon, SunMoon, MousePointerClick, Move, Circle, CreditCard, PanelBottom, Radar,
  Settings2, MessageSquare, Maximize, SunDim, MoonStar, CloudSun, Lightbulb, Map as MapIcon, Eye, Footprints, Languages, Sparkles,
} from "lucide-react";
import ModalTabs, { tabPanel, type ModalTab } from "@/components/common/ModalTabs";
import { TipTitle } from "@/components/common/InfoTip";
import { useConfig } from "@/config/ConfigContext";
import { useProfile } from "@/auth/ProfileContext";
import { roleCan, simpleTopBar, type Capability } from "@/auth/permissions";
import { useHAConfig } from "@/ha/HAStateStore";
import { useDraftedSlice } from "@/hooks/useDraftedSlice";
import { useScenePreview } from "@/hooks/useScenePreview";
import { DEFAULT_SITE_TITLE, type RenderConfig } from "@/config/AppConfig";
import { SETTINGS_KEYS } from "@/config/configSlice";
import type { SceneManager } from "@/babylon/SceneManager";
import { fmtDuration } from "@/components/panels/chartUtils";
import { ANNOUNCEMENT_NOTICE_MS, languageName, tabletLanguages } from "@/messages/announcements";
import { PendingFields } from "@/hooks/useDialogSetting";
import { FullScreenAnnouncements } from "./MessagesSettings";
import WhoGetsMessages from "./WhoGetsMessages";
import { LISTS_TITLE } from "@/messages/recipients";
import { ROLE_LABELS } from "@/auth/roles";
import Button from "@/components/common/Button";
import MapKeys, { MAP_KEYS_TAB, type MapKeysProps } from "@/components/hud/MapKeys";

/** Settings' tabs (ticket 16 of "One inbox", owner 2026-10-28): General, all it held before; Messages, how this
 *  tablet shows the villa's announcements, and (owner, 2026-11-03) the villa's message settings, for a profile that may
 *  edit the villa's setup; Map keys (hud/MapKeys), for a profile that does not open Advanced Settings, where the
 *  others have it (owner, 2026-12-06). */
export type SettingsTab = "general" | "messages" | "map";

interface Props {
  manager: SceneManager | null;
  onClose: () => void;
  /** Open the full Config Editor (a modal over the live villa). */
  onOpenConfigEditor: () => void;
  /** The Map keys tab's lists and tips (hud/MapKeys): this window's for a profile without Advanced Settings. */
  mapKeys: MapKeysProps;
  /** The open tab, held by the caller (pages/screen): the Cockpit's gear opens Messages. */
  tab: SettingsTab;
  onTab: (tab: SettingsTab) => void;
}

const TABS: ModalTab<SettingsTab>[] = [
  { id: "general", label: "General", icon: Settings2 },
  { id: "messages", label: "Messages", icon: MessageSquare },
  { id: "map", label: MAP_KEYS_TAB, icon: MapIcon },
];

export default function SettingsModal({ manager, onClose, onOpenConfigEditor, mapKeys, tab: askedTab, onTab }: Props) {
  const { config } = useConfig();
  const { role } = useProfile();
  const haConfig = useHAConfig();   // not useHA(): the dialog would render again at every push of the villa's states
  // RBAC: which settings areas the active profile may use. Dashboard already
  // refuses to open this modal without "openSettings"; these narrow further.
  const can = (c: Capability) => roleCan(role, c);
  // Map keys is Advanced Settings' tab for a profile that opens it: here, General in its place
  const tab: SettingsTab = askedTab === "map" && can("editConfig") ? "general" : askedTab;

  // Every setting here shows on this device at once: the scene previews on every tick (load-bearing: a walk-speed
  // slider that only took effect on Save would be untunable), a typed or dragged value is written after the one pause
  // (config/dialogSettings, each key's kind; the WHOLE config blob goes to localStorage on each write), and the draft
  // records what THIS dialog changed, item by item (its ledger). Nothing reaches another device before Save:
  //
  //   dirty   = something it changed is not back to what it was, or a change is held for Save
  //   Save    = keep it, send what is held to the villa (Who gets the messages' lists), and forget the ledger (the
  //             villa's settings then go to every device)
  //   Discard = put exactly those items back on this device, drop what is held
  //
  // All of that is useDraftedSlice. ⚠️ THE SLICE IS EVERY KEY THIS DIALOG WRITES (configSlice SETTINGS_KEYS, listed
  // once) — and it is the ONLY way this dialog writes (tests/oracles/settings_baseline.mjs, settings_save.mjs).
  const slice = useDraftedSlice(SETTINGS_KEYS);
  const v = slice.view;
  const languages = [...new Set([...tabletLanguages(v.chatLanguages), v.tabletLanguage])];
  // The 3D view follows what this dialog shows (hooks/useScenePreview): a slider is felt while it is dragged, and
  // Cancel puts the view back by the same path. ⚠️ NO SLIDER MOVES THE SCENE ITSELF (to 2.496.499, Cancel within the
  // half-second the write waits left the camera at the cancelled eye height).
  useScenePreview(manager, v);

  // ⚠️ ONE WAY OF SAVING (owner, 2026-11-06): every control here, Who gets the messages' lists included, waits for
  // Save; nothing is saved at once (the "already saved" sections Cancel used to name are gone)
  const commit = {
    dirty: slice.dirty,
    saving: slice.saving,
    error: slice.problem,
    save: slice.save,
    // The sliders, the fields and the scene's preview read the slice's view,
    // so they all follow the reverted config with nothing to re-apply.
    discard: () => { slice.discard(); },
  };

  // Escape and the backdrop are Cancel (ModalFooter's footerExits, the footer's own): every change undone, said in a
  // passing notice — no question first (owner, 2026-10-20).
  const notice = useAppNotice();
  const closeModal = footerExits(commit, onClose, notice).cancel;

  // Shown as typed, stored trimmed.
  const applySiteTitle = (text: string) => slice.set({ siteTitle: text }, { stored: { siteTitle: text.trim() } });

  // Render tuning, previewed on the scene while dragging (useScenePreview), so the user can iterate on look/perf
  // without saving + reloading.
  const applyRender = (patch: Partial<RenderConfig>) => slice.set({ render: { ...v.render, ...patch } });
  const applyEyeHeight = (h: number) => slice.set({ eyeHeight: h });
  const applyWalkSpeed = (speed: number) => slice.set({ walkSpeed: speed });
  const eyeHeight = eyeHeightOf(v.eyeHeight);

  return (
    <Window kind="content" label="Settings" onClose={closeModal} className="settings-modal">
      <WindowHeader title="Settings">
        {/* the interface's theme: applied at once, outside this window's Save and Cancel (common/InterfaceTheme) */}
        <InterfaceTheme />
      </WindowHeader>
      {/* every profile that opens Settings: the Cockpit's gear opens it on Messages for the same profiles (doors.settings) */}
      {/* ⚠️ MAP KEYS WHERE THE PROFILE'S OWN SETTINGS OPEN (owner, 2026-12-06: the (?) "as a tab in the Advanced Settings
          modal"): a profile that opens Advanced Settings has it there, one that does not (a guest, the facility
          manager) here — one tab, never both */}
      <ModalTabs tabs={can("editConfig") ? TABS.filter((t) => t.id !== "map") : TABS} active={tab} onSelect={onTab}
        label="Settings Sections" panelId="settings-panel" />

      <div className="modal-body" {...tabPanel("settings-panel", TABS.find((t) => t.id === tab)?.label)}>

      {tab === "map" && <MapKeys {...mapKeys} />}

      {tab === "messages" && (
        // ⚠️ ONE SECTION FOR FULL SCREEN (owner, 2026-11-03): this tablet's switch, then the villa's list, each picked
        // announcement with its own seconds (moved here from Advanced Settings' Messages tab, which is gone). The list
        // and "Who gets the messages" only for a profile that may edit the villa's setup. Both through this dialog's one
        // draft like every option here (Save keeps, Cancel puts back; the seconds wait in the draft's pending store, a
        // list's change is held there until Save sends it to the villa).
        <PendingFields pending={slice.pending}>
          <TipTitle title="Full-Screen Announcements" tip={<>
            The selected announcements are displayed in full screen on every device where full screen is on, each for
            its own display time, and remain in the Cockpit's Inbox. A device with full screen off displays them under
            the category bar for
            {" "}{fmtDuration(ANNOUNCEMENT_NOTICE_MS)}.
          </>} />
          <OnOffToggle ariaLabel="Full Screen on This Device" title="Display selected announcements in full screen on this device"
            on={v.ringsFullScreen} onChange={(ringsFullScreen) => slice.set({ ringsFullScreen })}
            icon={<Maximize size={16} />} label="Full Screen on This Device" />
          {can("editConfig") && (
            <FullScreenAnnouncements value={v.fullScreen} onChange={(fullScreen) => slice.set({ fullScreen })} />
          )}
          {can("editConfig") && (
            <>
              <TipTitle title={LISTS_TITLE} tip={<>
                Recipients of the villa's alerts and VESTA's messages on Telegram. Urgent (P1) alerts are sent to both
                lists, P2 alerts to the {ROLE_LABELS.ops}. If a list is empty, they are sent to every Telegram chat.
              </>} />
              <WhoGetsMessages languages={v.chatLanguages} onLanguages={(chatLanguages) => slice.set({ chatLanguages })} />
            </>
          )}
          {/* ticket 28 of "One inbox" (owner, 2026-10-30): which of the chats' languages this tablet shows VESTA's
              messages in (messages/announcements tabletLanguages), the current pick kept so it can be undone; owner,
              2026-11-03: "very badly explained … clearer and also shorter": NOTHING drawn while there is nothing to
              choose (every chat in English) */}
          {languages.length > 1 && (
              <SettingRow icon={<Languages size={16} />} label="Language on This Device"
                tip="The display language of VESTA's messages on this device, selected from the chat languages above.">
                <SegmentedGroup ariaLabel="Language on This Device" active={v.tabletLanguage}
                  onChange={(code) => slice.set({ tabletLanguage: code })}
                  options={languages.map((code) => (
                    { key: code, title: `VESTA's messages in ${languageName(code)} on this device`, label: languageName(code) }))} />
              </SettingRow>
          )}
        </PendingFields>
      )}

      {tab === "general" && (
      <>
      {/* RBAC: shared branding — administration, not personal taste. */}
      {can("editConfig") && (
        <label className="named-field">
          <span>Dashboard Title</span>
          <input
            value={v.siteTitle}
            onChange={(e) => applySiteTitle(e.target.value)}
            onBlur={slice.flush}
            placeholder={haConfig?.location_name || DEFAULT_SITE_TITLE}
          />
        </label>
      )}

      {/* ── Visual & UI tuning ──────────────────────────────────────────
          Render quality, camera/movement and device icons. Available to any
          profile with "customizeAppearance" (guests included) — these are
          per-device comfort settings, not administration. */}
      {can("customizeAppearance") && (
      <>

      {/* ⚠️ THE SIZE OF VESTA'S WORDS, FOR THIS DEVICE (owner, 2026-12-28: nobody could make them bigger), and its bars.
          Felt at once, kept by Save as every control here. */}
      <div className="section-title">Text &amp; Bars</div>
      <div className="setting-line">
        <SettingRow icon={<ALargeSmall size={16} />} label="Text Size" tip={<>
          The text size of VESTA's windows and bars on this device. The size of the map badges is set in {MAP_KEYS_TAB}.
        </>}>
          <SegmentedGroup ariaLabel="Text Size on This Device" active={v.textSize} onChange={(textSize) => slice.set({ textSize })} options={[
            { key: "normal", label: "Normal" },
            { key: "large", label: "Large" },
          ]} />
        </SettingRow>
        <OnOffToggle ariaLabel="Glass Bars" title="Transparent bars and menus over the villa"
          on={v.glassBars} onChange={(glassBars) => slice.set({ glassBars })}
          icon={<GlassWater size={16} />} label="Glass Bars" tip="Displays the bars and menus over the villa as transparent. Off displays them as solid. Applies to this device." />
        <OnOffToggle ariaLabel="Summary Bar" title="Summary Bar at the bottom of the screen"
          on={v.showSummaryBar} onChange={(showSummaryBar) => slice.set({ showSummaryBar })}
          icon={<PanelBottom size={16} />} label="Summary Bar" tip="The row of tiles at the bottom of the screen." />
      </div>

      {/* ── Render quality & look ────────────────────────────────────────
          Fixed at the "high" look by design (AppConfig.DEFAULT_RENDER) —
          no picker, and no "reset" affordance either now: with only three
          sliders left (Brightness/Night dimming/Light effect) each already
          shows its own live value, so resetting a look that's no longer a
          multi-dial preset just means dragging them back — not worth a
          dedicated button. Day/night warmth is handled automatically. */}
      <div className="section-title">Rendering &amp; Appearance</div>

      {/* ⚠️ ONE LINE PER SETTING ON A PHONE (owner, 2026-11-03: "show the other menu (toggle, slider, etc) with the same
          layout, for consistency"): each is common/SettingRow. ⚠️ ON A WIDE SCREEN, ONE SET OF COLUMNS FOR THE WHOLE WINDOW
          (owner, 2026-12-28, as the facility manager: "the menus and toggles appear mis-placed"): each line shared its width
          between the controls the profile may see, so with Room glow missing nothing lined up with the line under it. A
          .setting-line is a GROUP now: its settings fill the columns in order, those a profile does not have leave no gap,
          the choices together, then the sliders. */}
      <div className="setting-line">
        <OnOffToggle ariaLabel="Blue glow for selectable devices" title="Blue glow around selectable devices"
          on={v.highlightInteractive} onChange={(highlightInteractive) => slice.set({ highlightInteractive })}
          icon={<MousePointerClick size={16} />} label="Selectable Glow" />
        {can("editConfig") && (
          <OnOffToggle ariaLabel="Room Glow and Camera Cones" title="Room Glow and Camera Cones, on every device"
            on={v.roomGlowAndCones} onChange={(roomGlowAndCones) => slice.set({ roomGlowAndCones })}
            icon={<Radar size={16} />} label="Room Glow" tip={<>
              Illuminates the room when a sensor is triggered: red for a detection, green for an open door, amber for
              an alarm. Also displays the camera's cone when a person is detected (the devices themselves still glow).
              Applies to every device.
            </>} />
        )}
        <OnOffToggle ariaLabel="Natural scrolling" title="Natural scrolling in the bird's-eye view"
          on={v.naturalScrolling} onChange={(naturalScrolling) => slice.set({ naturalScrolling })}
          icon={<Move size={16} />} label="Natural Scroll" />
        {/* ⚠️ NO PARAGRAPH UNDER AN OPTION (owner, 2026-10-22): its explanation is ONE (i) on its name (common/InfoTip). */}
        <SettingRow icon={<MapIcon size={16} />} label="Map Style" tipLabel="About Map Style" tip={<>
          Icon: a badge with the reading on a small pill. Card: a coloured card with icon and reading. The badge size, {settingValue.times(config.entityIconScale)}, is set in {MAP_KEYS_TAB}
          {simpleTopBar(role) ? "" : " or with the +/- buttons in the top bar"}.
        </>}>
          <SegmentedGroup ariaLabel="Map Badge Style" active={v.badgeStyle} onChange={(badgeStyle) => slice.set({ badgeStyle })} options={[
            { key: "classic", title: "Icon style, with the reading on a small pill under the icon", label: <><Circle size={16} /> Icon</> },
            { key: "card", title: "Card style, with the reading beside the icon (default)", label: <><CreditCard size={16} /> Card</> },
          ]} />
        </SettingRow>
        {/* the day/night preview override (AppConfig's dayNightPreview) only means anything for BAKED villas, whose
            day/night is a pre-rendered atlas crossfade worth previewing */}
        {(manager?.lightingMode()?.structureUnlit ?? false) && (
          // Sunrise, not Sun, for "Day": the Interface theme in the header uses Sun for its Light option. ⚠️ Distinct
          // from that INTERFACE theme: this relights the VILLA, that one themes the panels; the written name keeps
          // them apart.
          // ⚠️ AT THE RIGHT OF ITS NAME ON A PHONE TOO, AS THE INTERFACE THEME SITS IN THE HEADER (owner, 2026-11-16):
          // three icons, their own width (`icon-choice`, 04-modals.css), never the whole line under the name.
          <SettingRow className="icon-choice" icon={<CloudSun size={16} />} label="Villa Lighting" tip={<>
            Sets the villa to day or night lighting, or follows the actual cycle on Auto. Applies to the 3D model; the
            Interface Theme in the header applies to the panels only.
          </>}>
            <SegmentedGroup ariaLabel="Villa Lighting" layout="natural"
              active={v.render.dayNightPreview ?? "auto"} onChange={(dayNightPreview) => applyRender({ dayNightPreview })} options={[
              { key: "day", title: "Day lighting", label: <Sunrise size={17} /> },
              { key: "night", title: "Night lighting", label: <Moon size={17} /> },
              { key: "auto", title: "Automatic, following the actual day/night cycle", label: <SunMoon size={17} /> },
            ]} />
          </SettingRow>
        )}
        {/* what a villa's surfaces reflect (babylon/surfaceShine.ts), shown only for a model file that carries real
            shine values: on any other the setting would do nothing. Off is the look before it, kept so the two can be
            compared on one device (owner, 2026-12-23) */}
        {(manager?.hasSurfaceShine() ?? false) && (
          <OnOffToggle ariaLabel="Surface Gloss" title="Glossy surfaces of the villa reflect the sun and the sky"
            on={v.render.surfaceShine !== false} onChange={(surfaceShine) => applyRender({ surfaceShine })}
            icon={<Sparkles size={16} />} label="Surface Gloss" tip={<>
              Polished and metal surfaces of the 3D model reflect the sun and the sky; matt surfaces are not affected.
              Off removes the reflections. Applied immediately.
            </>} />
        )}
      </div>

      {/* Brightness/Night dimming apply to every villa. ⚠️ A SLIDER'S VALUE AT THE END OF ITS NAME'S LINE, ITS TRACK UNDER
          (common/SettingSlider, owner 2026-11-06: "Night dimming · / 0.5×" wrapped on a phone) */}
      <div className="setting-line">
        <SettingSlider icon={<SunDim size={16} />} label="Brightness" value={settingValue.times(v.render.exposure)}
          tip="The overall exposure of the 3D view. Applied immediately." min={0.6} max={2} step={0.05} at={v.render.exposure}
          onChange={(exposure) => applyRender({ exposure })} />
        <SettingSlider icon={<MoonStar size={16} />} label="Night Dimming" value={settingValue.times(v.render.nightDimming)}
          tip="The dimming level of device lights at night. A villa with predefined night lighting is not affected. Applied immediately." min={0} max={1} step={0.1} at={v.render.nightDimming}
          onChange={(nightDimming) => applyRender({ nightDimming })} />
        {/* Light effect strength scales a lit fixture's room illumination in BOTH villa flavours (2.31.0): the floor
            "light pool" decal in baked-lighting villas (babylon/LightPools.ts), the real PointLight's intensity in
            non-baked ones. */}
        <SettingSlider icon={<Lightbulb size={16} />} label="Light Effect Strength" value={settingValue.times(v.render.lightPoolIntensity)}
          min={0.3} max={2} step={0.1} at={v.render.lightPoolIntensity}
          onChange={(lightPoolIntensity) => applyRender({ lightPoolIntensity })} />
      </div>

      {/* ── Camera & movement: first-person walk-through comfort (Natural scrolling, a bird's-eye setting, is above). */}
      <div className="section-title">First-Person View</div>
      <div className="setting-line">
        <SettingSlider icon={<Eye size={16} />} label="Eye Height" value={settingValue.metres(eyeHeight)}
          min={0.8} max={2.2} step={0.05} at={eyeHeight} onChange={applyEyeHeight} />
        <SettingSlider icon={<Footprints size={16} />} label="Walking Speed" value={settingValue.times(v.walkSpeed)}
          min={0.3} max={3} step={0.1} at={v.walkSpeed} onChange={applyWalkSpeed} />
      </div>

      </>
      )}
      </>
      )}

      </div>{/* end modal-body */}

      {/* Save and Cancel are the footer's (footerExits); Escape and the backdrop run the same Cancel. */}
      <RemoteReplacedNote replaced={slice.replaced} onDismiss={slice.dismissReplaced} />
      <ModalFooter
        leading={can("editConfig") ? (
          // the footer's own button: the same pill, size, icon and word as Save and Cancel (owner, 2026-10-22)
          <Button icon={<Sliders size={18} aria-hidden />} onClick={onOpenConfigEditor} label="Advanced Settings"
            shortOnPhone>Advanced Settings</Button>
        ) : undefined}
        commit={commit}
        onClose={onClose}
      />
    </Window>
  );
}
