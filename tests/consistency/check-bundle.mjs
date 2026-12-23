// The 3D engine's file must keep its name from one release to the next, so a device downloads it once.
//
// A file's name carries its content, and its content carries the names of the files it imports: one import of an app
// file (renamed at every release) renames the engine at every release (vite.config.ts, codeSplitting groups). So the
// engine, React and the bundler's helpers may import each other and nothing else. Run by `npm run build`: a throw
// from a vite plugin is swallowed by the bundler, an exit code here is not.
//
//   node tests/consistency/check-bundle.mjs [build folder, "dist" by default]

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Files that change only with the bundler or a package, never with the app. */
const STABLE = ["rolldown-runtime", "preload", "react", "babylon"];
/** The geometry decoder, named by the engine itself: a file copied from the package as it is. */
const PACKAGED = /^draco_/;
const dir = join(process.argv[2] ?? "dist", "assets");
const files = readdirSync(dir).filter((f) => f.endsWith(".js"));
const chunk = (name) => files.filter((f) => new RegExp(`^${name}-[\\w-]{8}\\.js$`).test(f));

const wrong = [];
for (const name of STABLE) {
  const own = chunk(name);
  if (own.length !== 1) { wrong.push(`expected one ${name}-<hash>.js, found ${own.length}`); continue; }
  const code = readFileSync(join(dir, own[0]), "utf8");
  // every other file it names, imported or loaded later
  for (const other of new Set(files.filter((f) => f !== own[0] && code.includes(f)))) {
    if (PACKAGED.test(other)) continue;
    if (!STABLE.some((s) => chunk(s).includes(other))) wrong.push(`${own[0]} names ${other}, which changes at every release`);
  }
}
if (wrong.length) {
  console.error(`❌ the 3D engine would be downloaded again at every release:\n   ${wrong.join("\n   ")}`);
  process.exit(1);
}
console.log("✅ the 3D engine, React and the helpers keep their files' names across releases");
