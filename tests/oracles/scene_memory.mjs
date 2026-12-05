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
raw.dispose();
done();
