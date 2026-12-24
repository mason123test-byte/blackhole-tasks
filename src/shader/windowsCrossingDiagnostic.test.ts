import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("Windows crossing-order diagnostic evidence contract", () => {
  it("fails closed for malformed GPU receipts and classifies all staged findings", () => {
    const script = resolve(process.cwd(), "scripts/windows-crossing-diagnostic.ps1");
    const result = spawnSync("pwsh", ["-NoProfile", "-File", script, "-SelfTest"], {
      encoding: "utf8",
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("CROSSING_DIAGNOSTIC_SELF_TEST_OK");
    expect(result.stdout).toContain("stagedFindings=5");
    const lengthMatch = result.stdout.match(/longReceiptLength=(\d+)/);
    expect(lengthMatch).not.toBeNull();
    expect(Number(lengthMatch?.[1])).toBeGreaterThan(400);
  }, 15_000);

  it("keeps every diagnostic selector accepted by the Windows capture receipt", () => {
    const smoke = readFileSync(resolve(process.cwd(), "scripts/windows-interaction-smoke.ps1"), "utf8");
    const diagnostic = readFileSync(resolve(process.cwd(), "scripts/windows-crossing-diagnostic.ps1"), "utf8");
    const receipt = smoke.match(/^\\$diagnosticReceiptPattern = '([^'\\r\\n]+)'$/m);
    const allowed = smoke.match(/\\[ValidateSet\\(([^)]*)\\)\\]/);
    expect(receipt?.[1]).toBeDefined();
    expect(allowed?.[1]).toBeDefined();

    const receiptPattern = new RegExp(receipt?.[1] ?? "");
    const modes = [...new Set([...diagnostic.matchAll(/crossingOrder="([^"]+)"/g)]
      .map((match) => match[1]).filter((mode) => mode !== "normal"))];
    expect(modes).toContain("third-disk-hit");
    for (const mode of modes) {
      expect(allowed?.[1]).toContain('"crossing-' + mode + '"');
      const title = "crossingSource=gpu-uniform-readback;requestedCrossingOrder=" + mode
        + ";effectiveVisualCompare=9.000000;effectiveCrossingOrder=" + mode;
      expect(receiptPattern.test(title), mode).toBe(true);
    }
    expect(receiptPattern.test(
      "crossingSource=gpu-uniform-readback;requestedCrossingOrder=unknown;effectiveVisualCompare=9;effectiveCrossingOrder=unknown",
    )).toBe(false);
  });

  it("uses actual Win32 title length while preserving all-black diagnostic evidence without accepting it visually", () => {
    const smoke = readFileSync(resolve(process.cwd(), "scripts/windows-interaction-smoke.ps1"), "utf8");
    const diagnostic = readFileSync(resolve(process.cwd(), "scripts/windows-crossing-diagnostic.ps1"), "utf8");
    const fullSmoke = readFileSync(resolve(process.cwd(), "scripts/windows-interaction-smoke-full.ps1"), "utf8");
    expect(smoke).toContain('EntryPoint = "GetWindowTextLengthW"');
    expect(smoke).toContain("new StringBuilder(titleLength + 1)");
    expect(smoke).not.toContain("new StringBuilder(512)");
    expect(smoke).not.toContain("new StringBuilder(1024)");
    expect(fullSmoke).toContain('EntryPoint = "GetWindowTextLengthW"');
    expect(fullSmoke).toContain("new StringBuilder(titleLength + 1)");
    expect(fullSmoke).not.toContain("new StringBuilder(256)");
    expect(smoke).toContain('crossing-third-disk-hit');
    expect(smoke).toContain("AllowEmptyDiagnosticCapture");
    expect(smoke).toContain("$script:AllowEmptyDiagnosticCapture");
    // PowerShell -match mutates automatic $Matches, corrupting parsed
    // numeric renderer dimensions for an all-black diagnostic frame.
    expect(smoke).toContain("[regex]::IsMatch($lastTitle,");
    expect(smoke).not.toContain("$lastTitle -match ''' + $diagnosticReceiptPattern");

    // A zero-count readback is evidence only after the scene texture is live.
    expect(smoke).toContain("-sr1-e0-f36053;g1=");
    expect(smoke).toContain("[regex]::IsMatch($_.Title, $script:ReadyFramePattern)");
    expect(smoke).toContain("[regex]::IsMatch($lastTitle,");
    expect(diagnostic).toContain('visualAcceptance=$false');
    expect(diagnostic).toContain('third-equatorial-reach-absent');
    expect(diagnostic).toContain('third-disk-hit');
    expect(diagnostic).toContain('third-finite-disk-hit-absent');
    expect(diagnostic).toContain('third-disk-hit-rgba8-output-absent-pre-transmittance');
    expect(diagnostic).toContain('third-disk-hit-rgba8-output-absent-post-transmittance');
    expect(diagnostic).toContain('third-disk-hit-rgba8-output-present-post-transmittance');
    expect(diagnostic).toContain('thirdDiskHitPixels=$diskHit');
    expect(diagnostic).toContain('terminationReasons');
    expect(diagnostic).toContain('diagnostic-metrics.json');
  });
});

