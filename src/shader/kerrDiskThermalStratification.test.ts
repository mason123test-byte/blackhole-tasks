import { describe, expect, it } from "vitest";
import { REFERENCE_BLACK_HOLE_FRAGMENT } from "./referenceBlackHoleShader";

const diskFalloff = (radius: number) => Math.pow(4.20 / radius, 0.30);

describe("Gargantua disk thermal stratification", () => {
  it("keeps the physical Kerr geometry while making the inner disk hotter and the outer disk warmer/dimmer", () => {
    expect(REFERENCE_BLACK_HOLE_FRAGMENT).toContain(
      "float experimentDiskOuter = visualExperimentDiskOuter();",
    );
    expect(REFERENCE_BLACK_HOLE_FRAGMENT).toContain(
      "float radialProgress = clamp((hitRadius - DISK_INNER) / (experimentDiskOuter - DISK_INNER), 0.0, 1.0);",
    );
    expect(REFERENCE_BLACK_HOLE_FRAGMENT).toContain(
      "float innerHeat = 1.0 - smoothstep(0.04, 0.72, radialProgress);",
    );
    expect(REFERENCE_BLACK_HOLE_FRAGMENT).toContain(
      "float streakHeat = smoothstep(0.28, 0.92, rawStreak);",
    );
    expect(REFERENCE_BLACK_HOLE_FRAGMENT).toContain(
      "float localTemperature = mix(2900.0, 4800.0, clamp(0.74 * innerHeat + 0.26 * streakHeat, 0.0, 1.0));",
    );
    expect(REFERENCE_BLACK_HOLE_FRAGMENT).toContain(
      "brightness *= mix(1.10, 0.62, smoothstep(0.04, 0.90, radialProgress));",
    );
    expect(REFERENCE_BLACK_HOLE_FRAGMENT).not.toContain("screen.y < 0.0");
    expect(REFERENCE_BLACK_HOLE_FRAGMENT).not.toContain("referenceUv.y < 0.5");
    expect(REFERENCE_BLACK_HOLE_FRAGMENT).not.toContain("GARGANTUA_ANNULUS_CENTER");
  });

  it("retains broad emitting disk layers instead of photometrically erasing the film-like lensed bands", () => {
    expect(diskFalloff(18.70)).toBeGreaterThan(0.56);
    expect(diskFalloff(11.75)).toBeGreaterThan(0.67);
    expect(diskFalloff(9.93)).toBeGreaterThan(0.71);
    expect(REFERENCE_BLACK_HOLE_FRAGMENT).toContain(
      "pow(DISK_INNER / hitRadius, 0.30)",
    );
  });
});

