// tests/oracles/hidden_park.mjs
// A computer's VESTA UI hidden 5 minutes puts its villa away; a tablet, the TV or a phone never does, nor a page with
// a window open or work not yet sent (utils/hiddenPark). Owner, 2026-12-05.
import { ck, done } from "../consistency/check.mjs";
const { shouldPark, PARK_AFTER_MS } = await import("@/utils/hiddenPark");

const computer = { finePointer: true, canReopen: true };
ck("a computer, hidden 5 minutes, nothing open: put away", shouldPark({ ...computer, hiddenMs: PARK_AFTER_MS }));
ck("a computer, hidden 4 minutes: kept", !shouldPark({ ...computer, hiddenMs: 4 * 60_000 }));
ck("a tablet, TV or phone, hidden an hour: kept", !shouldPark({ finePointer: false, canReopen: true, hiddenMs: 3_600_000 }));
ck("a window open or work unsent, hidden an hour: kept", !shouldPark({ ...computer, canReopen: false, hiddenMs: 3_600_000 }));
done();
