// A camera's red marks with a picture (agent-contract.json cameraMarks, owner 2026-12-13): which camera the add-on
// takes a picture of when a sensor turns on, and which picture a tap on the camera's bar opens.
import { ck, done } from "../consistency/check.mjs";
const { cameraMotionId, isMotionSensor } = await import("@/config/BinarySensorClasses");
const { markIn } = await import("@/components/panels/cameraMarks");

{
  // the page's half of the ONE detection rule (ha-commands.json `detection`); the add-on's half is in tests/store-doors.py
  const classOf = (id) => ({ "binary_sensor.example_living_motion": "occupancy", "binary_sensor.terrace_door": "door" })[id];
  const pair = (linked) => cameraMotionId({ type: "camera", linkedEntityId: linked }, classOf);
  ck("a camera's motion sensor is its linked sensor when that detects presence: by its class",
    pair("binary_sensor.example_living_motion") === "binary_sensor.example_living_motion" && pair("binary_sensor.terrace_door") === undefined);
  ck("  ...or, with no class, by a word of its id", pair("binary_sensor.parking_pir") === "binary_sensor.parking_pir"
    && !isMotionSensor("binary_sensor.promotion_banner", undefined));
  ck("  ...never a sensor of another kind", pair("switch.gate_relay") === undefined);
}
{
  const marks = [{ name: "a", at: 1_000 }, { name: "b", at: 2_500 }, { name: "c", at: 2_900 }, { name: "d", at: 9_000 }];
  ck("a tap opens the latest picture taken up to the slice tapped, since its red rectangle began", markIn(marks, 2_000, 3_000) === 2);
  ck("  ...a tap at the rectangle's start opens its first", markIn(marks, 2_000, 2_600) === 1);
  ck("  ...a picture taken at the slice's end belongs to the next one", markIn(marks, 0, 1_000) === -1 && markIn(marks, 1_000, 2_000) === 0);
  ck("  ...a slice with no picture opens none", markIn(marks, 3_000, 8_000) === -1);
}
{
  // a saved picture is drawn in its camera's live shape, even while no video plays (owner, 2026-12-24)
  const kept = new Map();
  globalThis.localStorage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, String(v)), removeItem: (k) => void kept.delete(k) };
  const { feedShape, rememberFeedShape } = await import("@/utils/viewPrefs");
  ck("a camera whose video never played here has no known shape", feedShape("camera.a") === null);
  rememberFeedShape("camera.a", 1920, 1080);
  rememberFeedShape("camera.b", 640, 480);
  ck("  ...once played, its shape is kept, each camera its own", feedShape("camera.a") === 1920 / 1080 && feedShape("camera.b") === 640 / 480);
  rememberFeedShape("camera.a", 0, 0);
  ck("  ...a video with no size yet changes nothing", feedShape("camera.a") === 1920 / 1080);
  rememberFeedShape("camera.a", 1080, 1920);
  ck("  ...a camera turned upright is followed", feedShape("camera.a") === 1080 / 1920);
}
done();
