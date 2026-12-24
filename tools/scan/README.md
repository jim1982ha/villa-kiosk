# The runtime scan

What the app's main thread does after each thing it reacts to, measured in the real Dashboard, in a browser, over
generated stores: once at 1x (500 tickets, 350 of VESTA's messages, 400 announcements) and once at 3x.

Why it exists: reading the code, or timing functions on a small copy, missed a stall at every device report that grew
with the number of tickets. `tests/oracles/cards_growth.mjs` now counts that work at every build; this scan is the wide
look (every trigger, every window), run by hand. It is not part of `gates` or CI: it needs `firefox` and `geckodriver`.

## Run

```bash
npm run scan                              # everything: about 15 minutes per size
npm run scan -- "device push" tick poll   # only the triggers or windows whose name contains one of these
npm run scan -- --sizes 0,1,3 --reps 5    # 0 = empty stores, the floor; reps = runs per trigger (median kept)
SCAN_WRAP=0 npm run scan                  # without the per-function counters: cleaner ms, no derivations
```

One command starts the server (port 5281, `--port` to change) and a headless Firefox, runs 1x then 3x, prints the
table and stops both. Every number read is kept in `tools/scan/out/x<size>.json` (not tracked).

## Reading it

```
where              | trigger                       |  1x ms |  3x ms | 3x/1x | costliest at 3x
all windows closed | device push, no card's device |   36.3 |   76.8 |  2.12 | Dashboard:21.1 attentionOfx1:11.8 ... <- GROWS WITH THE STORES
```

- **ms** is main-thread time after the trigger (the gaps over 8 ms in the page's message loop), the median of the runs.
- **Flag ms that grows with the size on a trigger that has nothing to do with the stores**: a device report, a clock
  tick, an "unchanged" poll, a wake, a minute with nothing happening. The table marks these `GROWS WITH THE STORES`
  when 3x costs at least half as much again as 1x and more than 8 ms more. A message arriving or the Cockpit opening
  may cost more with more to list; a device report may not.
- **costliest** names where to look: the component that rendered longest, then the two derivations that ran longest
  (`name x calls : ms`). In the JSON, `fns[].same` > 0 is a derivation called again with the same arguments, and
  `comps` lists every component rendered: one that shows nothing the trigger changed is a finding.
- Compare 1x with 3x (and with `--sizes 0`), never with a budget: this is a development build in headless Firefox
  with a counter around every function, several times slower than the released app on a laptop.
- `MISSING [...]` on a line: the scan did not find that button, so the trigger was not measured. Fix its words in
  `ACTIONS` in `scan.py`.
- The last lines count the page's nodes and timers before and after 200 device reports and 50 Cockpit openings: a
  count that climbs is a leak.

## What is here

| File | What it is |
|---|---|
| `scan.py` | The one command: the triggers (`PASSIVE`: reports, ticks, feeds, polls, wake; `ACTIONS`: a person's presses; `WINDOWS`: the passive ones again under each open window), the browser driver, the table |
| `vite.config.ts` | The server: stand-ins for the villa's system, settings, profile and Agent (`mocks/`), the stores' endpoints, and `scan-wrap`, which sends every exported function of `src/**/*.ts` through a counter |
| `scan.html` | The instruments in the page: `__scan.measure`, React commits per component, the counters, `__scan.tick(ms)` to fire a clock by hand |
| `scan.tsx` | The page: the real Dashboard over an invented villa of about 400 devices |
| `gen.mjs` | The generated stores at size `x` |
| `feeds.json`, `views/` | A few hand-written messages, and drawn floor plans and camera stills |

Everything here is invented: no villa's devices, names or pictures.
