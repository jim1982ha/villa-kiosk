// src/components/settings/GroupedDevices.tsx
// Advanced Settings section: fold several HA entities that are really one
// physical device (e.g. a combo sensor exposing separate temperature and
// humidity entities) into a single map badge — see config/deviceGroups.ts
// and components/panels/MergedReadings for its readings in the device's window.

import type { ReactNode } from "react";
import { useMemo, useState } from "react";
import { Layers, Plus, Sparkles } from "lucide-react";
import EntityCard from "./EntityCard";
import CardField from "./CardField";
import { ShowAll, useTruncated } from "@/components/common/TruncatedList";
import EntityPicker from "./EntityPicker";
import SearchOrAdd, { SearchEmpty, useSearchHit } from "@/components/common/SearchOrAdd";
import type { AddOffer } from "@/config/searchOrAdd";
import Fold, { type SectionStart } from "./Fold";
import { useConfig } from "@/config/ConfigContext";
import { useDialogSetting } from "@/hooks/useDialogSetting";
import { useHA } from "@/ha/HAStateStore";
import { useVillaModel } from "@/config/VillaModel";
import {
  suggestDeviceGroups, removeGroup, newGroupId, groupEdit, groupOf as groupIn, type GroupEdit,
} from "@/config/deviceGroups";
import type { DeviceGroup } from "@/config/AppConfig";
import { useEntityLabel } from "@/hooks/useEntityLabel";
import RemovablePill from "@/components/common/RemovablePill";
import { countOf } from "@/utils/countOf";
import { groupMatches } from "@/config/deviceRecord";
import { useDeviceSearch } from "@/hooks/useDeviceSearch";
import EmptyLine from "@/components/common/EmptyLine";
import Button from "@/components/common/Button";
import ProblemLine from "@/components/common/ProblemLine";

/**
 * A change to the groups, as the dialog (its setting's row, useDialogSetting), or its refusal said on a line under
 * the field (`notice`). ⚠️ A LINE, NOT A BOX (owner, 2026-12-06): it was a dialog with OK to tap away; the line goes
 * when the field is typed in or an edit succeeds. Grouped devices and a device's own settings ("Show together with…")
 * both edit through this.
 */
export function useGroupEdit() {
  const { config } = useConfig();
  const groups = useDialogSetting("deviceGroups");
  const [notice, setNotice] = useState<string | null>(null);
  // Every edit goes through deviceGroups.groupEdit, which enforces "one
  // entity, one group" (2.496.260). It is asked TWICE: once against what this
  // render shows, to explain a refusal, and again inside update() against
  // the config the change is applied to — so two edits in a row, or a change
  // from another device, can never sneak a duplicate past the first check.
  const edit = (e: GroupEdit) => {
    const now = groupEdit(config, e);
    if (typeof now === "string") { setNotice(now); return false; }
    groups.set((c) => { const r = groupEdit(c, e); return typeof r === "string" ? {} : r; });
    setNotice(null);
    return true;
  };
  return { edit, notice, setNotice, groups };
}

/** The list Grouped devices shows: its groups, or the groups it suggests. */
type GroupView = "groups" | "suggested";

export default function GroupedDevices({ title, tip, start }: {
  title: string; tip?: ReactNode;
  /** How it starts: folded, nothing typed, its groups shown, unless said. */
  start?: SectionStart & { list?: GroupView };
}) {
  const { config } = useConfig();
  const { edit, notice, setNotice, groups } = useGroupEdit();
  const { entityDeviceIds } = useHA();
  // what is placed on the map, the one answer (config/onTheMap): only those are merged
  const { placedIds } = useVillaModel();
  const entityLabel = useEntityLabel();
  // ⚠️ ITS TWO LISTS ARE ITS TITLE'S COUNTS (owner, 2026-11-06: "Show fewer" and the suggestions' own "15 suggested
  // groups" toggle sat side by side on one line): "N groups · N suggested", one shown at a time, the groups first
  const [picked, setPicked] = useState<GroupView>(start?.list ?? "groups");
  const [search, setSearch] = useState(start?.search ?? "");

  // ⚠️ EVERY DEVICE OF THE GROUP, BY WHAT ANY DEVICE IS FOUND BY (deviceRecord.deviceSearchTexts: the name on screen,
  // the villa's system's name, the room, the id), its lead and its members alike: it matched only ids and names
  const searchSource = useDeviceSearch();
  const matches = useMemo(() => config.deviceGroups.filter((g) => groupMatches(g, search, searchSource)),
    [config.deviceGroups, search, searchSource]);
  const shown = useTruncated(matches);

  const suggestions = useMemo(
    () => suggestDeviceGroups(placedIds, config.deviceGroups, entityDeviceIds),
    [placedIds, config.deviceGroups, entityDeviceIds],
  );
  // the search narrows the list shown: a suggestion by either of its two devices
  const suggested = useMemo(() => suggestions.filter((s) =>
    groupMatches({ primaryEntityId: s.primaryEntityId, memberEntityIds: [s.memberEntityId] }, search, searchSource)),
  [suggestions, search, searchSource]);
  const shownSuggestions = useTruncated(suggested);
  // no suggestion left (the last one created): the groups
  const view: GroupView = suggestions.length ? picked : "groups";
  const acceptSuggestion = (primaryEntityId: string, memberEntityId: string) =>
    edit({ kind: "accept", primaryEntityId, memberEntityId, id: newGroupId() });
  // ⚠️ ONE FIELD (owner, 2026-11-06): it narrows the groups, and its suggestions are the devices — one in a group shows
  // that group, one in none creates a group with it as the primary (the old "New group" picker and its Create button)
  const { hit, marked, listRef } = useSearchHit();
  const groupOf = (id: string) => groupIn(config.deviceGroups, id);
  const offer: AddOffer = {
    placeOf: (id) => { const g = groupOf(id); return g ? `In group ${entityLabel(g.primaryEntityId)}` : null; },
    addWords: "Create a group", exactWords: (d) => `Create a group with ${d}`,
  };
  const createGroup = (primaryEntityId: string) => {
    const id = newGroupId();
    if (edit({ kind: "create", primaryEntityId, id })) { setSearch(""); hit(id); }
  };
  const showGroup = (entityId: string) => { setSearch(entityId); hit(groupOf(entityId)?.id ?? null); };
  const typed = (q: string) => { setSearch(q); hit(null); setNotice(null); };
  const addMember = (group: DeviceGroup, memberEntityId: string) =>
    edit({ kind: "add", groupId: group.id, memberEntityId });
  const removeMember = (group: DeviceGroup, memberEntityId: string) =>
    edit({ kind: "remove-member", groupId: group.id, memberEntityId });

  const deleteGroup = (groupId: string) => groups.set((c) => removeGroup(c, groupId));

  return (
    <div>
      {/* what this section does is its title's (i) (ConfigEditorModal, owner 2026-10-22: no visible description) */}

      <Fold title={title} tip={tip} summary={countOf(config.deviceGroups.length, "group")} views={suggestions.length ? {
        items: [
          { key: "groups", words: countOf(config.deviceGroups.length, "group") },
          { key: "suggested", words: `${suggestions.length} suggested` },
        ],
        shown: view, onShow: (k) => setPicked(k as GroupView),
      } : undefined} startOpen={start?.open}>

      <SearchOrAdd query={search} onQuery={typed} placeholder="Search groups, or a device to group…"
        offer={offer} onAdd={createGroup} onFound={showGroup} startOpen={start?.picking} />
      <ProblemLine>{notice}</ProblemLine>

      {view === "groups" && config.deviceGroups.length === 0 && !search.trim() && <EmptyLine>No grouped devices yet.</EmptyLine>}

      {(view === "groups" ? matches : suggested).length === 0 && search.trim() !== "" && (
        <SearchEmpty query={search} noun={view === "groups" ? "group" : "suggested group"} offer={offer} onAdd={createGroup} />
      )}

      {/* ⚠️ EACH GROUP AN ENTITYCARD (owner, 2026-11-06): its primary's name in the strip, the group's icon before it;
          its primary's id alone on its first line (its room and "primary (keeps the map badge)" said nothing the card and
          the section's (i) did not: owner, 2026-11-06); its members and "Add another
          entity…" its one field, "Members" (owner, 2026-11-06: every card's fields as a device's); its bin at its strip's
          right (owner, 2026-11-06), so it has no bar */}
      {view === "groups" && shown.visible.length > 0 && (
        <div className="fm-list settings-cards" ref={listRef}>
          {shown.visible.map((group) => (
            <EntityCard key={group.id} entityId={group.primaryEntityId} lead={<Layers size={16} aria-hidden />}
              tone={marked(group.id)}
              body={
                // the member pills and the "add another" picker share one line, the picker compact at the pills' height
                <CardField label="Members"><div className="group-members">
                  {group.memberEntityIds.map((id) => (
                    <RemovablePill key={id} label={entityLabel(id)} tip={id} removeLabel="Remove from group"
                      onRemove={() => removeMember(group, id)} />
                  ))}
                  <div className="group-members-add">
                    <EntityPicker
                      onChange={(id) => addMember(group, id)}
                      placeholder="Add another entity…"
                      // ⚠️ AT THE FIELD'S OWN SIZE (owner, 2026-12-04, the "3D object" row): never the small pills
                    />
                  </div>
                </div></CardField>
              }
              remove={{ label: `Delete the group ${entityLabel(group.primaryEntityId)}`, run: () => deleteGroup(group.id) }} />
          ))}
        </div>
      )}
      {view === "groups" && <ShowAll list={shown} noun="group" />}

      {/* a suggested group: the same card, its main action first in its bar */}
      {view === "suggested" && shownSuggestions.visible.length > 0 && (
        <div className="fm-list settings-cards">
          {shownSuggestions.visible.map((s) => (
            <EntityCard key={`${s.primaryEntityId}|${s.memberEntityId}`} entityId={s.primaryEntityId} also={[s.memberEntityId]}
              lead={<Sparkles size={16} aria-hidden />}
              actions={
                <Button icon={<Plus size={16} aria-hidden />} className="fm-bar-main"
                  onClick={() => acceptSuggestion(s.primaryEntityId, s.memberEntityId)}>Create this group</Button>
              } />
          ))}
        </div>
      )}
      {view === "suggested" && <ShowAll list={shownSuggestions} noun="suggested group" />}
      </Fold>
    </div>
  );
}
