import { describe, expect, it } from "vitest";
import { REFERENCE_BLACK_HOLE_FRAGMENT as shader } from "./referenceBlackHoleShader";

describe("Kerr thin-disk crossing stability", () => {
  it("brackets the equator and evaluates r and phi on the same accepted interval", () => {
    expect(shader).toContain("(previousSide < 0.0) != (side < 0.0)");
    expect(shader).toContain("float crossing = previousSide / (previousSide - side);");
    expect(shader).toContain("float diskRadius = interpolateStep(previousR, r, dr0, dr1, acceptedStepLength, crossing);");
    expect(shader).toContain("float diskPhi = interpolateStep(previousPhi, phi, dphi0, dphi1, acceptedStepLength, crossing);");
    expect(shader).not.toContain("equatorStepLimit");
  });
  it("distinguishes ray winding from the number of emitting disk hits", () => {
    expect(shader).toContain("equatorOrder += 1;");
    expect(shader).toContain("if (diskRadius > DISK_INNER && diskRadius < experimentDiskOuter)");
    expect(shader).toContain("diskCrossingCount += 1;");
    expect(shader).toContain("texelFetch(u_hits");
  });
  it("uses only constant output components on WebView2 / ANGLE", () => {
    expect(shader).not.toContain("hitMap[");
    expect(shader).not.toContain("pathMap[");
    for (const lane of "xyzw") expect(shader).toContain(`hitMap.${lane} = packedHit;`);
  });
  it("round-trips four independent packed hits, including azimuth wrapping", () => {
    for (const r of [4.2001, 9.26, 18.7, 34.999, 45]) for (const order of [0,1,2,3]) {
      for (const t of [-1.1, -0.00001, 0, 0.254, 0.99999, 2.3]) {
        const bits = Math.round(r * 1024) | ((Math.round((t - Math.floor(t)) * 16384) & 16383) << 16) | (order << 30);
        expect(bits >>> 30).toBe(order);
        expect(Math.abs((bits & 65535) / 1024 - r)).toBeLessThan(0.00049);
        const dt = t - ((bits >>> 16) & 16383) / 16384;
        expect(Math.abs(dt - Math.round(dt))).toBeLessThan(0.000031);
      }
    }
  });
});
