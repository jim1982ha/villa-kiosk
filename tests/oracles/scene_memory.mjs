// tests/oracles/scene_memory.mjs
// The memory report each device sends (babylon/sceneMemory, the `memory` line of "VESTA UI devices"), on Babylon's
// NullEngine: a picture uploaded as raw pixels counts 4 bytes a pixel; one left by the KTX2 upload in a compressed
// format counts as compressed. Owner, 2026-12-05: the first KTX2 villa reported 0 compressed and 405 MB.
import { ck, done } from "../consistency/check.mjs";
const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine.js");
const { Scene } = await import("@babylonjs/core/scene.js");
const { RawTexture } = await import("@babylonjs/core/Materials/Textures/rawTexture.js");
const { sceneMemory } = await import("@/babylon/sceneMemory");

const scene = new Scene(new NullEngine());
const raw = RawTexture.CreateRGBATexture(new Uint8Array(1024 * 1024 * 4), 1024, 1024, scene, false);
const before = sceneMemory(scene);
ck("a raw 1024 px picture: 4 MB, not compressed", before.texImgs >= 1 && before.texCompressed === 0
  && before.texMb >= 4, before);

// What Babylon's KTX2 upload leaves (KhronosTextureContainer2._createTexture): the card's compressed format, BC7 here.
const ktx = RawTexture.CreateRGBATexture(new Uint8Array(1024 * 1024 * 4), 1024, 1024, scene, false);
const internal = ktx.getInternalTexture();
internal.format = 0x8e8c;
internal._extension = ".ktx2";
const after = sceneMemory(scene);
ck("a KTX2 picture counts as compressed", after.texCompressed === 1, after);
ck("  ...at about a fifth of a raw one's memory", after.texMb - before.texMb < 1.5, { before, after });

// The drawing buffers: the screen the view draws into, and a picture drawn into (a glow), counted apart from the
// pictures shown. Owner, 2026-12-05: Brave's graphics process held 1.24 GB, the report named 216 MB of it.
const { RenderTargetTexture } = await import("@babylonjs/core/Materials/Textures/renderTargetTexture.js");
const { drawBufferBytes } = await import("@/babylon/sceneMemory");
const withRt = sceneMemory(scene);
const rt = new RenderTargetTexture("glow", { width: 1024, height: 512 }, scene, false);
const withGlow = sceneMemory(scene);
ck("the view's drawing buffers are reported, with the size it draws at", withRt.drawMb > 0 && /^\d+x\d+$/.test(withRt.drawPx), withRt);
ck("  ...a picture the view draws into adds to them, not to the pictures shown",
  withGlow.drawMb - withRt.drawMb >= 1.9 && Math.abs(withGlow.texMb - withRt.texMb) < 0.01, { withRt, withGlow });
ck("a smoothed 2880x1724 screen (4 samples, with its depth): about 170 MB",
  Math.round(drawBufferBytes({ width: 2880, height: 1724, bytesPerPixel: 4, samples: 4, cube: false, depth: true }) / 1048576) === 170);
rt.dispose();
raw.dispose();
done();
