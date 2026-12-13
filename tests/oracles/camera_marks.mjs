// A camera's red marks with a picture (agent-contract.json cameraMarks, owner 2026-12-13): which camera the add-on
// takes a picture of when a sensor turns on, and which picture a tap on the camera's bar opens.
import { ck, done } from "../consistency/check.mjs";
const { cameraMotions, roomsToShare } = await import("@/agent/agentView");
const { markIn } = await import("@/components/panels/cameraMarks");

{
  const map = {
    "camera.living_room": { type: "camera", linkedEntityId: "binary_sensor.living_room_motion" },
    "camera.parking": { type: "camera", linkedEntityId: "binary_sensor.parking_pir" },
    "camera.gate": { type: "camera", linkedEntityId: "switch.gate_relay" },
    "camera.terrace": { type: "camera", linkedEntityId: "binary_sensor.terrace_door" },
    "camera.pool": { type: "camera" },
    "light.hall": { type: "light", linkedEntityId: "binary_sensor.hall_motion" },
  };
  const states = {
    "binary_sensor.living_room_motion": { attributes: { device_class: "occupancy" } },
    "binary_sensor.terrace_door": { attributes: { device_class: "door" } },
  };
  ck("each camera is paired with its linked sensor when that detects presence (by its class, or with none its id)",
    JSON.stringify(cameraMotions(map, states)) === JSON.stringify({
      "camera.living_room": "binary_sensor.living_room_motion", "camera.parking": "binary_sensor.parking_pir" }),
    cameraMotions(map, states));
  const first = roomsToShare({}, null, {}, cameraMotions(map, states));
  ck("  ...and shared with the add-on even with no room to share", first?.cameraMotion["camera.parking"] === "binary_sensor.parking_pir", first);
  ck("  ...once: the same pairing again sends nothing", roomsToShare({}, first.key, {}, cameraMotions(map, states)) === null);
}
{
  const marks = [{ name: "a", at: 1_000 }, { name: "b", at: 2_500 }, { name: "c", at: 2_900 }, { name: "d", at: 9_000 }];
  ck("a tap opens the latest picture taken up to the slice tapped, since its red rectangle began", markIn(marks, 2_000, 3_000) === 2);
  ck("  ...a tap at the rectangle's start opens its first", markIn(marks, 2_000, 2_600) === 1);
  ck("  ...a picture taken at the slice's end belongs to the next one", markIn(marks, 0, 1_000) === -1 && markIn(marks, 1_000, 2_000) === 0);
  ck("  ...a slice with no picture opens none", markIn(marks, 3_000, 8_000) === -1);
}
done();
