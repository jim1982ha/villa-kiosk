# Review

The reviewer is a sub-agent that gets one change before it ships, the Kiosk's or the Agent's. It receives the staged
diff and the owner's request, quoted word for word. It reports and does not edit. The person who built the change
fixes what it reports, then ships.

## Steps

1. **Asks.** Split the owner's request into its asks, one per sentence or clause, including the "not this" ones ("only
   the camera shortcuts", "the map must NOT change floor"). For each ask, find the hunk that does it. Done when every
   ask is marked done, partial or missing, with its `file:line`.
2. **Collateral.** List every behaviour the diff changes that no ask names: a control moved, a word renamed, a default
   changed, a screen that now looks different. Each one is a finding unless a rule below calls for it.
3. **Rules.** Check every hunk against the rules below.
4. **Report.** Three sections in this order: asks (a table: ask, verdict, `file:line`), collateral, rule breaks. An
   empty section says "none".

## Rules

- **One rule for every device.** A fix changes the shared logic so the reported case falls out of it. Flag any of
  these: a new branch on one entity, domain, room or device kind; an optional parameter or flag that lets one caller
  skip the shared path; a list of special cases. The owner's word: "I don't want any exceptions: this rule shall be
  the generic one for all devices" (2026-12-06).
- **One definition per job.** A control, text, list or value the diff adds in a second place, where it could reuse the
  existing one.
- **Limits from both sides.** A limit the diff adds, changes or comes to depend on (a size, a time, a count, its own
  or a library's default) has a test just under it that passes and one just over it that is refused. A test only of
  the refusal is a finding: it passes whatever layer refuses first.
- **A new test fails without the change.** Run each new test with the change set aside: it must fail, then pass
  with it. A test only ever seen passing is a finding (owner, 2026-12-16: a test of two alerts arriving together passed
  before any fix, because they never really arrived together).
- **Words a person reads.** New on-screen or Telegram text follows "Words a person reads" in `rules/RULES.md`.
