// What the top bar's Cockpit button says (messagesModel.cockpitButtonOf) for a profile's view (attention.attentionFor),
// read through the page's own path: the Inbox's cards (cockpitIssues), its lists (messagePlaces), then the button.
//
//   cockpitButtonFor(view, { entities, entityMap, resolvedRooms, fmData, cadence, now, announcements, doors })
//   → { count, level, summary, open, visits, ticketsInProgress }
const { cockpitIssues } = await import("@/config/cockpitIssues");
const { messagePlaces, cockpitButtonOf } = await import("@/messages/messagesModel");
const { EMPTY_FM_DATA } = await import("@/fm/fmTypes");

export function cockpitButtonFor(view, { entities = {}, entityMap = {}, resolvedRooms = {}, fmData = EMPTY_FM_DATA, cadence = null,
  now = new Date(), announcements = [], doors } = {}) {
  const issues = cockpitIssues(view, { fmData, cadence, now, entities, entityMap, resolvedRooms, tickets: doors?.facility });
  return cockpitButtonOf(messagePlaces({ ...issues, announcements, villa: announcements }), issues.inProgress);
}
