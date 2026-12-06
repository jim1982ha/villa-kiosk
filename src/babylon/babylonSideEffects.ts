// src/babylon/babylonSideEffects.ts
//
// THE one place this app declares which Babylon prototype patches it needs.
//
// ⚠️ THE HAZARD THIS EXISTS FOR IS INVISIBLE TO `tsc`, AND IT HAS BITTEN THIS
// REPO REPEATEDLY. Several Babylon APIs are declared on `Scene`/`Mesh` by the
// TYPES but implemented by a SIBLING module that patches the prototype when it
// is imported for its side effects. The base implementation is a stub:
// `Scene.prototype.createPickingRay` throws `_WarnImport("Ray")`, and
// `Scene.prototype.pick` quietly returns an empty `PickingInfo` after a console
// warning. The type checker sees a method that exists and says nothing.
//
// ⚠️ IT WAS DECLARED PER CALLER, AND TWO CALLERS HAD NOT DECLARED IT. Five
// separate modules each hand-wrote the import they happened to need, with a
// warning comment above it — and:
//
//   * `OverviewController` calls `scene.createPickingRay` (overview drag-pan)
//     and imported `Culling/ray` NOWHERE. It throws without the patch.
//   * `PickHandler` calls `scene.pick` for every tap in the villa and imported
//     it NOWHERE either. Without the patch nothing is tappable at all, and the
//     only symptom is a line in the console.
//
// Both worked only because five OTHER modules value-import `Ray`, so the
// sibling happened to be in the bundle. That is a guarantee resting on which
// unrelated file someone else chose to import — and the active refactor
// campaign is extracting ray-using code OUT of `SceneManager`, which is the
// day it stops being true.
//
// ⚠️ IMPORT THIS FILE, NOT THE SIBLINGS. One line to remember instead of five
// to get right, and `tests/oracles/babylon_side_effects.mjs` fails the build if
// a module calls a patched API without it. Costs nothing: every module below is
// already in the bundle.

// Scene.pick / pickWithRay / multiPick / multiPickWithRay / createPickingRay*,
// and Camera.getForwardRay.
import "@babylonjs/core/Culling/ray";
// Scene.beginAnimation / beginDirectAnimation.
import "@babylonjs/core/Animations/animatable";
// Mesh.renderOutline / renderOverlay / outlineWidth.
import "@babylonjs/core/Rendering/outlineRenderer";
// Scene.collisionCoordinator — camera collisions and gravity.
import "@babylonjs/core/Collisions/collisionCoordinator";
// Scene.createOrUpdateSelectionOctree.
import "@babylonjs/core/Culling/Octrees/octreeSceneComponent";
// The glTF/GLB loader plugin registration — same hazard, different registry:
// without it `SceneLoader` simply has no handler for the villa's own model.
// glTFFileLoader registers the plugin; glTFLoader is the 2.0 loader it creates.
// ⚠️ NOT THE "@babylonjs/loaders/glTF" BARREL: it also brings glTF 1.0 and every
// 2.0 extension, including KHR_interactivity (the whole FlowGraph, ~183 KB),
// KHR_node_hoverability/selectability (which need it), MSFT_audio_emitter and
// MSFT_minecraftMesh, none of which a baked villa carries. Each extension
// registers itself on import; an extension left out is ignored by the loader
// (or refused, if a file marks it required). Every material, texture and
// compression extension stays: the villa's model uses Draco, WebP, BasisU,
// ior and specular, and a re-bake may add others.
// ⚠️ THE DEFAULT MATERIAL CAME WITH THE BARREL'S glTF 1.0 LOADER (2.496.952 CI, villa_plan): a mesh with no material
// draws and is picked with the scene's default material, made by the factory standardMaterial registers. Without it
// the floor probe found no floor at all.
import "@babylonjs/core/Materials/standardMaterial";
import "@babylonjs/loaders/glTF/glTFFileLoader";
import "@babylonjs/loaders/glTF/2.0/glTFLoader";
import "@babylonjs/loaders/glTF/2.0/Extensions/EXT_lights_image_based";
import "@babylonjs/loaders/glTF/2.0/Extensions/EXT_mesh_gpu_instancing";
import "@babylonjs/loaders/glTF/2.0/Extensions/EXT_meshopt_compression";
import "@babylonjs/loaders/glTF/2.0/Extensions/EXT_texture_webp";
import "@babylonjs/loaders/glTF/2.0/Extensions/EXT_texture_avif";
import "@babylonjs/loaders/glTF/2.0/Extensions/EXT_lights_ies";
import "@babylonjs/loaders/glTF/2.0/Extensions/KHR_draco_mesh_compression";
import "@babylonjs/loaders/glTF/2.0/Extensions/KHR_lights_punctual";
import "@babylonjs/loaders/glTF/2.0/Extensions/KHR_materials_pbrSpecularGlossiness";
import "@babylonjs/loaders/glTF/2.0/Extensions/KHR_materials_unlit";
import "@babylonjs/loaders/glTF/2.0/Extensions/KHR_materials_clearcoat";
import "@babylonjs/loaders/glTF/2.0/Extensions/KHR_materials_iridescence";
import "@babylonjs/loaders/glTF/2.0/Extensions/KHR_materials_anisotropy";
import "@babylonjs/loaders/glTF/2.0/Extensions/KHR_materials_emissive_strength";
import "@babylonjs/loaders/glTF/2.0/Extensions/KHR_materials_sheen";
import "@babylonjs/loaders/glTF/2.0/Extensions/KHR_materials_specular";
import "@babylonjs/loaders/glTF/2.0/Extensions/KHR_materials_ior";
import "@babylonjs/loaders/glTF/2.0/Extensions/KHR_materials_variants";
import "@babylonjs/loaders/glTF/2.0/Extensions/KHR_materials_transmission";
import "@babylonjs/loaders/glTF/2.0/Extensions/KHR_materials_diffuse_transmission";
import "@babylonjs/loaders/glTF/2.0/Extensions/KHR_materials_volume";
import "@babylonjs/loaders/glTF/2.0/Extensions/KHR_materials_dispersion";
import "@babylonjs/loaders/glTF/2.0/Extensions/KHR_mesh_quantization";
import "@babylonjs/loaders/glTF/2.0/Extensions/KHR_texture_basisu";
import "@babylonjs/loaders/glTF/2.0/Extensions/KHR_texture_transform";
import "@babylonjs/loaders/glTF/2.0/Extensions/KHR_xmp_json_ld";
import "@babylonjs/loaders/glTF/2.0/Extensions/KHR_animation_pointer";
import "@babylonjs/loaders/glTF/2.0/Extensions/MSFT_lod";
import "@babylonjs/loaders/glTF/2.0/Extensions/MSFT_sRGBFactors";
import "@babylonjs/loaders/glTF/2.0/Extensions/KHR_node_visibility";
import "@babylonjs/loaders/glTF/2.0/Extensions/ExtrasAsMetadata";
