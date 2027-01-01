// tests/consistency/register.mjs
// The alias hook (alias-hook.mjs: `@/` imports, .tsx screens, stylesheets emptied), registered ONCE for a whole run,
// before any test file loads, so no oracle carries its own two lines of setup. Every run names it:
//   npm test                                                                    (every oracle)
//   node --no-warnings --import ./tests/consistency/register.mjs --test tests/oracles/<file>.mjs   (one file)
import { register } from "node:module";
register("./alias-hook.mjs", import.meta.url);

// The same run as if it were later (`release.py tests`, tests/later/sitecustomize.py says why): a sample dated by hand
// that will be out of date one day fails the day it is written.
const ahead = Number(process.env.VESTA_TESTS_DAYS_AHEAD ?? 0) * 86_400_000;
if (ahead) {
  const Real = Date;
  globalThis.Date = class Date extends Real {
    constructor(...a) { if (a.length) super(...a); else super(Real.now() + ahead); }
    static now() { return Real.now() + ahead; }
    static [Symbol.hasInstance](x) { return x instanceof Real; }
  };
}
