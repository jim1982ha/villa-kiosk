// A LAMP GLOWS THE SAME ON THE VILLA PICTURES AS IN THE 3D VILLA (architecture review 2026-12-06, item 3): a lamp
// dimmed to 10% or set to blue glowed full-strength warm white on the pictures. Both read utils/lampLook now.
import { ck, done } from "../consistency/check.mjs";
const { lampLook } = await import("@/utils/lampLook");
const { lamps } = await import("@/components/canvas/pictureOverlays/lamps");

const on = (attributes = {}) => ({ state: "on", attributes });
ck("a lamp at 10% glows at a tenth", Math.abs(lampLook(on({ brightness: 25.5 })).frac - 0.1) < 1e-9);
const blue = lampLook(on({ hs_color: [240, 100] })).rgb;
ck("a lamp set to blue glows blue", blue.b > 0.9 && blue.r < 0.1 && blue.g < 0.1, blue);
const plain = lampLook(on()).rgb;
ck("a lamp with no colour of its own glows warm white", plain.r === 1 && plain.b < plain.g && plain.g < 1);
ck("the light's own +50% override lifts it", lampLook(on(), 0.5).frac === 1.5);
ck("  ...a stale override past +100% never more than doubles it", lampLook(on(), 9).frac === 2);
ck("a lamp off is off", !lampLook({ state: "off", attributes: {} }).on);

// the pictures draw each pool from that reading
const spot = { id: "light.a", floor: 1, u: 0.5, v: 0.5, r: 0.05, s: 1 };
const entities = { "light.a": on({ brightness: 25.5, hs_color: [240, 100] }) };
const live = (strength) => ({ entities, mayShow: () => true, lamp: (id) => lampLook(entities[id]), lightStrength: strength });
const [pool] = lamps.draw([spot], { w: 1000, h: 500 }, live(1));
ck("the picture's pool of a lamp at 10% is a tenth as strong", Math.abs(pool.props.style.opacity - 0.1) < 1e-9);
ck("  ...and blue", pool.props.style["--lamp"] === "0, 0, 255", pool.props.style["--lamp"]);
const [half] = lamps.draw([spot], { w: 1000, h: 500 }, live(0.5));
ck("Settings' light strength lowers it as in the 3D villa", Math.abs(half.props.style.opacity - 0.05) < 1e-9);
ck("a lamp off draws no pool", lamps.draw([spot], { w: 1000, h: 500 }, { ...live(1), lamp: () => lampLook({ state: "off", attributes: {} }) }).length === 0);
done();
