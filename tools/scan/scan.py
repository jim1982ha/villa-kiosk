#!/usr/bin/env python3
"""The runtime scan (README.md): every trigger the app reacts to, measured in the real Dashboard over generated stores,
once at 1x and once at 3x the stores, then one table with the 3x/1x ratio of each.

  npm run scan                         everything (about 15 minutes per size)
  npm run scan -- "device push" tick   only the triggers or windows whose name contains one of these words
  npm run scan -- --reps 5 --sizes 0,1,3
  SCAN_WRAP=0 npm run scan             without the per-function counters (cleaner ms, no derivation column)

It starts its own server (vite, tools/scan/vite.config.ts) and its own headless Firefox (geckodriver), and stops both
when it ends, however it ends. Needs `firefox` and `geckodriver` on the PATH: never part of `gates` or CI.
Each trigger runs REPS times and the median main-thread ms is kept. Writes out/x<size>.json (every number read).
"""
import argparse, json, os, signal, subprocess, sys, time, urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
OUT = HERE / "out"


class WD:
    """A tiny WebDriver client over geckodriver: headless Firefox with exact timers (performance.now to the microsecond)."""
    def __init__(self, port, width=1440, height=900):
        self.port = port
        self.drv = subprocess.Popen(["geckodriver", "--port", str(port)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        for _ in range(50):
            try: self.req("GET", "/status"); break
            except Exception: time.sleep(0.2)
        prefs = {"privacy.reduceTimerPrecision": False, "privacy.resistFingerprinting": False, "dom.min_background_timeout_value": 4}
        sid = self.req("POST", "/session", {"capabilities": {"alwaysMatch": {"moz:firefoxOptions": {"args": ["-headless"], "prefs": prefs}}}})["sessionId"]
        self.S = f"/session/{sid}"
        self.req("POST", self.S + "/window/rect", {"width": width, "height": height})
        self.req("POST", self.S + "/timeouts", {"script": 900000, "pageLoad": 120000})
    def req(self, method, path, body=None):
        r = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", method=method,
            data=json.dumps(body).encode() if body is not None else None, headers={"Content-Type": "application/json"})
        return json.loads(urllib.request.urlopen(r, timeout=900).read())["value"]
    def go(self, url): self.req("POST", self.S + "/url", {"url": url})
    def js(self, script, *args): return self.req("POST", self.S + "/execute/sync", {"script": script, "args": list(args)})
    def ajs(self, script, *args):
        """Run an async body: `return await ...` allowed."""
        return self.js("return (async function(){" + script + "}).apply(null, arguments)", *args)
    def close(self):
        try: self.req("DELETE", self.S)
        except Exception: pass
        stop(self.drv)


def stop(proc):
    """End a process we started and everything it started (vite's workers, Firefox)."""
    if proc.poll() is not None: return
    try: os.killpg(proc.pid, signal.SIGTERM)
    except ProcessLookupError: return
    try: proc.wait(timeout=8)
    except subprocess.TimeoutExpired: os.killpg(proc.pid, signal.SIGKILL)


def serve(port):
    """The scan's server, answering: (process, base address)."""
    log = open(OUT / "server.log", "w")
    proc = subprocess.Popen(["node", "node_modules/.bin/vite", "--config", "tools/scan/vite.config.ts"], cwd=ROOT,
                            env={**os.environ, "SCAN_PORT": str(port)}, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
    base = f"http://localhost:{port}"
    for _ in range(120):
        if proc.poll() is not None:
            sys.exit(f"the scan's server did not start (port {port} taken?): see {OUT / 'server.log'}")
        try: urllib.request.urlopen(base + "/scan.html", timeout=2).read(); return proc, base
        except Exception: time.sleep(0.5)
    stop(proc); sys.exit(f"the scan's server did not answer on {base}: see {OUT / 'server.log'}")


HELP = r"""
window.P = (words, scope, nth) => { const root = scope ? [...document.querySelectorAll(scope)].pop() : document; if (!root) return false;
  let els; if (words.startsWith('css:')) els = [...root.querySelectorAll(words.slice(4))];
  else { const exact = words.startsWith('='); const w = exact ? words.slice(1) : words;
    const want = (t) => { t = (t || '').replace(/\s+/g, ' ').trim(); return exact ? t === w : t.toLowerCase().includes(w.toLowerCase()); };
    els = [...root.querySelectorAll('button, [role=button], [role=tab], [role=menuitem], [role=radio], [role=switch], a, summary, .summary-tile, [data-entity]')]
      .filter((e) => want(e.innerText) || want(e.getAttribute('aria-label')) || want(e.getAttribute('data-tip')) || want(e.getAttribute('title'))); }
  els = els.filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
  els = els.filter((e) => !els.some((o) => o !== e && e.contains(o)));
  const e = els[nth || 0]; if (!e) { (window.__missing ||= []).push(words); return false; } e.click(); return true; };
window.TYPE = (css, text) => { const i = [...document.querySelectorAll(css)].pop(); if (!i) { (window.__missing ||= []).push(css); return; }
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, text); i.dispatchEvent(new Event('input', { bubbles: true })); };
window.ESC = () => { const b = [...document.querySelectorAll('.modal-close, [aria-label="Close"], [aria-label^="Close"]')].filter((e) => e.getBoundingClientRect().width > 0).pop(); if (b) b.click(); else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); };
window.CLOSEALL = async () => { for (let i = 0; i < 6 && document.querySelector('.modal-overlay, .modal, [role=dialog]'); i++) { ESC(); await new Promise((r) => setTimeout(r, 250)); } };
window.W = (ms) => new Promise((r) => setTimeout(r, ms));
window.PUSH = (ids) => ids.forEach((id) => __setEntity(id, String((Math.random() * 30).toFixed(2))));
window.CTL = (op) => fetch('/__ctl?op=' + op);
"""
NOCARD = "PUSH(['sensor.scan_power', 'sensor.scan_temp', 'sensor.scan_power2'])"
CARD = "__setEntity('lock.gate', 'locked', { battery: Math.random() }); __setEntity('sensor.study_temperature', 'unavailable', { n: Math.random() })"
PASSIVE = [  # (name, trigger): nothing a person did
  ("device push, no card's device", NOCARD), ("device push, a device with an open card", CARD),
  ("minute tick", "__scan.tick(60000)"), ("top-bar clock tick (20 s)", "__scan.tick(20000)"),
  ("new message (long poll)", "await CTL('msg')"), ("message updated in place", "await CTL('msgupd')"), ("announcement arrives", "await CTL('ann')"),
  ("record poll: unchanged", "__scan.tick(180000); __scan.tick(15000)"), ("record poll: one ticket changed", "await CTL('fm1'); __scan.tick(180000); __scan.tick(15000)"),
  ("settings change arrives", "__cfg.update({ siteTitle: 'Example Villa ' + Math.random().toFixed(3) })"),
  ("settings poll, same content", "__cfg.update({})"),
  ("wake (focus)", "window.dispatchEvent(new Event('focus'))"),
]
COCKPIT = "P('Open Cockpit') || P('css:.icon-btn.has-warn'); await W(900)"
ACTIONS = [  # (name, setup, trigger, wait ms): what a person does. Every one starts from all windows closed.
  ("open Cockpit (Inbox)", "", "P('Open Cockpit') || P('css:.icon-btn.has-warn')", 1500),
  ("close Cockpit", COCKPIT, "ESC()", 900),
  ("Inbox: Notifications", COCKPIT, "P('Notifications', '.messages-toolbar')", 1200),
  ("Inbox: Reports", COCKPIT, "P('Reports', '.messages-toolbar')", 1200),
  ("Inbox: Visits", COCKPIT, "P('Visits', '.messages-toolbar')", 1200),
  ("Inbox: unfold Closed", COCKPIT, "P('CLOSED', '.cockpit-modal')", 1500),
  ("Inbox: next page of Closed", COCKPIT + "; P('CLOSED', '.cockpit-modal'); await W(1200)", "P('Next', '.cockpit-modal') || P('Show more', '.cockpit-modal') || P('More', '.cockpit-modal')", 1200),
  ("Inbox: a card's Status", COCKPIT + "; P('CLOSED', '.cockpit-modal'); await W(1200)", "P('Status', '.cockpit-modal') || P('History', '.cockpit-modal')", 1200),
  ("tab Tickets", COCKPIT, "P('Tickets', '.cockpit-modal')", 1500),
  ("tab Schedule", COCKPIT, "P('=Schedule', '.cockpit-modal')", 1200),
  ("tab Readiness", COCKPIT, "P('=Readiness', '.cockpit-modal')", 1200),
  ("tab Spend", COCKPIT, "P('=Spend', '.cockpit-modal')", 1200),
  ("Tickets: save a step (In progress note)", COCKPIT + "; P('Tickets', '.cockpit-modal'); await W(1200)", "P('Add a step', '.cockpit-modal') || P('Update', '.cockpit-modal') || P('Note', '.cockpit-modal')", 1200),
  ("Tickets: Close a ticket (open the form)", COCKPIT + "; P('Tickets', '.cockpit-modal'); await W(1200)", "P('=Close', '.cockpit-modal .record-card')", 1200),
  ("Inbox: Done on a card", COCKPIT, "P('=Done', '.cockpit-modal')", 1500),
  ("open Search", "", "P('Search devices')", 900),
  ("Search: type 3 letters", "P('Search devices'); await W(700)", "for (const t of ['t', 'th', 'thi']) { TYPE('input[type=search], .search-modal input, [role=dialog] input', t); await W(120); }", 900),
  ("open a device window (Living AC)", "", "P('=Living AC')", 1200),
  ("device window: chart / History", "P('=Living AC'); await W(900)", "P('History') || P('Chart') || P('Activity')", 1500),
  ("device window: Edit", "P('=Living AC'); await W(900)", "P('Edit')", 1200),
  ("open a camera (Gate camera)", "", "P('=Gate camera')", 1500),
  ("open Rooms", "", "P('=Rooms') || P('css:.hud-rooms-btn')", 1200),
  ("open account menu / Settings", "", "P('css:.hud-role-badge'); await W(500); P('Settings')", 1500),
  ("Settings: flip a switch", "P('css:.hud-role-badge'); await W(500); P('Settings'); await W(1200)", "P('css:[role=switch], input[type=checkbox]', '.modal, [role=dialog]')", 900),
  ("open Energy (summary tile)", "", "P('Energy') || P('Power') || P('css:.summary-tile')", 1500),
  ("Only on", "", "P('Only on')", 900),
]
WINDOWS = [("Cockpit Inbox open", COCKPIT), ("Cockpit Inbox, Closed unfolded", COCKPIT + "; P('CLOSED', '.cockpit-modal'); await W(1200)"),
           ("Cockpit Tickets open", COCKPIT + "; P('Tickets', '.cockpit-modal'); await W(1200)"),
           ("Cockpit Spend open", COCKPIT + "; P('=Spend', '.cockpit-modal'); await W(1200)"),
           ("device window open", "P('=Living AC'); await W(900)"), ("Search open", "P('Search devices'); await W(700)")]


# ⚠️ WHAT HAS NOTHING TO DO WITH THE STORES: its ms must not grow with them (README.md "Reading it")
UNRELATED = ("device push", "minute tick", "top-bar clock tick", "record poll: unchanged", "settings poll, same content", "wake (focus)", "nothing happens")
IDLE = "nothing happens for a minute"


def scan(x, base, port, only, reps):
    """Every trigger at stores `x` times the size: the rows, also written to out/x<x>.json."""
    want = lambda name: not only or any(o.lower() in name.lower() for o in only)
    res = {"x": x, "rows": []}
    out = OUT / f"x{x}.json"

    def load(w, query):
        for _ in range(3):
            w.go(f"{base}/scan.html?view=pictures&{query}&x={x}")
            for _ in range(90):
                time.sleep(1)
                if w.js("return document.querySelectorAll('button').length"): break
            errs = w.js("return window.__errs")
            if not any("dynamically" in e for e in errs): break
        time.sleep(12)       # the stores loaded, the +2 s / +8 s re-reads done, the app idle
        w.js(HELP)
        return errs

    def measure(w, trig, wait=700):
        w.js("window.__missing = []")
        r = w.ajs(f"return await __scan.measure(async () => {{ {trig} }}, {wait})")
        r["missing"] = w.js("return window.__missing")
        return r

    def med(runs):
        m = sorted(runs, key=lambda r: r["busy"])[len(runs) // 2]
        return {"busy": m["busy"], "busy_all": [r["busy"] for r in runs], "max": m["max"], "commits": m["commits"], "render": m["render"], "ncomps": m["ncomps"], "dom": m["dom"],
                "comps": m["comps"][:12], "fns": m["fns"][:10], "missing": m["missing"]}

    def row(group, name, r):
        r.update(group=group, name=name); res["rows"].append(r)
        print(f"  {x}x | {group:30.30} | {name:40.40} | {r['busy']:7.1f} ms | commits {r['commits']:2} render {r['render']:6.1f} dom+{r['dom']:4}"
              f"{(' | MISSING ' + str(r['missing'])) if r['missing'] else ''}", flush=True)
        out.write_text(json.dumps(res, indent=1))

    w = WD(port)
    try:
        res["errs"] = load(w, "role=owner"); res["stores"] = w.js("return window.__scale")
        print(f"\n{x}x stores: {res['stores']}" + (f"  page errors: {res['errs'][:2]}" if res["errs"] else ""), flush=True)
        for name, trig in PASSIVE:
            if want(name): row("all windows closed", name, med([measure(w, trig) for _ in range(reps)]))
        if want(IDLE): row("all windows closed", IDLE, med([measure(w, "", 56000)]))
        for name, setup, trig, wait in ACTIONS:
            if not want(name): continue
            runs = []
            for _ in range(reps):
                w.ajs("await CLOSEALL(); " + setup + "; await W(300)")
                runs.append(measure(w, trig, wait))
            row("a person's press", name, med(runs))
        for wname, setup in WINDOWS:
            if not want(wname): continue
            w.ajs("await CLOSEALL(); " + setup + "; await W(1500)")
            for name, trig in PASSIVE: row(wname, name, med([measure(w, trig) for _ in range(reps)]))
        if want("guest profile"):
            load(w, "role=guest")
            for name, trig in PASSIVE[:3] + PASSIVE[4:5]: row("guest profile", name, med([measure(w, trig) for _ in range(reps)]))
        if want("leak"):
            load(w, "role=owner")
            count = "return { nodes: document.querySelectorAll('*').length, intervals: __scan.timers.length }"
            res["leak"] = {"before": w.js(count)}
            w.ajs("for (let i = 0; i < 200; i++) { PUSH(['sensor.scan_power', 'sensor.room1_thing1']); await W(30); }")
            res["leak"]["after 200 device pushes"] = w.js(count)
            w.ajs("for (let i = 0; i < 50; i++) { P('Open Cockpit') || P('css:.icon-btn.has-warn'); await W(250); await CLOSEALL(); await W(100); }")
            res["leak"]["after 50 Cockpit open/close"] = w.js(count)
        res["errs_end"] = w.js("return window.__errs")
    finally:
        out.write_text(json.dumps(res, indent=1)); w.close()
    return res


def table(results):
    """One line per trigger: its ms at each size, the ratio of the largest to 1x (to the smallest when 1x was not run)."""
    sizes = [r["x"] for r in results]
    low = 1 if 1 in sizes else sizes[0]
    high = sizes[-1]
    by = {x: {(r["group"], r["name"]): r for r in res["rows"]} for x, res in zip(sizes, results)}
    print(f"\n{'where':30} | {'trigger':40} | " + " | ".join(f"{str(x) + 'x ms':>8}" for x in sizes) + f" | {str(high) + 'x/' + str(low) + 'x':>6} | costliest at {high}x (component, then derivation: ms)")
    flagged = 0
    for key in by[sizes[0]]:
        ms = [by[x].get(key, {}).get("busy") for x in sizes]
        a, b = by[low].get(key, {}).get("busy"), by[high].get(key, {}).get("busy")
        ratio = b / a if a and b is not None and a >= 1 else None
        # a flag needs both: three times the stores cost half as much again, and more than a frame's noise (8 ms)
        grows = any(u in key[1] for u in UNRELATED) and ratio is not None and ratio >= 1.5 and b - a > 8
        flagged += grows
        missing = sorted({m for x in sizes for m in by[x].get(key, {}).get("missing", [])})
        top = by[high].get(key, {})
        cost = " ".join([f"{c[0]}:{c[2]}" for c in top.get("comps", [])[:1]] + [f"{f['k'].split(':')[1]}x{f['n']}:{f['ms']}" for f in top.get("fns", [])[:2]])
        print(f"{key[0]:30.30} | {key[1]:40.40} | " + " | ".join("       -" if m is None else f"{m:8.1f}" for m in ms)
              + f" | {'     -' if ratio is None else f'{ratio:6.2f}'} | {cost}{' <- GROWS WITH THE STORES' if grows else ''}{(' MISSING ' + str(missing)) if missing else ''}")
    for x, res in zip(sizes, results):
        if "leak" in res: print(f"{x}x nodes and timers: {res['leak']}")
        if res.get("errs_end"): print(f"{x}x page errors: {res['errs_end'][:3]}")
    print(f"\n{flagged} trigger(s) that have nothing to do with the stores grow with them." if flagged
          else "\nNo trigger that has nothing to do with the stores grows with them.")
    print(f"Every number read: {OUT}/x<size>.json")


def main():
    ap = argparse.ArgumentParser(description="The runtime scan: every trigger at 1x then 3x the stores, one table.")
    ap.add_argument("only", nargs="*", help="only the triggers or windows whose name contains one of these")
    ap.add_argument("--sizes", default="1,3", help="the stores' sizes, in order (0 = empty stores: the floor)")
    ap.add_argument("--reps", type=int, default=3, help="runs per trigger (the median is kept)")
    ap.add_argument("--port", type=int, default=int(os.environ.get("SCAN_PORT", 5281)), help="the server's port (the browser driver takes the next)")
    a = ap.parse_args()
    OUT.mkdir(exist_ok=True)
    server, base = serve(a.port)
    results = []
    try:
        # one size after the other, never beside it: the stores are the server's, and two browsers share the processor
        for x in [int(s) for s in a.sizes.split(",")]: results.append(scan(x, base, a.port + 1, a.only, a.reps))
    finally:
        stop(server)
        if results: table(results)


if __name__ == "__main__":
    main()
