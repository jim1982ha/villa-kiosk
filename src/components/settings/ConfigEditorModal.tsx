// src/components/settings/ConfigEditorModal.tsx
// The full Config Editor, as a modal OVER the live villa (not a separate route).
// Opened from the Settings modal's footer; "Back" returns to Settings. Rendering
// it over the mounted Dashboard is what avoids the full GLB re-download/re-parse
// that the old /config route caused every time you left it — every edit here
// already applies to the live scene on this device (its setting's row, useDialogSetting), so there is
// nothing to reload on the way out.

import Window, { WindowHeader } from "@/components/common/Window";
import { roleCan } from "@/auth/permissions";
import { useState, type ReactNode } from "react";
import { PendingFields, typedNumber, useDialogSetting } from "@/hooks/useDialogSetting";
import type { TypedSetting } from "@/config/dialogSettings";
import type { AppConfig } from "@/config/AppConfig";
import { villaBounds } from "@/config/villaSettings";
import { Boxes, CalendarClock, Home, Image as ImageIcon, LogOut, Map as MapIcon, Wrench } from "lucide-react";
import SettingRow, { SettingSlider, settingValue } from "@/components/common/SettingRow";
import ToolGroup from "@/components/common/ToolGroup";
import { HoverCard, TipTitle } from "@/components/common/InfoTip";
import ModalTabs, { tabPanel, type ModalTab } from "@/components/common/ModalTabs";
import { useConfig } from "@/config/ConfigContext";
import { northOffsetFacing } from "@/babylon/skyMoment";
import { useProfile } from "@/auth/ProfileContext";
import CentralModelInfo from "./CentralModelInfo";
import { useGlbUpload, UploadModelButton, UploadProblem } from "./useGlbUpload";
import ConfigEditor from "./ConfigEditor";
import DeviceSettingsWindow from "./DeviceSettingsWindow";
import TelemetryPanel from "./TelemetryPanel";
import GroupedDevices from "./GroupedDevices";
import UnavailableByDesign from "./UnavailableByDesign";
import EntityPicker from "./EntityPicker";
import AskFirstButton from "@/components/common/AskFirstButton";
import MaintenanceMode from "./MaintenanceMode";
import ModalFooter, { footerExits } from "@/components/common/ModalFooter";
import RemoteReplacedNote from "./RemoteReplacedNote";
import { useAppNotice } from "@/components/hud/AppNotice";
import { useDraftedSlice } from "@/hooks/useDraftedSlice";
import { ADVANCED_SETTINGS_KEYS } from "@/config/configSlice";
import ProblemLine from "@/components/common/ProblemLine";
import Button from "@/components/common/Button";
import OnOffToggle from "@/components/common/OnOffToggle";
import MapKeys, { MAP_KEYS_TAB, type MapKeysProps } from "@/components/hud/MapKeys";
import { deviceView, switchDeviceView, try3dAgain, type DeviceView } from "@/utils/deviceVerdict";

/** ⚠️ EVERY TAB CARRIES TWO PANELS, AND THAT IS A RULE RATHER THAN AN
 *  ACCIDENT. This screen was a stack of six collapsible sections and read as
 *  clutter; splitting it one-section-per-tab would have traded a long scroll
 *  for six tabs that each hold one control, which is worse — Location is two
 *  number fields and Session is one button. Two panels per tab is what makes
 *  each one a SUBJECT ("where the villa is", "what devices exist", "what this
 *  box is doing") rather than a container.
 *
 *  System holds a third since 2.496.454: how long the maintenance record is kept, a setting of what this box does
 *  with the villa's records (owner, 2026-10-20: moved here from the add-on's configuration page).
 *
 *  ⚠️ EVERY TAB IS EVERY VISITOR'S: only a profile that edits the villa's set-up opens this window (pages/surfaces
 *  mayOpen, the editDevices door), so no tab is filtered by role.
 *
 *  Map keys (hud/MapKeys) is the top bar's (?) window made a tab (owner, 2026-12-06: "move the (?) icon and add it as a
 *  tab in the Advanced Settings modal"): what the map's colours, marks and keys mean, and the badges' size. A profile
 *  that does not open this window has it in Settings (SettingsModal). */
type SettingsTab = "villa" | "devices" | "system" | "map";

const TABS: ModalTab<SettingsTab>[] = [
  { id: "villa", label: "Villa", icon: Home },
  { id: "devices", label: "Devices", icon: Boxes },
  // ⚠️ NO MESSAGES TAB (owner, 2026-11-03: its settings "shall appear directly in the main Settings page"): they are in
  // Settings › Messages, for the same profiles.
  { id: "system", label: "System", icon: Wrench },
  { id: "map", label: MAP_KEYS_TAB, icon: MapIcon },
];

interface Props {
  /** Return to the Settings modal this was opened from. */
  onBack: () => void;
  /** Opened from a device window's Edit: that device, whose own settings open instead (DeviceSettingsWindow). */
  focusEntityId?: string;
  /** The Map keys tab's lists and tips (hud/MapKeys). */
  mapKeys: MapKeysProps;
  /** The heading the 3D view looks along, in degrees (SceneManager.viewHeadingDeg) — what "Set North" adopts. */
  viewHeadingDeg?: () => number | null;
}

/** Villa coordinates (drive sun tracking). Applies live on blur rather than
 *  needing a Save button — guards against a half-typed number (e.g. "-8.")
 *  briefly producing NaN mid-edit. */
function VillaCoordinates() {
  const { config } = useConfig();
  // The SAME drafted-field seam every other Settings field uses (2.496.194):
  // the input shows the draft while one exists and the LIVE value otherwise.
  // This held its own `useState(String(config.latitude))`, never resynced —
  // Dashboard adopts Home Assistant's location once, asynchronously, and when
  // that landed with this dialog open the field kept the old number and a
  // blur wrote it back over the adopted one. A half-typed number ("-")
  // writes nothing; the field simply lapses to the stored value.
  // ⚠️ THE TYPED TEXT WAITS IN THE DIALOG'S ONE STORE (useDialogSetting, a `typed` row): Save lights while it is
  // typed, and closing before the pause no longer drops it. What is no number is said (typedNumber).
  const coord = (key: "latitude" | "longitude", label: string, field: TypedSetting<string>) => (
    <label className="named-field villa-location-coord">
      <span>{label}</span>
      <input inputMode="decimal"
        {...typedNumber(field, coordinateText(config[key]), (text) => coordinateWrite(key, text), label, "a number")} />
    </label>
  );
  const lat = useDialogSetting<"latitude", string>("latitude");
  const lng = useDialogSetting<"longitude", string>("longitude");
  return (
    <>
      {coord("latitude", "Latitude", lat)}
      {coord("longitude", "Longitude", lng)}
    </>
  );
}

/** A stored coordinate as the field shows it while it is not being typed: six decimals at most, about 10 cm on the
 *  ground (owner, 2026-11-06: the villa's system hands it with thirteen); the stored number is never rounded. */
function coordinateText(n: number): string {
  return String(Number(n.toFixed(6)));
}

/** What a coordinate typed writes: the number, or nothing while it is not one yet. */
function coordinateWrite(key: "latitude" | "longitude", text: string): Partial<AppConfig> | null {
  const n = Number(text);
  return Number.isFinite(n) && text.trim() !== "" ? { [key]: n } : null;
}
/** Which way the model faces (owner, 2026-10-12: moved here from Settings, below
 *  the villa's coordinates — both place the villa on the real Earth, and the sun
 *  is drawn from the two together). The sun and moon are computed from the
 *  coordinates and the clock, but which way the MODEL faces is whatever its
 *  floor-plan export produced: this turns the whole sky to match. Set North
 *  stores the offset that makes the view's heading true north
 *  (skyMoment.northOffsetFacing — it stored the heading itself until
 *  2.496.404, and the morning sun came up in the west). Ships at 0 rather than a seeded guess, which
 *  would be right for one villa only. The sky on this device follows each step; other devices get it at Save. */
function NorthOffset({ viewHeadingDeg }: { viewHeadingDeg?: () => number | null }) {
  const { config } = useConfig();
  const north = useDialogSetting("northOffsetDeg");
  const deg = config.northOffsetDeg;
  return (
    // ⚠️ ONE SETTING LINE, Set North THEN ITS SLIDER (owner, 2026-11-03: the title "shall be associated to both", the
    // slider half as wide so the coordinates are no longer cut; owner, 2026-11-06: every slider the one SettingSlider,
    // its value at the end of its name's line, Set North a secondary button like every other)
    <div className="villa-location-north">
      <SettingSlider label="Model North Offset" value={settingValue.degrees(deg)} min={0} max={359} step={1} at={deg}
        tip={<>
          Face the villa's true north side and press Set North, or adjust the slider until the shadows match. Affects
          only the direction of sunlight; sunrise and sunset times are not modified.
        </>}
        onChange={(northOffsetDeg) => north.set({ northOffsetDeg })}
        before={
          // One control in two forms: the button measures it from the view, the slider sets it by hand.
          <Button disabled={!viewHeadingDeg} onClick={() => {
              const h = viewHeadingDeg?.();
              if (h != null) north.set({ northOffsetDeg: northOffsetFacing(h) });
            }}>
            Set North
          </Button>
        } />
    </div>
  );
}

/** The villa's "is it empty?" sensor (config/presence): a picker of the villa's on/off sensors, never free text —
 *  picked once for every screen (a shared setting, like the location). Nothing picked: no presence tile. */
function PresenceSensor() {
  const { config } = useConfig();
  const sensor = useDialogSetting("presenceSensor");
  return (
    <>
      {/* one (i) on the section title, the chosen sensor shown in its field like every linked entity (owner,
          2026-10-22: no "Villa empty" sensor label, no "Bound to" line under the field) */}
      <TipTitle title="Villa Presence" tip={<>
        The on/off sensor that is on when the villa is empty. Displayed on every screen as the presence tile under the
        floors (Occupied, Empty or Unknown); selecting the tile displays the details.
      </>} />
      <EntityPicker value={config.presenceSensor} domains={["binary_sensor"]} placeholder="Select the empty / occupied sensor"
        onChange={(id) => sensor.set({ presenceSensor: id })} onClear={() => sensor.set({ presenceSensor: "" })} />
    </>
  );
}

/** This device shows the villa as pictures rather than in 3D (owner, 2026-11-25: "a toggle in the advanced settings,
 *  to force display view even if the 3D view is displayed"). This device's choice, never the villa's: shown at once
 *  behind the dialogs (owner, 2026-12-06), kept once Save has succeeded, dropped by Cancel, the screen going back with
 *  it (its row's kind, `afterSave`; deviceVerdict shownDeviceView and switchDeviceView). */
function PicturesOnThisDevice() {
  const kept = deviceView();
  const choice = useDialogSetting<"deviceView", DeviceView>("deviceView");
  const on = (choice.value ?? kept) === "pictures";
  const set = (pictures: boolean) => {
    const view: DeviceView = pictures ? "pictures" : "3d";
    // the preview behind Settings loads the 3D villa for real: it tries again, as Save would
    if (view === "3d") try3dAgain();
    choice.set(view, view === kept ? null : () => switchDeviceView(view));
  };
  return (
    // its own line, the switch at its end, as Maintenance mode (owner, 2026-11-25)
    <OnOffToggle ariaLabel="Pictures View on This Device" title="Display the villa as still pictures on this device"
      on={on} onChange={set} icon={<ImageIcon size={16} />} label="Pictures View" tip={<>
        Displays a still picture of each floor instead of the 3D villa, as on a TV. Applied immediately; Save retains
        the change, Cancel reverts it. Applies to this device only. Pictures are generated only by a device displaying
        the 3D villa.
      </>} />
  );
}

/** The days the field takes: the bounds of the setting's row (villa-settings.json `recordsKeptDays`), the ones the
 *  server keeps a saved value within. */
const DAYS_KEPT = villaBounds("recordsKeptDays");

/** How long the Facility record is kept (config/recordsKeptDays): the villa's, applied by the server. Commits on
 *  blur/Enter or after a pause, like the coordinates; a value that is not a whole number of days in range commits
 *  nothing, the field falls back to the stored one and says so (typedNumber). */
function RecordsKept() {
  const { config } = useConfig();
  const field = useDialogSetting<"recordsKeptDays", string>("recordsKeptDays");
  const write = (text: string) => {
    const n = Number(text);
    return text.trim() !== "" && Number.isInteger(n) && n >= DAYS_KEPT.min && n <= DAYS_KEPT.max ? { recordsKeptDays: n } : null;
  };
  // label and field on one line, the field on the right (owner, 2026-10-22): a setting line like every other, its name
  // one line at every width (owner, 2026-11-06), the owner's whole sentence in the section's (i)
  return (
    <SettingRow className="setting-field" icon={<CalendarClock size={16} />} label={<label htmlFor="records-kept">Record Retention (Days)</label>}>
      <input id="records-kept" inputMode="numeric" className="field-narrow"
        {...typedNumber(field, String(config.recordsKeptDays), write, "Record Retention (Days)",
          `a whole number from ${DAYS_KEPT.min} to ${DAYS_KEPT.max}`)} />
    </SettingRow>
  );
}

/** "Log Out All": immediately signs every device out — a lost tablet, a PIN someone saw. It asks first
 *  (AskFirstButton): this signs the person clicking it out too, so it's worth pausing on. At the
 *  header's right since 2026-10-24 (owner: Back took its footer place, where Settings' "Advanced Settings" opener is). */
function LogoutAll({ onResult }: { onResult: (ok: boolean) => void }) {
  const { logoutAll } = useProfile();
  // ⚠️ ITS FAILURE IS A LINE IN THE WINDOW, NOT BESIDE THE BUTTON (owner, 2026-12-06): inside the header's tool group it
  // sat in the pill track; the window shows it in its body, with the model upload's problem.
  return (
    <AskFirstButton on="tools" icon={<LogOut size={18} aria-hidden />} label="Log Out All"
      tip={null} shortOnPhone
      ask={{ question: "Log Out All Devices?", message: "All devices, including this one, will require a new sign-in with passcode.", confirmLabel: "Log Out All" }}
      onConfirm={async () => onResult(await logoutAll())}>Log Out All</AskFirstButton>
  );
}

/** THE HEADER'S BUTTONS at the top right (owner, 2026-10-25): in the footer, "Upload model" moved left whenever
 *  Cancel / Save appeared; up here nothing comes and goes beside it. Each button is a `.btn` whose word hides on a
 *  phone (08-shared.css).
 *  ⚠️ EACH BUTTON ITS OWN CARD, NO (i) (owner, 2026-12-18: "remove the (i) tooltip icon … move the part related to
 *  each button in their own tooltip"): one (i) beside both said both; each card now shows over its own button
 *  (common/InfoTip HoverCard), in place of the button's one-line tip. */
export function HeaderActions({ glbUpload, logout }: {
  glbUpload: ReturnType<typeof useGlbUpload> | null;
  /** The Log Out All button, for a profile that may use it; its card comes with it. */
  logout: ReactNode;
}) {
  return (
    <>
      {/* ⚠️ ONE GROUP IN THE THEME CONTROL'S LOOK (owner, 2026-11-06: Advanced Settings' header buttons were filled
          squares beside Settings' pill): the one tool group (.tool-group), each word hidden on a phone */}
      <ToolGroup label="Model and Sessions">
      {glbUpload && (
        <HoverCard card={<CentralModelInfo addonCfg={glbUpload.addonCfg} loadedModel={glbUpload.loadedModel} />}>
          <UploadModelButton upload={glbUpload} tool tip={null} />
        </HoverCard>
      )}
      {logout && (
        <HoverCard card={<>
          <strong>Log Out All</strong> ends the session of every device immediately, including this one. Recommended
          when a device is lost or a passcode is disclosed to an unauthorised person.
        </>}>
          {logout}
        </HoverCard>
      )}
      </ToolGroup>
    </>
  );
}

/** ⚠️ A DEVICE WINDOW'S EDIT OPENS THAT DEVICE'S OWN SETTINGS (owner, 2026-12-06): `focusEntityId` set, the short
 *  window (DeviceSettingsWindow), through the same door and the same way back (pages/screen editDevice); otherwise
 *  Advanced Settings, the full list. */
export default function ConfigEditorModal(props: Props) {
  return props.focusEntityId
    ? <DeviceSettingsWindow entityId={props.focusEntityId} onClose={props.onBack} />
    : <AdvancedSettings {...props} />;
}

function AdvancedSettings({ onBack, viewHeadingDeg, mapKeys }: Props) {
  // ⚠️ ONE DRAFT FOR WHAT THIS DIALOG EDITS (configSlice.ADVANCED_SETTINGS_KEYS). Every edit below applies live on this
  // device and reaches every tablet at Save; the draft records what this dialog itself changed, item by item. Over
  // Settings, Settings' draft records the same changes and this dialog just closes back to it; on its own, it is this
  // one's: Save keeps, Cancel (and Escape, and the backdrop) puts them back — the passing notices of every other dialog.
  // Opened over Settings (the way in from its footer), Settings' Save / Cancel are this dialog's (`own.nested`); on its
  // own (a device window's "edit"), it draws its own (owner, 2026-10-22: Advanced Settings joins Save / Cancel).
  const own = useDraftedSlice(ADVANCED_SETTINGS_KEYS);
  const notice = useAppNotice();
  // ⚠️ saving and its refusal go with it, as Settings' do: Save greys while it sends, and a refused Save says why
  const commit = own.nested ? undefined : {
    dirty: own.dirty, saving: own.saving, error: own.problem, save: own.save, discard: () => { own.discard(); },
  };
  // Back: what is still being typed is written, and over Settings every change waiting for Save is handed to it
  // (DraftedSlice.close), where Settings' Save / Cancel own it like every other change made here.
  const back = () => { own.close(); onBack(); };
  const exit = commit ? footerExits(commit, onBack, notice).cancel : back;
  // Focus trap + Escape + focus restore (see useModalA11y).
  const { role } = useProfile();
  const [tab, setTab] = useState<SettingsTab>("villa");
  const canUploadModel = roleCan(role, "manageModel");
  // ⚠️ TELEMETRY AND LOG OUT ALL ARE THE SERVER'S `administer` (supervisor-proxy _routes), not editConfig: asking the
  // same right the server checks shows them to exactly the profiles it answers.
  const administers = roleCan(role, "administer");
  // Central GLB/room-data upload — Owner only. In this modal's header, beside Log Out All (HeaderActions), not the main
  // app's top bar: it's an administration action scoped to Advanced Settings.
  const glbUpload = useGlbUpload(canUploadModel);
  const [logoutFailed, setLogoutFailed] = useState(false);

  // ⚠️ EVERY CONTROL BELOW WRITES AS THE DIALOG, BY ITS SETTING'S ROW (useDialogSetting): what the open drafts' Cancel
  // takes back, and what no other device sees before Save. The model upload above writes its rooms through the config's
  // plain update (not as the dialog), and the devices the reloaded model finds are written by the 3D view: neither is a
  // change to cancel (2.496.499).
  return (
    <PendingFields pending={own.pending}>
    <Window kind="content" label="Advanced Settings" onClose={exit} className="settings-modal config-editor-modal">
      {/* the title takes the first focus: the header's first button ("Upload Model", "Log Out All", or the (i)) would
          otherwise, and an (i) pops its card on open with no hover at all */}
      <WindowHeader focus title={<>Advanced Settings <span className="modal-title-version">v{__APP_VERSION__}</span></>}>
        {/* ⚠️ BACK WHERE SETTINGS' OPENER IS, "LOG OUT ALL DEVICES" UP HERE (owner, 2026-10-24: "invert the position of
            Log out all devices and the Back button, so that Back appears at the same position as where Advanced
            Settings is in the previous menu"): Settings → Advanced Settings → Back is one spot under the finger. The
            model's upload joined them here (owner, 2026-10-25), with one (i) for both. */}
        {(canUploadModel || administers) && (
          <HeaderActions glbUpload={canUploadModel ? glbUpload : null} logout={administers && <LogoutAll onResult={(ok) => setLogoutFailed(!ok)} />} />
        )}
      </WindowHeader>

      {/* ⚠️ OUTSIDE `.modal-body`, LIKE FACILITY'S. The strip is chrome and
          the body scrolls; putting the tabs inside would scroll them out of
          reach on the long tabs — the entity table is hundreds of rows. */}
      <ModalTabs
        tabs={TABS}
        active={tab}
        onSelect={setTab}
        label="Settings Sections"
        panelId="advanced-panel"
      />

      <div className="modal-body" {...tabPanel("advanced-panel", TABS.find((t) => t.id === tab)?.label)}>
        <UploadProblem upload={glbUpload} />
        {logoutFailed && <ProblemLine>The server is not responding. No session was ended.</ProblemLine>}

        {tab === "villa" && (
          <>
            {/* the villa's maintenance mode (owner, 2026-10-29): VESTA reads it from here, and the top bar shows it;
                owner, 2026-11-03: the Villa tab's first setting, still for the profiles that edit the villa only */}
            <MaintenanceMode />
            {/* directly under Maintenance mode, no heading of its own (owner, 2026-12-06); its tip says it is
                this device's choice only */}
            <PicturesOnThisDevice />
            <TipTitle title="Villa Location" tip="Determines the sun's position and the day and night cycle of this villa." />
            {/* Latitude, Longitude and the north offset on ONE line where there is room; on a phone the two
                coordinates share a line and the offset takes the next (owner, 2026-10-22) */}
            <div className="villa-location-row">
              <VillaCoordinates />
              <NorthOffset viewHeadingDeg={viewHeadingDeg} />
            </div>

            <PresenceSensor />
          </>
        )}

        {tab === "devices" && (
          <>
            {/* ⚠️ NO COLLAPSE, AND THE HEADINGS STAY. Both sections used to be
                behind a toggle, so this tab would open on two words and
                nothing else. Each shows its first few rows with a filter above
                and a "Show all" beneath (`common/TruncatedList`), which
                answers "how many devices does this villa have" by looking
                rather than by clicking. */}
            <ConfigEditor title="Detected Device Configuration" tip={<>
              {/* ⚠️ TWO SHORT SENTENCES (owner, 2026-11-06: nine lines no one reads at a glance) */}
              All devices available in the 3D villa, with their configuration. Select a list above; use the search to
              locate a device or to prepare one whose 3D object is not yet in the model.
            </>} />

            <GroupedDevices title="Grouped Devices" tip={<>
              Several devices representing a single unit, such as a temperature and humidity sensor, displayed as one
              badge on the map. The first device holds the badge; the others are listed in its window.
            </>} />

            <UnavailableByDesign title="Unavailable by Design" tip={<>
              Devices or device functions whose "unavailable" state is normal: a battery door sensor in standby
              between reports, or an unused camera control, such as Move to Preset with no preset saved. VESTA
              displays the last reported value, if any, and never counts them as lost.
            </>} />
          </>
        )}

        {tab === "map" && <MapKeys {...mapKeys} />}

        {tab === "system" && (
          <>
            <TipTitle title="Maintenance Records" tip={<>
              Retention period, in days, of faults, tickets, attachments and messages. Older photos, repaired faults,
              completed work, expenses and messages are deleted. 0 retains them indefinitely; the maximum is {DAYS_KEPT.max}
              {" "}days otherwise. The latest completion of a task is always retained.
            </>} />
            <RecordsKept />

            {/* `TelemetryPanel` pages its own log, so there is nothing here
                for an outer collapse to save — and hiding the section also
                hid the Refresh/Copy/Download/Probe buttons, which are the
                reason somebody opens this tab. */}
            {/* the telemetry endpoint answers `administer` only: it carries other people's user-agents and error
                text, so it is not drawn for a profile it would refuse */}
            {administers && (
              <>
                <TipTitle title="Device Telemetry" tip={<>
                  Load times, errors and pauses reported by every device running VESTA, newest first. Copy and
                  Download include all details; Clear deletes all entries.
                </>} />
                <TelemetryPanel />
              </>
            )}

          </>
        )}
      </div>

      {/* Every tab applies LIVE through `ConfigContext`, so a tab switch loses nothing. Over Settings: Close, back to
          Settings, whose Save / Cancel own these changes; on its own: this dialog's Save / Cancel (`commit`). */}
      <RemoteReplacedNote replaced={own.replaced} onDismiss={own.dismissReplaced} />
      <ModalFooter onClose={back} commit={commit} back={{ go: exit, to: own.nested ? "Settings" : undefined }}
        actions={own.nested ? <span /> : undefined} />
    </Window>
    </PendingFields>
  );
}
