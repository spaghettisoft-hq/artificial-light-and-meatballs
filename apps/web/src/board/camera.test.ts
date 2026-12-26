// @vitest-environment node
import { expect, it } from "vitest";
import { ANGLES, cameraIn, FRAMINGS, withAngle, withFraming } from "./camera";

it("says what he picked, in the words he sees, and finds it again", () => {
  for (const { id } of FRAMINGS) expect(cameraIn(withFraming("Medium shot on the host, eye level", id))).toEqual({ framing: id, angle: "eye" });
  for (const { id } of ANGLES) expect(cameraIn(withAngle("Medium shot on the host, eye level", id))).toEqual({ framing: "medium", angle: id });
  expect(withFraming("Close-up on the host, eye level", "tight")).toBe("Tight close-up on the host, eye level");
});

it("changes that part and leaves the rest of the words alone", () => {
  expect(withFraming("Medium two-shot from across the desk, at eye level, holding still.", "wide")).toBe("Wide shot from across the desk, at eye level, holding still.");
  expect(withFraming("Close on the phone in her hand, over her shoulder, slow push in.", "wide")).toBe("Wide shot on the phone in her hand, over her shoulder, slow push in.");
  expect(withAngle("Close on the phone in her hand, over her shoulder, slow push in.", "low")).toBe("Close on the phone in her hand, low angle, slow push in.");
  expect(withFraming("Medium close-up on Karen", "tight")).toBe("Tight close-up on Karen");
  expect(withAngle("Medium close-up on Karen", "low")).toBe("Medium close-up on Karen, low angle");
  expect(withAngle("Wide shot of the sofa. Slow push in.", "high")).toBe("Wide shot of the sofa, high angle. Slow push in.");
  expect([withFraming("", "full"), withAngle("", "low")]).toEqual(["Full shot", "Low angle"]);
  expect(withFraming("Handheld, drifting left", "full")).toBe("Full shot, handheld, drifting left");
});
