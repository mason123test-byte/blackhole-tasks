import type { Quadrant, TaskStatus } from "../types/task";

export interface SceneTextureTask {
  id: string;
  title: string;
  quadrant: Quadrant;
  status: TaskStatus;
}

export interface SceneTextureSnapshot {
  width: number;
  height: number;
  expanded: boolean;
  editingTaskId: string | null;
  tasks: SceneTextureTask[];
}

export type SceneTextureState = Omit<SceneTextureSnapshot, "width" | "height">;

const QUADRANTS: Quadrant[] = ["q1", "q2", "q3", "q4"];
const QUADRANT_COLORS: Record<Quadrant, string> = {
  q1: "#f07178",
  q2: "#c3e88d",
  q3: "#ffcb6b",
  q4: "#82aaff",
};
const escapeXml = (value: string) =>
  value.replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");

const finiteSize = (value: number) => Math.max(1, Math.round(Number.isFinite(value) ? value : 1));

export function buildSceneTextureSignature(snapshot: SceneTextureSnapshot) {
  return JSON.stringify([
    finiteSize(snapshot.width),
    finiteSize(snapshot.height),
    snapshot.expanded,
    snapshot.editingTaskId,
    snapshot.tasks.map(({ id, title, quadrant, status }) => [id, title, quadrant, status]),
  ]);
}

export function buildSceneTextureSvg(snapshot: SceneTextureSnapshot) {
  const width = finiteSize(snapshot.width);
  const height = finiteSize(snapshot.height);
  const open = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`;
  if (!snapshot.expanded) return open + "</svg>";

  // Keep the sky fixed when a task changes. Each quadrant contributes
  // small colored lights for live tasks, with titles only in SVG metadata.
  let seed = 72001;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const stars = Array.from({ length: 720 }, () => {
    const x = (random() * width).toFixed(2);
    const y = (random() * height).toFixed(2);
    const light = random() ** 6;
    const tint = random() > 0.78 ? "#f7dfbd" : "#d1e2ef";
    return `<circle cx="${x}" cy="${y}" r="${(0.36 + light * 0.56).toFixed(2)}" fill="${tint}" fill-opacity="${(0.19 + light * 0.55).toFixed(2)}"/>`;
  }).join("");
  const signals = QUADRANTS.map((quadrant) => {
    const lights = snapshot.tasks.filter((task) => task.quadrant === quadrant &&
      task.id !== snapshot.editingTaskId && task.status !== "archived").slice(0, 24).map((task) => {
      let key = 2166136261;
      for (const char of task.id) key = Math.imul(key ^ char.charCodeAt(0), 16777619);
      const x = (key & 65535) * width / 65536;
      const y = (key >>> 16) * height / 65536;
      return `<circle cx="${x}" cy="${y}" r="1.12" opacity="${task.status === "done" ? 0.17 : 0.68}"><title>${escapeXml(task.title)}</title></circle>`;
    }).join("");
    return `<g data-quadrant="${quadrant}" fill="${QUADRANT_COLORS[quadrant]}">${lights}</g>`;
  }).join("");
  return `${open}<g data-lens-field="stars">${stars}${signals}</g></svg>`;
}

export async function createSceneTextureBitmap(snapshot: SceneTextureSnapshot) {
  const svg = buildSceneTextureSvg(snapshot);
  const image = new Image();
  image.decoding = "sync";
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode();
  return await createImageBitmap(image, {
    premultiplyAlpha: "none",
    colorSpaceConversion: "none",
  });
}
