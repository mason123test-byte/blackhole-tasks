import { invoke } from "@tauri-apps/api/core";
import {
  KERR_GEOMETRY_FRAGMENT,
  REFERENCE_BLACK_HOLE_FRAGMENT,
  REFERENCE_BLACK_HOLE_INFO,
  REFERENCE_BLACK_HOLE_VERTEX,
} from "./referenceBlackHoleShader";
import type { RenderQuality } from "../types/settings";
import {
  DEFAULT_VISUAL_EXPERIMENT,
  type NormalizedVisualExperiment,
} from "./visualExperiment";
import {
  encodeEffectiveVisualExperimentReceipt,
  readVisualExperimentUniformReceipt,
  requireVisualExperimentUniformLocations,
} from "./visualExperimentGpuReceipt";
import {
  crossingDiagnosticModeFromExperimentId,
  encodeCrossingDiagnosticReceipt,
  getVisualComparisonSettings,
  isCrossingDiagnosticFrameReady,
  normalizeVisualComparisonMode,
  readCrossingDiagnosticUniformReceipt,
  type VisualComparisonMode,
} from "./crossingOrderDiagnostic";
import {
  buildSceneTextureSignature,
  createSceneTextureBitmap,
  type SceneTextureState,
  type SceneTextureSnapshot,
} from "./sceneTexture";

export const BLACK_HOLE_RENDERER_INFO = REFERENCE_BLACK_HOLE_INFO;
export { normalizeVisualComparisonMode, type VisualComparisonMode };

/** Framebuffer-only diagnostic accounting. Screen captures include UI/desktop
 * pixels and cannot establish whether a Kerr crossing emitted light.
 * Wire format g1: RGB>0, RGB>8, RGB byte sum, alpha>8, 8 termination bins.
 */
export function gpuDiagnosticFrameReceipt(pixels: Uint8Array, termination: boolean): string {
  if (pixels.length % 4 !== 0) throw new Error("Invalid RGBA8 framebuffer");
  let nonzero = 0, over8 = 0, energy = 0, alpha = 0;
  const bins = [0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < pixels.length; i += 4) {
    const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2], a = pixels[i + 3];
    const peak = Math.max(r, g, b);
    if (peak > 0) nonzero++;
    if (peak > 8) over8++;
    if (a > 8) alpha++;
    energy += r + g + b;
    if (!termination || peak < 64) continue;
    if (Math.abs(r - g) < 16 && Math.abs(g - b) < 16) bins[0]++;
    else if (r >= 64 && g < 48 && b < 48) bins[1]++;
    else if (g >= 64 && r < 48 && b < 48) bins[2]++;
    else if (b >= 64 && r < 48 && g < 48) bins[3]++;
    else if (r >= 64 && g >= 64 && b < 48) bins[4]++;
    else if (r >= 64 && b >= 64 && g < 48) bins[5]++;
    else if (g >= 64 && b >= 64 && r < 48) bins[6]++;
    else bins[7]++;
  }
  return [nonzero, over8, energy, alpha, ...bins].join(",");
}


export const FILM_COMPOSITOR_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform highp sampler2D u_frame_texture;
uniform float u_expanded;
uniform vec2 u_resolution;
out vec4 outColor;

vec3 diffusion(float level) {
  vec2 d = exp2(level) * 0.55 / u_resolution;
  return (textureLod(u_frame_texture, v_uv + d, level).rgb
        + textureLod(u_frame_texture, v_uv - d, level).rgb
        + textureLod(u_frame_texture, v_uv + vec2(d.x,-d.y), level).rgb
        + textureLod(u_frame_texture, v_uv + vec2(-d.x,d.y), level).rgb) * 0.25;
}
void main() {
  vec4 base = textureLod(u_frame_texture, v_uv, 0.0);
  // Resolve subpixel filaments before the native window downsamples.
  float lod = log2(max(u_resolution.y, 1.0) / 700.0);
  float fineMix = mix(0.32, 0.12, smoothstep(200.0, 875.0, u_resolution.y));
  base = mix(base, textureLod(u_frame_texture, v_uv, 1.0), fineMix);
  vec3 ivory = vec3(1.0, 0.945, 0.80);
  vec3 paleGold = vec3(1.0, 0.875, 0.68);
  vec3 nearGlow = diffusion(max(0.0, 2.1 + lod));
  vec3 midGlow = diffusion(max(0.0, 4.2 + lod));
  vec3 farGlow = diffusion(max(0.0, 5.8 + lod));
  vec3 mist = (nearGlow * 0.29 + midGlow * 0.33 + farGlow * 0.35) * mix(paleGold, ivory, 0.76);
  vec3 composed = base.rgb * 0.93 + mist * (1.0 - 0.77 * base.rgb);
  composed = mix(composed, vec3(dot(composed, vec3(0.35, 0.46, 0.19))), 0.095);
  float alpha = max(base.a, clamp(1.65 * max(composed.r,max(composed.g,composed.b)),0.0,1.0));
  // Resolve against the task window's #07090c surface before quantization.
  // The floating orb alone needs transparent straight-alpha output.
  vec3 backdrop = vec3(7.0, 9.0, 12.0) / 255.0;
  outColor = u_expanded > 0.5
    ? vec4(composed + backdrop * (1.0 - alpha), 1.0)
    : vec4(composed / max(alpha, 0.0001), alpha);
}
`;

function reportOrbFrame(renderer: "webgl2", energy: number, width: number, height: number, diagnostic = "") {
  const diagnosticSuffix = diagnostic ? `|diag=${diagnostic}` : "";
  document.title = `黑洞任务|renderer=${renderer}|frame=ready|energy=${energy}|size=${width}x${height}${diagnosticSuffix}`;
  if ("__TAURI_INTERNALS__" in window) {
    void invoke("report_orb_render", { renderer, energy, width, height, diagnostic }).catch((error) => {
      console.error("无法上报黑洞首帧状态：", error);
    });
  }
}

export interface RenderProfile {
  fps: number;
  pixelRatioCap: number;
}

export function getRenderProfile(quality: RenderQuality, lowPowerMode = false): RenderProfile {
  if (lowPowerMode || quality === "low") {
    return { fps: 12, pixelRatioCap: 1 };
  }
  if (quality === "high") {
    return { fps: 40, pixelRatioCap: 2 };
  }
  return { fps: 15, pixelRatioCap: 1 };
}

export function getRenderSize(
  clientWidth: number,
  clientHeight: number,
  devicePixelRatio: number,
  pixelRatioCap: number,
) {
  const dpr = Math.min(Math.max(devicePixelRatio || 1, 1), pixelRatioCap);
  return {
    width: Math.max(1, Math.round(clientWidth * dpr)),
    height: Math.max(1, Math.round(clientHeight * dpr)),
  };
}

export function getRaySupersampleScale(devicePixelRatio: number, lowCostMode = false) {
  if (lowCostMode || (devicePixelRatio || 1) > 1.25) return 1;
  return 1.25;
}

interface RendererOptions {
  quality?: RenderQuality;
  lowPowerMode?: boolean;
  visualComparisonMode?: VisualComparisonMode;
  visualExperiment?: NormalizedVisualExperiment;
  onError?(message: string): void;
}

interface RendererSessionOptions extends RendererOptions {
  onContextLost?(): void;
}

function startBlackHoleSession(
  canvas: HTMLCanvasElement,
  getExpanded: () => number,
  getScene: () => SceneTextureState,
  options: RendererSessionOptions = {},
) {
  const requestedVisualMode = options.visualComparisonMode ?? "normal";
  const visualExperiment = options.visualExperiment ?? DEFAULT_VISUAL_EXPERIMENT;
  const crossingDiagnostic = crossingDiagnosticModeFromExperimentId(visualExperiment.experimentId);
  const profile = getRenderProfile(options.quality ?? "balanced", options.lowPowerMode);
  const visualComparison = getVisualComparisonSettings(requestedVisualMode, crossingDiagnostic);
  const freezeAfterValidatedFrame = visualComparison.fixedTime !== null;
  const gl = canvas.getContext("webgl2", {
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: false,
    preserveDrawingBuffer: true,
    powerPreference: options.lowPowerMode ? "low-power" : "default",
  });
  if (!gl) {
    const message = "当前 WebView 不支持 WebGL2，请启用硬件加速或更新 WebView2。";
    canvas.dataset.renderer = "unavailable";
    options.onError?.(message);
    return () => undefined;
  }

  const compile = (type: number, source: string) => {
    const shader = gl.createShader(type);
    if (!shader) throw new Error("无法创建黑洞 Shader");
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const message = gl.getShaderInfoLog(shader) ?? "Shader 编译失败";
      gl.deleteShader(shader);
      throw new Error(message);
    }
    return shader;
  };

  try {
    const createProgram = (fragment: string) => {
      const vertexShader = compile(gl.VERTEX_SHADER, REFERENCE_BLACK_HOLE_VERTEX);
      const fragmentShader = compile(gl.FRAGMENT_SHADER, fragment);
      const linked = gl.createProgram();
      if (!linked) throw new Error("无法创建黑洞渲染程序");
      gl.attachShader(linked, vertexShader);
      gl.attachShader(linked, fragmentShader);
      gl.bindAttribLocation(linked, 0, "a_position");
      gl.linkProgram(linked);
      gl.deleteShader(vertexShader);
      gl.deleteShader(fragmentShader);
      if (!gl.getProgramParameter(linked, gl.LINK_STATUS)) {
        throw new Error(gl.getProgramInfoLog(linked) ?? "Shader 链接失败");
      }
      return linked;
    };
    const geometryProgram = createProgram(KERR_GEOMETRY_FRAGMENT);
    const program = createProgram(REFERENCE_BLACK_HOLE_FRAGMENT);
    const compositorProgram = createProgram(FILM_COMPOSITOR_FRAGMENT);

    const buffer = gl.createBuffer();
    if (!buffer) throw new Error("无法创建黑洞顶点缓冲区");
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program, "a_position");
    const compositorPosition = gl.getAttribLocation(compositorProgram, "a_position");
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);

    // The immutable geometry and live transfer passes must use the same
    // experiment. Validate both actual sets of linked uniforms.
    gl.useProgram(geometryProgram);
    const geometryResolution = gl.getUniformLocation(geometryProgram, "u_resolution");
    const geometryExpanded = gl.getUniformLocation(geometryProgram, "u_expanded");
    const geometryMode = gl.getUniformLocation(geometryProgram, "u_visual_compare");
    const geometryEnabled = gl.getUniformLocation(geometryProgram, "u_visual_experiment_enabled");
    const geometryOuter = gl.getUniformLocation(geometryProgram, "u_experiment_disk_outer");
    gl.uniform1f(geometryMode, visualComparison.shaderMode);
    gl.uniform1f(geometryEnabled, visualExperiment.enabled ? 1 : 0);
    gl.uniform1f(geometryOuter, visualExperiment.diskOuter);
    readCrossingDiagnosticUniformReceipt(gl, geometryProgram, geometryMode, crossingDiagnostic, visualComparison.shaderMode);
    if (!geometryEnabled || !geometryOuter ||
        gl.getUniform(geometryProgram, geometryEnabled) !== Number(visualExperiment.enabled) ||
        gl.getUniform(geometryProgram, geometryOuter) !== Math.fround(visualExperiment.diskOuter)) {
      throw new Error("Kerr 光线参数校验失败");
    }
    gl.useProgram(program);
    gl.uniform1i(gl.getUniformLocation(program, "u_hits"), 2);
    gl.uniform1i(gl.getUniformLocation(program, "u_paths"), 3);
    const uniforms = {
      time: gl.getUniformLocation(program, "u_time"),
      expanded: gl.getUniformLocation(program, "u_expanded"),
      sceneTexture: gl.getUniformLocation(program, "u_scene_texture"),
      sceneReady: gl.getUniformLocation(program, "u_scene_ready"),
      visualCompare: gl.getUniformLocation(program, "u_visual_compare"),
      visualExperimentEnabled: gl.getUniformLocation(program, "u_visual_experiment_enabled"),
      experimentFilmDiskExposure: gl.getUniformLocation(program, "u_experiment_film_disk_exposure"),
      experimentDiskOuter: gl.getUniformLocation(program, "u_experiment_disk_outer"),
    };
    const visualExperimentUniforms = requireVisualExperimentUniformLocations({
      enabled: uniforms.visualExperimentEnabled,
      filmDiskExposure: uniforms.experimentFilmDiskExposure,
      diskOuter: uniforms.experimentDiskOuter,
    });
    gl.uniform1i(uniforms.sceneTexture, 0);
    gl.uniform1f(uniforms.visualCompare, visualComparison.shaderMode);
    gl.uniform1f(visualExperimentUniforms.enabled, visualExperiment.enabled ? 1 : 0);
    gl.uniform1f(visualExperimentUniforms.filmDiskExposure, visualExperiment.filmDiskExposure);
    gl.uniform1f(visualExperimentUniforms.diskOuter, visualExperiment.diskOuter);
    const effectiveVisualExperiment = readVisualExperimentUniformReceipt(
      gl,
      program,
      visualExperimentUniforms,
      visualExperiment,
    );
    const effectiveCrossingDiagnostic = readCrossingDiagnosticUniformReceipt(
      gl,
      program,
      uniforms.visualCompare,
      crossingDiagnostic,
      visualComparison.shaderMode,
    );
    const effectiveReceiptDiagnostic = [
      encodeEffectiveVisualExperimentReceipt(effectiveVisualExperiment),
      encodeCrossingDiagnosticReceipt(effectiveCrossingDiagnostic),
    ].join(";");
    const compositorUniforms = {
      expanded: gl.getUniformLocation(compositorProgram, "u_expanded"),
      resolution: gl.getUniformLocation(compositorProgram, "u_resolution"),
      frameTexture: gl.getUniformLocation(compositorProgram, "u_frame_texture"),
    };
    gl.useProgram(compositorProgram);
    gl.uniform1i(compositorUniforms.frameTexture, 1);
    gl.useProgram(program);

    const sceneTexture = gl.createTexture();
    if (!sceneTexture) throw new Error("无法创建黑洞场景纹理");
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, sceneTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));

    // Integer textures preserve each ordered intersection exactly as packed.
    // Filtering a hit with the next ray would interpolate across the shadow.
    const rayFramebuffer = gl.createFramebuffer();
    const hitTexture = gl.createTexture();
    const pathTexture = gl.createTexture();
    if (!rayFramebuffer || !hitTexture || !pathTexture) throw new Error("无法创建 Kerr 光线缓存");
    let rayMapDirty = true;
    const resizeRayMap = (width: number, height: number) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, rayFramebuffer);
      const allocate = (texture: WebGLTexture, unit: number, attachment: number, format: number, type: number) => {
        gl.activeTexture(unit);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texImage2D(gl.TEXTURE_2D, 0, format, width, height, 0, gl.RGBA_INTEGER, type, null);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, attachment, gl.TEXTURE_2D, texture, 0);
      };
      allocate(hitTexture, gl.TEXTURE2, gl.COLOR_ATTACHMENT0, gl.RGBA32UI, gl.UNSIGNED_INT);
      allocate(pathTexture, gl.TEXTURE3, gl.COLOR_ATTACHMENT1, gl.RGBA16UI, gl.UNSIGNED_SHORT);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
      const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.activeTexture(gl.TEXTURE0);
      rayMapDirty = true;
      return complete;
    };

    const outputTexture = gl.createTexture();
    const outputFramebuffer = gl.createFramebuffer();
    if (!outputTexture || !outputFramebuffer) throw new Error("无法创建黑洞输出帧缓冲");
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, outputTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, outputFramebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, outputTexture, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error("黑洞输出帧缓冲不完整");
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.activeTexture(gl.TEXTURE0);
    let outputWidth = 0;
    let outputHeight = 0;

    canvas.dataset.renderer = "webgl2";
    canvas.dataset.model = BLACK_HOLE_RENDERER_INFO.model;
    canvas.dataset.quality = options.lowPowerMode ? "low-power" : (options.quality ?? "balanced");
    canvas.dataset.experimentId = visualExperiment.experimentId;
    canvas.dataset.crossingOrder = visualComparison.crossingOrder;
    let animationFrame = 0;
    let disposed = false;
    let lastFrameAt = 0;
    let nextFrameAt = 0;
    let startedAt = performance.now();
    let measuredFrames = 0;
    let measuredAt = startedAt;
    let needsResize = true;
    let readbackAttempts = 0;
    let rendererReady = false;
    let contextLost = false;
    let failed = false;
    let sceneSignature = "";
    let sceneReady = false;
    let sceneRevision = 0;

    const refreshSceneTexture = () => {
      const state = getScene();
      const snapshot: SceneTextureSnapshot = {
        ...state,
        width: Math.max(1, Math.round(canvas.clientWidth)),
        height: Math.max(1, Math.round(canvas.clientHeight)),
      };
      const signature = buildSceneTextureSignature(snapshot);
      if (signature === sceneSignature) return;
      sceneSignature = signature;
      sceneReady = false;
      const revision = ++sceneRevision;
      if (!snapshot.expanded) return;
      void createSceneTextureBitmap(snapshot).then((bitmap) => {
        if (disposed || contextLost || failed || revision !== sceneRevision) {
          bitmap.close();
          return;
        }
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, sceneTexture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        bitmap.close();
        sceneReady = true;
        schedule();
      }).catch((error) => {
        if (disposed || contextLost || failed || revision !== sceneRevision) return;
        failed = true;
        sceneReady = false;
        if (animationFrame) cancelAnimationFrame(animationFrame);
        animationFrame = 0;
        const message = error instanceof Error ? error.message : String(error);
        console.error("无法生成黑洞场景纹理：", error);
        options.onError?.(`无法生成黑洞场景纹理：${message}`);
      });
    };

    const resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
      needsResize = true;
      if (!freezeAfterValidatedFrame || !rendererReady) schedule();
    });
    resizeObserver?.observe(canvas);

    let diagnosticCaptured = false;
    const schedule = () => {
      if (freezeAfterValidatedFrame && (rendererReady || diagnosticCaptured)) return;
      if (!disposed && !failed && !document.hidden && animationFrame === 0) {
        animationFrame = requestAnimationFrame(render);
      }
    };
    const render = (now: number, force = false) => {
      animationFrame = 0;
      if (disposed || contextLost || failed || (!force && document.hidden)) return;
      const frameInterval = 1000 / profile.fps;
      if (!force && nextFrameAt !== 0 && now + 0.5 < nextFrameAt) {
        schedule();
        return;
      }
      lastFrameAt = now;
      nextFrameAt = nextFrameAt === 0 || now - nextFrameAt > frameInterval * 3
        ? now + frameInterval
        : nextFrameAt + frameInterval;

      if (needsResize) {
        const baseSize = getRenderSize(
          canvas.clientWidth,
          canvas.clientHeight,
          window.devicePixelRatio,
          profile.pixelRatioCap,
        );
        const lowCostMode = Boolean(options.lowPowerMode || options.quality === "low");
        const rayScale = getRaySupersampleScale(window.devicePixelRatio, lowCostMode);
        const width = Math.max(1, Math.round(baseSize.width * rayScale));
        const height = Math.max(1, Math.round(baseSize.height * rayScale));
        let resizedFrame = false;
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
          resizedFrame = true;
        }
        if (outputWidth !== width || outputHeight !== height) {
          gl.activeTexture(gl.TEXTURE1);
          gl.bindTexture(gl.TEXTURE_2D, outputTexture);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
          gl.bindFramebuffer(gl.FRAMEBUFFER, outputFramebuffer);
          gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, outputTexture, 0);
          const resizedFramebufferStatus = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          gl.activeTexture(gl.TEXTURE0);
          if (resizedFramebufferStatus !== gl.FRAMEBUFFER_COMPLETE) {
            const diagnostic = `resize-f${resizedFramebufferStatus}-e${gl.getError()}`;
            canvas.dataset.diagnostic = diagnostic;
            reportOrbFrame("webgl2", 0, canvas.width, canvas.height, diagnostic);
            needsResize = true;
            schedule();
            return;
          }
          if (!resizeRayMap(width, height)) {
            failed = true;
            options.onError?.("显卡无法分配黑洞光线缓存，请降低渲染质量。");
            return;
          }
          outputWidth = width;
          outputHeight = height;
          resizedFrame = true;
        }
        if (resizedFrame) {
          rendererReady = false;
          readbackAttempts = 0;
        }
        needsResize = false;
      }

      refreshSceneTexture();
      // Image.decode and the GPU upload finish asynchronously. In fixed-time
      // captures let the upload callback schedule the first measurable frame.
      // An interim sr0 frame has zero energy even if the final disk is bright.
      if (freezeAfterValidatedFrame && getExpanded() >= 0.5 && !sceneReady) return;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(position);
      gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
      if (rayMapDirty) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, rayFramebuffer);
        gl.useProgram(geometryProgram);
        gl.uniform2f(geometryResolution, canvas.width, canvas.height);
        gl.uniform1f(geometryExpanded, getExpanded());
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        rayMapDirty = false;
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, outputFramebuffer);
      gl.useProgram(program);
      gl.uniform1f(uniforms.time, visualComparison.fixedTime ?? (now - startedAt) / 1000);
      gl.uniform1f(uniforms.expanded, getExpanded());
      gl.uniform1f(uniforms.sceneReady, sceneReady ? 1 : 0);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      let validatedEnergy: number | null = null;
      let validatedDiagnostic = "";
      if (!rendererReady && readbackAttempts < 120) {
        readbackAttempts += 1;
        gl.finish();
        const pixels = new Uint8Array(canvas.width * canvas.height * 4);
        gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        let energy = 0;
        let alphaEnergy = 0;
        let maxChannel = 0;
        let maxAlpha = 0;
        for (let index = 0; index < pixels.length; index += 4) {
          const channel = Math.max(pixels[index], pixels[index + 1], pixels[index + 2]);
          const alpha = pixels[index + 3];
          if (alpha > 8) alphaEnergy += 1;
          if (alpha > 8 && channel > 48) energy += 1;
          maxChannel = Math.max(maxChannel, channel);
          maxAlpha = Math.max(maxAlpha, alpha);
        }
        const glError = gl.getError();
        const framebufferStatus = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        const expandedSceneReady = getExpanded() < 0.5 || sceneReady;
        validatedEnergy = expandedSceneReady ? energy : 0;
        // Raw, pre-compositor gl.readPixels metrics only for diagnostic modes.
        const gpuFrame = crossingDiagnostic === "normal" ? "" : `;g1=${gpuDiagnosticFrameReceipt(pixels, crossingDiagnostic === "termination")}`;
        validatedDiagnostic = `a${alphaEnergy}-m${maxChannel}-am${maxAlpha}-sr${expandedSceneReady ? 1 : 0}-e${glError}-f${framebufferStatus}${gpuFrame}`;
        canvas.dataset.energy = String(validatedEnergy);
        canvas.dataset.diagnostic = validatedDiagnostic;
        const crossingDiagnosticReady = isCrossingDiagnosticFrameReady({
          crossingOrder: visualComparison.crossingOrder,
          expandedSceneReady,
          glError,
          noErrorValue: gl.NO_ERROR,
          framebufferComplete: framebufferStatus === gl.FRAMEBUFFER_COMPLETE,
          rgbContributionPixels: validatedEnergy,
          alphaPixels: alphaEnergy,
        });
        // A measured zero is a valid diagnostic observation. It must never
        // count as a successful production image or trigger 120 identical draws.
        diagnosticCaptured = crossingDiagnostic !== "normal" && expandedSceneReady &&
          glError === gl.NO_ERROR && framebufferStatus === gl.FRAMEBUFFER_COMPLETE;
        rendererReady = crossingDiagnosticReady ||
          (visualComparison.crossingOrder === "normal" && validatedEnergy > 100 &&
            glError === gl.NO_ERROR && framebufferStatus === gl.FRAMEBUFFER_COMPLETE);
      }

      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.useProgram(compositorProgram);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(compositorPosition);
      gl.vertexAttribPointer(compositorPosition, 2, gl.FLOAT, false, 0, 0);
      gl.uniform1f(compositorUniforms.expanded, getExpanded());
      gl.uniform2f(compositorUniforms.resolution, canvas.width, canvas.height);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, outputTexture);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      gl.activeTexture(gl.TEXTURE0);

      if (validatedEnergy !== null) {
        gl.finish();
        const receiptDiagnostic = validatedDiagnostic
          ? `${validatedDiagnostic};${effectiveReceiptDiagnostic}`
          : effectiveReceiptDiagnostic;
        reportOrbFrame("webgl2", validatedEnergy, canvas.width, canvas.height, receiptDiagnostic);
      }

      measuredFrames += 1;
      if (now - measuredAt >= 1000) {
        canvas.dataset.fps = String(Math.round(measuredFrames * 1000 / (now - measuredAt)));
        measuredFrames = 0;
        measuredAt = now;
      }
      if (!freezeAfterValidatedFrame || !rendererReady) {
        schedule();
      }
    };
    const onVisibility = () => {
      if (document.hidden) {
        if (animationFrame) cancelAnimationFrame(animationFrame);
        animationFrame = 0;
      } else {
        startedAt += Math.max(0, performance.now() - lastFrameAt);
        lastFrameAt = 0;
        nextFrameAt = 0;
        schedule();
      }
    };
    const onContextLost = (event: Event) => {
      event.preventDefault();
      contextLost = true;
      failed = true;
      canvas.dataset.renderer = "context-lost";
      if (animationFrame) cancelAnimationFrame(animationFrame);
      animationFrame = 0;
      options.onContextLost?.();
    };

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pageshow", onVisibility);
    canvas.addEventListener("webglcontextlost", onContextLost);
    const forceRender = () => {
      if (animationFrame) cancelAnimationFrame(animationFrame);
      animationFrame = 0;
      render(performance.now(), true);
    };
    forceRender();

    return () => {
      disposed = true;
      if (animationFrame) cancelAnimationFrame(animationFrame);
      resizeObserver?.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pageshow", onVisibility);
      canvas.removeEventListener("webglcontextlost", onContextLost);
      sceneRevision += 1;
      gl.deleteBuffer(buffer);
      gl.deleteFramebuffer(rayFramebuffer);
      gl.deleteTexture(hitTexture);
      gl.deleteTexture(pathTexture);
      gl.deleteProgram(geometryProgram);
      gl.deleteFramebuffer(outputFramebuffer);
      gl.deleteTexture(outputTexture);
      gl.deleteTexture(sceneTexture);
      gl.deleteProgram(compositorProgram);
      gl.deleteProgram(program);
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    canvas.dataset.renderer = "shader-error";
    console.error("WebGL2 黑洞初始化失败：", error);
    options.onError?.(message);
    return () => undefined;
  }
}

export function startBlackHole(
  canvas: HTMLCanvasElement,
  getExpanded: () => number,
  getScene: () => SceneTextureState,
  options: RendererOptions = {},
) {
  let disposed = false;
  let restoreTimeout = 0;
  let stopSession: () => void = () => undefined;

  function startSession() {
    stopSession = startBlackHoleSession(canvas, getExpanded, getScene, {
      ...options,
      onContextLost: waitForContextRestore,
    });
  }

  function restoreSession() {
    window.clearTimeout(restoreTimeout);
    restoreTimeout = 0;
    if (disposed) return;
    stopSession();
    startSession();
  }

  function waitForContextRestore() {
    if (disposed) return;
    canvas.addEventListener("webglcontextrestored", restoreSession, { once: true });
    window.clearTimeout(restoreTimeout);
    restoreTimeout = window.setTimeout(() => {
      canvas.removeEventListener("webglcontextrestored", restoreSession);
      options.onError?.("WebGL2 上下文丢失且未能恢复，请检查显卡驱动或 WebView2。");
    }, 5000);
  }

  startSession();
  return () => {
    disposed = true;
    window.clearTimeout(restoreTimeout);
    canvas.removeEventListener("webglcontextrestored", restoreSession);
    stopSession();
  };
}
