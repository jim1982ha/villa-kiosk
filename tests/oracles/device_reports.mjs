// tests/oracles/device_reports.mjs
// What each screen reports about itself (memory, frame rate, a camera's opening...) is ONE table,
// rootfs/usr/share/vesta/device-reports.json: each kind's fields and which ones the add-on's sensor ("VESTA UI devices")
// keeps. Architecture review, 2026-12-14: the fields were listed where they are measured, in Device telemetry and in
// the add-on, and drifted: the drawing memory added on 2026-12-05 never reached the sensor. tsc holds each sender to its
// kind's fields (telemetry.ts report); this holds the panel's lines and the memory report's measure to the table, and
// tests/proxy-rules.py the sensor.
import { readFileSync } from "node:fs";
import { ck, done } from "../consistency/check.mjs";
const { summarise } = await import("@/components/settings/telemetryLines");

const table = JSON.parse(readFileSync(new URL("../../rootfs/usr/share/vesta/device-reports.json", import.meta.url), "utf8"));
const kinds = Object.entries(table.kinds);
// stamped on every event by the app, shown on the row itself (its version), never on a kind's line
const STAMPED = new Set(["v"]);

ck("the table names the five reports, each with fields and some the sensor keeps",
  kinds.length >= 5 && kinds.every(([, k]) => Object.values(k.fields).some((f) => f.sensor === true)), kinds.map(([n]) => n));

for (const [kind, { fields }] of kinds) {
  const example = { kind, ...Object.fromEntries(Object.entries(fields).map(([f, row]) => [f, row.example])) };
  const line = summarise(example);
  ck(`a ${kind} report has its line in Device telemetry`, typeof line === "string" && line.length > 0 && line !== kind, line);
  // a field renamed in the table, or on the line, leaves the line unchanged when the table's field goes
  const unshown = Object.keys(fields).filter((f) => !STAMPED.has(f)).filter((f) => {
    const { [f]: _gone, ...without } = example;
    return summarise(without) === line;
  });
  ck(`  ...and every field of a ${kind} report shows on it`, unshown.length === 0, { unshown, line });
}

// The memory report as measured (babylon/sceneMemory, on Babylon's NullEngine) carries every field of the table but
// what the villa lets go after (releasedMb, measured beside it): drawMb and drawPx among them (2026-12-05).
{
  const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
  const { Scene } = await import("@babylonjs/core/scene.js");
  const { sceneMemory } = await import("@/babylon/sceneMemory");
  const sent = sceneMemory(new Scene(new NullEngine()));
  const kept = Object.entries(table.kinds.memory.fields).filter(([, r]) => r.sensor).map(([f]) => f);
  const missing = kept.filter((f) => f !== "releasedMb" && !(f in sent));
  ck("every memory field the sensor keeps is one the measure sends, the drawing memory included",
    missing.length === 0 && kept.includes("drawMb") && kept.includes("drawPx"), { missing, sent: Object.keys(sent) });
}

done("✅ each device report: its fields once, each on its line, the sensor's from the sender");
