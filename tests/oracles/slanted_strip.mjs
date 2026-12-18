// A slanted LED strip is a strip: off, it is not drawn (owner, 2026-12-18: the staircase strip's slanted line stayed
// drawn with the light off, while its flat and upright lines went). The rule: meshUnits.isSlantedLine.
import { ck, done } from "../consistency/check.mjs";
const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
const { Scene } = await import("@babylonjs/core/scene.js");
const { MeshBuilder } = await import("@babylonjs/core/Meshes/meshBuilder.js");
const { isSlantedLine } = await import("@/babylon/meshUnits");
const { Vector3 } = await import("@babylonjs/core/Maths/math.vector.js");

const scene = new Scene(new NullEngine());
const slab = (name, w, h, d, tilt) => {
  const m = MeshBuilder.CreateBox(name, { width: w, height: h, depth: d }, scene);
  m.rotation.z = tilt;
  m.computeWorldMatrix(true);
  return m;
};
// the staircase's: 2.47 m long, 1 cm thick, tilted 27 degrees
ck("a 1 cm strip 2.47 m long, tilted along a staircase, is a line", isSlantedLine(slab("stairs", 2.47, 0.01, 0.01, 0.47), 0.06));
ck("  ...and so is a flat one", isSlantedLine(slab("flat", 2.2, 0.01, 0.01, 0), 0.06));
ck("  ...never a cupboard of the same length", !isSlantedLine(slab("cupboard", 2.2, 1.6, 0.4, 0), 0.06));
ck("  ...nor a slab 10 cm thick, tilted the same", !isSlantedLine(slab("plank", 2.47, 0.1, 0.01, 0.47), 0.06));
ck("  ...nor a short stub, as long as it is thick", !isSlantedLine(slab("stub", 0.3, 0.05, 0.05, 0.47), 0.06));
// from both sides of each limit (6 cm thick: within 3 cm of its line; ten times longer than that, 60 cm)
ck("  ...4 cm square, slanted, is still a line; 5 cm square is not",
   isSlantedLine(slab("t4", 2, 0.04, 0.04, 0.47), 0.06) && !isSlantedLine(slab("t5", 2, 0.05, 0.05, 0.47), 0.06));
ck("  ...62 cm long is a line; 58 cm is not",
   isSlantedLine(slab("l62", 0.62, 0.01, 0.01, 0.47), 0.06) && !isSlantedLine(slab("l58", 0.58, 0.01, 0.01, 0.47), 0.06));
const many = MeshBuilder.CreateTube("many", { path: [new Vector3(0, 0, 0), new Vector3(2, 1, 0)], radius: 0.005, tessellation: 300 }, scene);
many.computeWorldMatrix(true);
ck("  ...a mesh of more than 512 vertices never is (a fixture's body)", many.getTotalVertices() > 512 && !isSlantedLine(many, 0.06), many.getTotalVertices());
done("✅ a slanted strip is a strip");
