// tests/oracles/pipeline_version.mjs
// Upload Model's details say which pipeline made the villa's GLB (owner, 2026-12-05: "for future debugging"): the
// version blender_pipeline.py ≥2.57.4 writes on its room-data node; nothing for an older GLB or a file that is not one.
import { ck, done } from "../consistency/check.mjs";
const { pipelineVersion } = await import("@/utils/glbRoomDataExtractor");

function glb(doc) {
  let json = new TextEncoder().encode(JSON.stringify(doc));
  const pad = (4 - (json.length % 4)) % 4;
  const body = new Uint8Array(json.length + pad).fill(0x20); body.set(json);
  const out = new DataView(new ArrayBuffer(20 + body.length));
  out.setUint32(0, 0x46546c67, true); out.setUint32(4, 2, true); out.setUint32(8, 20 + body.length, true);
  out.setUint32(12, body.length, true); out.setUint32(16, 0x4e4f534a, true);
  new Uint8Array(out.buffer, 20).set(body);
  return out.buffer;
}
ck("a GLB from pipeline 2.57.4 says 2.57.4",
  pipelineVersion(glb({ nodes: [{}, { extras: { vk_rooms_json: "{}", vk_pipeline_version: "2.57.4" } }] })) === "2.57.4");
ck("an older GLB says nothing", pipelineVersion(glb({ nodes: [{ extras: { vk_rooms_json: "{}" } }] })) === "");
ck("a file that is not a GLB says nothing", pipelineVersion(new ArrayBuffer(8)) === "");
done();
