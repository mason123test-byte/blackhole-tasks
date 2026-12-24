import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BLACK_HOLE_RENDERER_INFO,
  FILM_COMPOSITOR_FRAGMENT,
  getRenderProfile,
  getRenderSize,
} from "./blackHoleRenderer";
import { getVisualComparisonSettings } from "./crossingOrderDiagnostic";

const blackHoleCanvasSource = readFileSync(
  resolve(process.cwd(), "src/components/orb/BlackHoleCanvas.tsx"),
  "utf8",
);
const rendererSource = readFileSync(
  resolve(process.cwd(), "src/shader/blackHoleRenderer.ts"),
  "utf8",
);

describe("black-hole render profiles", () => {
  it("uses the reference author's WebGL pixel-ratio ceiling", () => {
    expect(getRenderProfile("low")).toEqual({ fps: 12, pixelRatioCap: 1 });
    expect(getRenderProfile("balanced")).toEqual({ fps: 15, pixelRatioCap: 1 });
    expect(getRenderProfile("high")).toEqual({ fps: 40, pixelRatioCap: 2 });
  });

  it("forces the low-cost profile when low-power mode is enabled", () => {
    expect(getRenderProfile("high", true)).toEqual(getRenderProfile("low"));
  });

  it("renders at client resolution on 1x Windows and preserves HiDPI detail", () => {
    expect(getRenderSize(920, 700, 1, 2)).toEqual({ width: 920, height: 700 });
    expect(getRenderSize(920, 700, 2, 2)).toEqual({ width: 1840, height: 1400 });
    expect(getRenderSize(240, 180, 1, 1)).toEqual({ width: 240, height: 180 });
  });

  it("uses the published-geometry Kerr Gargantua WebGL renderer with error-controlled stepping", () => {
    expect(BLACK_HOLE_RENDERER_INFO).toMatchObject({
      model: "interstellar-gargantua-kerr-geodesic",
      integrationSteps: 320,
      tracePadding: 3,
      starGain: 0,
      sceneInput: "svg-gpu-texture",
      alphaMode: "reference-webgl-straight-alpha",
      styleReference: "https://arxiv.org/abs/1502.03808",
      physicsReference: "https://github.com/hungyipu/Odyssey",
    });
  });

  it("freezes only diagnostic visual-comparison frames", () => {
    expect(getVisualComparisonSettings("normal")).toEqual({ shaderMode: 1, fixedTime: null, crossingOrder: "normal" });
    expect(getVisualComparisonSettings("baseline")).toEqual({ shaderMode: 0, fixedTime: 12, crossingOrder: "normal" });
    expect(getVisualComparisonSettings("candidate")).toEqual({ shaderMode: 1, fixedTime: 12, crossingOrder: "normal" });
    expect(getVisualComparisonSettings("split")).toEqual({ shaderMode: 2, fixedTime: 12, crossingOrder: "normal" });
    expect(getVisualComparisonSettings("candidate", "first")).toEqual({ shaderMode: 3, fixedTime: 12, crossingOrder: "first" });
    expect(getVisualComparisonSettings("candidate", "second")).toEqual({ shaderMode: 4, fixedTime: 12, crossingOrder: "second" });
    expect(getVisualComparisonSettings("candidate", "third-plus")).toEqual({ shaderMode: 5, fixedTime: 12, crossingOrder: "third-plus" });
  });

  it("expands visual-comparison windows before starting the expensive WebGL frame", () => {
    expect(blackHoleCanvasSource).toContain('if (mode !== "normal") {');
    expect(blackHoleCanvasSource).toContain('await invoke("set_scene_expanded", { expanded: true });');
    expect(blackHoleCanvasSource).toContain('if (visualComparisonMode !== "normal" && !expanded) return;');
    expect(blackHoleCanvasSource).toContain(
      '[expanded, lowPowerMode, onError, quality, visualComparisonMode, visualExperiment]',
    );
  });

  it("keeps visual experiment configuration on the explicit GPU diagnostic path", () => {
    expect(blackHoleCanvasSource).toContain('invoke<string>("get_visual_experiment_config")');
    expect(rendererSource).toContain('gl.getUniformLocation(program, "u_visual_experiment_enabled")');
    expect(rendererSource).toContain('gl.getUniformLocation(program, "u_experiment_film_disk_exposure")');
    expect(rendererSource).toContain('gl.getUniformLocation(program, "u_experiment_disk_outer")');
    expect(rendererSource).toContain("requireVisualExperimentUniformLocations");
    expect(rendererSource).toContain("readVisualExperimentUniformReceipt");
    expect(rendererSource).toContain("encodeEffectiveVisualExperimentReceipt");
    expect(rendererSource).toContain("readCrossingDiagnosticUniformReceipt");
    expect(blackHoleCanvasSource).not.toContain("effectiveDiskOuter=${visualExperiment.diskOuter.toFixed(6)}");
  });

  it("keeps the validated diagnostic frame alive while publishing the GPU receipt", () => {
    expect(rendererSource).toContain("const freezeAfterValidatedFrame = visualComparison.fixedTime !== null;");
    expect(rendererSource).toContain("let resizedFrame = false;");
    expect(rendererSource).toContain("rendererReady = false;");
    expect(rendererSource).toContain("readbackAttempts = 0;");
    expect(rendererSource).toContain("const expandedSceneReady = getExpanded() < 0.5 || sceneReady;");
    expect(rendererSource).toContain("validatedEnergy = expandedSceneReady ? energy : 0;");
    expect(rendererSource).not.toContain("const validatedEnergy = expandedSceneReady ? energy : 0;");
    const compositorDrawIndex = rendererSource.lastIndexOf("gl.drawArrays(gl.TRIANGLES, 0, 6);");
    const composedFinishIndex = rendererSource.lastIndexOf("gl.finish();");
    const readyReportIndex = rendererSource.indexOf('reportOrbFrame("webgl2", validatedEnergy');
    expect(compositorDrawIndex).toBeGreaterThan(-1);
    expect(composedFinishIndex).toBeGreaterThan(compositorDrawIndex);
    expect(readyReportIndex).toBeGreaterThan(composedFinishIndex);
    expect(rendererSource).toContain("effectiveReceiptDiagnostic");
    const refresh = rendererSource.indexOf("refreshSceneTexture();");
    const waitForTexture = rendererSource.indexOf("if (freezeAfterValidatedFrame && getExpanded() >= 0.5 && !sceneReady) return;");
    expect(waitForTexture).toBeGreaterThan(refresh);
    expect(waitForTexture).toBeLessThan(rendererSource.indexOf("gl.readPixels("));
    expect(rendererSource).toContain("if (!freezeAfterValidatedFrame || !rendererReady) {");
    expect(blackHoleCanvasSource).not.toContain("receiptFrame");
    expect(blackHoleCanvasSource).not.toContain("stopVisualRenderer");
    expect(blackHoleCanvasSource).toContain("return stopRenderer;");
  });

  it("rebuilds the ray map only on geometry changes and releases both attachments", () => {
    expect(rendererSource).toContain("gl.RGBA32UI");
    expect(rendererSource).toContain("gl.RGBA16UI");
    expect(rendererSource).toContain("if (rayMapDirty)");
    expect(rendererSource).toContain("gl.deleteFramebuffer(rayFramebuffer)");
    expect(rendererSource).toContain("gl.deleteTexture(hitTexture)");
    expect(rendererSource).toContain("gl.deleteTexture(pathTexture)");
    expect(rendererSource.indexOf("rayMapDirty = false")).toBeLessThan(rendererSource.indexOf("gl.readPixels("));
  });

  it("scatters actual premultiplied disk light at multiple scales and converts to straight alpha once", () => {
    expect(FILM_COMPOSITOR_FRAGMENT).toContain("textureLod(u_frame_texture");
    expect(FILM_COMPOSITOR_FRAGMENT).toContain("vec3 nearGlow = diffusion(");
    expect(FILM_COMPOSITOR_FRAGMENT).toContain("vec3 farGlow = diffusion(");
    expect(FILM_COMPOSITOR_FRAGMENT).toContain("composed / max(alpha,");
    expect(FILM_COMPOSITOR_FRAGMENT).toContain("vec3 backdrop = vec3(6.0 / 255.0);");
    expect(FILM_COMPOSITOR_FRAGMENT).toContain("composed + backdrop * (1.0 - alpha)");
    expect(rendererSource).toContain("gl.uniform1f(compositorUniforms.expanded, getExpanded())");
    expect(rendererSource).toContain("gl.LINEAR_MIPMAP_LINEAR");
    expect(rendererSource).toContain("gl.generateMipmap(gl.TEXTURE_2D);");
    expect(FILM_COMPOSITOR_FRAGMENT).not.toContain("flareRing(");
    expect(FILM_COMPOSITOR_FRAGMENT).not.toContain("mirroredUv");
    expect(FILM_COMPOSITOR_FRAGMENT).not.toContain("1.0 - v_uv.y");
    expect(FILM_COMPOSITOR_FRAGMENT).not.toContain("annulusMask");
    expect(FILM_COMPOSITOR_FRAGMENT).not.toContain("screen.y");
  });
});
