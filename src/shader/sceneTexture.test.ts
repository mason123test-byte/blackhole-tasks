import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildSceneTextureSignature, buildSceneTextureSvg, type SceneTextureSnapshot } from "./sceneTexture";

const snapshot: SceneTextureSnapshot = {
  width: 920,
  height: 700,
  expanded: true,
  editingTaskId: "editing",
  tasks: [
    { id: "keep", title: "A < B & \"C\"", quadrant: "q1", status: "todo" },
    { id: "editing", title: "不应栅格化编辑器", quadrant: "q4", status: "doing" },
  ],
};

describe("scene texture snapshot", () => {
  it("uploads straight-alpha scene pixels without premultiplying them twice", () => {
    const source = readFileSync(resolve(process.cwd(), "src/shader/sceneTexture.ts"), "utf8");
    expect(source).toContain('premultiplyAlpha: "none"');
    expect(source).toContain('colorSpaceConversion: "none"');
  });

  it("keeps task names in escaped metadata without drawing duplicate task rows", () => {
    const svg = buildSceneTextureSvg(snapshot);

    expect(svg).toContain("A &lt; B &amp; &quot;C&quot;");
    expect(svg).not.toContain("不应栅格化编辑器");
    for (const quadrant of ["q1", "q2", "q3", "q4"]) {
      expect(svg).toContain(`data-quadrant="${quadrant}"`);
    }
  });

  it("changes its stable signature with visual task state", () => {
    const signature = buildSceneTextureSignature(snapshot);
    expect(buildSceneTextureSignature({ ...snapshot, tasks: [{ ...snapshot.tasks[0], status: "done" }] })).not.toBe(signature);
    expect(buildSceneTextureSignature({ ...snapshot })).toBe(signature);
  });

  it("feeds a stable sparse sky to escaped rays, with no terminal text behind the DOM", () => {
    const svg = buildSceneTextureSvg(snapshot);
    expect(svg).toBe(buildSceneTextureSvg(snapshot));
    expect(svg).toContain('data-lens-field="stars"');
    expect(svg).not.toContain("<text");
    expect(svg).not.toContain("schwarzschild.trace");
    expect(svg.match(/<circle /g)?.length).toBeGreaterThan(300);
    expect(buildSceneTextureSvg({ ...snapshot, expanded: false })).not.toContain("<circle ");
  });
});
