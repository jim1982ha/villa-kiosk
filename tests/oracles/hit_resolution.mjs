// A tap goes to what is drawn on top at that point (src/babylon/hitResolution.ts): the open room chip first, except
// where a focused room's badge is drawn over it; then a card's cell, a badge, a card, a folded chip.
import { ck, done } from "../consistency/check.mjs";
const { resolveHit, MAP_Z } = await import("@/babylon/hitResolution");

const open = { key: "a", room: "Room A", entityIds: ["<domain>.a"], roomNames: ["Room A"], line: null, toggle: false, raised: true };
const at = (over) => ({ liftedAt: () => false, entityGroupAt: () => null, badgeAt: () => null, clusterAt: () => null, ...over });

const kind = (over) => resolveHit(at(over), 0, 0);
let h = kind({ clusterAt: () => open, badgeAt: () => "<domain>.b" });
ck("an open chip answers for a badge it covers", h.kind === "room", h.kind);
h = kind({ clusterAt: () => open, badgeAt: () => "<domain>.b", liftedAt: () => true });
ck("a focused room's badge drawn over the open chip answers the tap", h.kind === "device" && h.entityId === "<domain>.b", h.kind);
h = kind({ clusterAt: () => ({ ...open, raised: false }), badgeAt: () => "<domain>.b" });
ck("a badge answers before the folded chip under it", h.kind === "device", h.kind);
h = kind({ entityGroupAt: () => ({ room: "Room A", entityIds: ["<domain>.c"], entityId: "<domain>.c" }), badgeAt: () => "<domain>.b" });
ck("a card's cell answers before a badge under the card", h.entityId === "<domain>.c", h.entityId);
h = kind({});
ck("nothing drawn there: the 3D scene's", h.kind === "none", h.kind);
ck("what answers first is drawn on top",
   MAP_Z.focus > MAP_Z.openChipPill && MAP_Z.openChipPill > MAP_Z.openChip && MAP_Z.openChip > MAP_Z.card
   && MAP_Z.card > MAP_Z.badge && MAP_Z.badge > MAP_Z.foldedChip, JSON.stringify(MAP_Z));
done("a tap goes to what is drawn on top");
