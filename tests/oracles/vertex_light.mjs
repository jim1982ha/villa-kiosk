// A villa's furniture keeps one small copy of its light, and shows the same light as before by day and by night (owner,
// 2026-12-28: "optimise the memory … while maintaining full usability and UX"). The old way, each light as decimals,
// is written out here and compared number by number. And a shape's triangle list, no wider than it needs.
import { ck, done } from "../consistency/check.mjs";
const { lightNumbers, lightOf } = await import("@/babylon/vertexLight");
const { narrowed, CORNERS_MAX } = await import("@/babylon/triangleLists");

let seed = 11; const chance = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const piece = (corners, night) => Float32Array.from({ length: corners * 4 }, (_, i) => Math.round((i % 4 === 3 ? night : 1) * chance() * 65535) / 65535);
const before = (raw, night, t) => { const out = new Float32Array(raw.length); for (let i = 0; i < raw.length; i += 4) { for (let c = 0; c < 3; c++) out[i + c] = night ? t[c] * raw[i + 3] : raw[i + c]; out[i + 3] = 1; } return out; };
const apart = (got, want) => { let m = 0; const one = got instanceof Uint16Array ? 65535 : 1; for (let i = 0; i < want.length; i++) m = Math.max(m, Math.abs(got[i] / one - want[i])); return m; };

const TINT = [1.113, 0.997, 0.89], raw = piece(5000, 0.6), kept = lightNumbers(raw, TINT);
ck("one copy, in 2-byte numbers, though the night tint is above 1", kept instanceof Uint16Array && kept.byteLength === raw.length * 2);
ck("the day light is the file's own", apart(lightOf(kept, false, TINT), before(raw, false, TINT)) < 1e-6);
ck("the night light is the same to a 1/65535th", apart(lightOf(kept, true, TINT), before(raw, true, TINT)) <= 1 / 65535);
const day1 = lightOf(kept, false, TINT); lightOf(kept, true, TINT);
ck("day again after a night: the same day", apart(lightOf(kept, false, TINT), before(raw, false, TINT)) < 1e-6 && day1.every((v, i) => v === lightOf(kept, false, TINT)[i]));
const corner = (night) => lightNumbers(Float32Array.of(0.5, 0.5, 0.5, night), TINT);
ck("the limit from both sides: a night just within full light is small, just over is kept as decimals and not cut",
  corner(1 / 1.113 - 1e-4) instanceof Uint16Array && corner(1 / 1.113 + 1e-4) instanceof Float32Array
  && lightOf(corner(1), true, TINT)[0] > 1.112);

const list = (n) => Uint32Array.of(0, 1, n - 1);
ck("a triangle list is halved where its shape has few enough corners, and names the same corners",
  narrowed(list(CORNERS_MAX), CORNERS_MAX) instanceof Uint16Array && narrowed(list(CORNERS_MAX), CORNERS_MAX)[2] === CORNERS_MAX - 1);
ck("  ...and left alone one corner over, or when it is small already",
  narrowed(list(CORNERS_MAX + 1), CORNERS_MAX + 1) === null && narrowed(Uint16Array.of(0, 1, 2), 3) === null);
done("✅ the furniture's light and the shapes' lists take half the room and draw the same");
