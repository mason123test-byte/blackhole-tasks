import { KERR_SOLVER } from "./referenceBlackHoleShaderBaseline";
export { REFERENCE_BLACK_HOLE_INFO, REFERENCE_BLACK_HOLE_VERTEX } from "./referenceBlackHoleShaderBaseline";

// A single fixed camera, one Kerr integration and one ordered transfer law.
// Only the immutable ray map is cached. The disk and sky remain live.
export const REFERENCE_BLACK_HOLE_FRAGMENT = String.raw`#version 300 es
precision highp float;

in vec2 v_uv;
precision highp int;
#ifdef KERR_GEOMETRY_PASS
layout(location = 0) out highp uvec4 hitMap;
layout(location = 1) out highp uvec4 pathMap;
#else
uniform highp usampler2D u_hits;
uniform highp usampler2D u_paths;
out vec4 outColor;
#endif

uniform vec2 u_resolution;
uniform float u_time;
uniform float u_expanded;
uniform sampler2D u_scene_texture;
uniform float u_scene_ready;
uniform float u_visual_compare;

uniform float u_visual_experiment_enabled;
uniform float u_experiment_film_disk_exposure;
uniform float u_experiment_disk_outer;

#define PI 3.14159265359
#define B_CRIT 5.1961524
#define N_STEPS 320

const float KERR_A = 0.60;
const float KERR_A2 = KERR_A * KERR_A;
const float KERR_HORIZON = 1.80;
const float KERR_MIN_STEP = 0.006;
const float KERR_MAX_STEP = 1.55;
const float KERR_ERROR_TOL = 0.00035;
const int KERR_MAX_RETRIES = 5;
const float OBSERVER_R = 74.1;
const float OBSERVER_THETA = 1.515;
const float CAMERA_VERTICAL_FOV = 0.55850536;

const float DISK_INNER = 4.20;
const float DISK_OUTER = 35.00;
const int MAX_DISK_CROSSINGS = 4;
const float STAR_GAIN = 0.0;
const float DILATION_MIN = 0.20;
const float GARGANTUA_DOPPLER_MIX = 0.0;
const float GARGANTUA_DISK_TEMP = 4500.0;
const float FILM_DISK_EXPOSURE = 1.55;
const float DISK_SOURCE_DIAGNOSTIC = 0.0;


float visualExperimentFilmDiskExposure() {
  return u_visual_experiment_enabled > 0.5 ? u_experiment_film_disk_exposure : FILM_DISK_EXPOSURE;
}

float visualExperimentDiskOuter() {
  return u_visual_experiment_enabled > 0.5 ? u_experiment_disk_outer : DISK_OUTER;
}

float crossingOrderDiagnosticMode() {
  if (u_visual_compare < 2.5) return 0.0;
  return u_visual_compare - 2.0;
}

bool includeCrossingInDiagnostic(float diagnosticMode, int crossingIndex) {
  if (diagnosticMode < 0.5) return true;
  if (diagnosticMode < 1.5) return crossingIndex == 0;
  if (diagnosticMode < 2.5) return crossingIndex == 1;
  if (diagnosticMode < 3.5) return crossingIndex >= 2;
  return false;
}

vec3 terminationDiagnosticColor(float reason) {
  if (reason < 1.5) return vec3(0.50, 0.0, 0.0); // horizon
  if (reason < 2.5) return vec3(0.0, 0.50, 0.0); // escape
  if (reason < 3.5) return vec3(0.0, 0.0, 0.50); // max steps
  if (reason < 4.5) return vec3(0.50, 0.50, 0.0); // transmittance cutoff
  if (reason < 5.5) return vec3(0.50, 0.0, 0.50); // integrator rejection
  return vec3(0.0, 0.50, 0.50); // pre-trace camera-impact cull
}

float hash21(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

float vnoiseWrapY(vec2 p, float periodY) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float y0 = mod(i.y, periodY);
  float y1 = mod(i.y + 1.0, periodY);
  return mix(
    mix(hash21(vec2(i.x, y0)), hash21(vec2(i.x + 1.0, y0)), f.x),
    mix(hash21(vec2(i.x, y1)), hash21(vec2(i.x + 1.0, y1)), f.x),
    f.y
  );
}

vec3 blackbody(float temperature) {
  float t = clamp(temperature, 1500.0, 40000.0) / 100.0;
  float r = t <= 66.0 ? 1.0 : clamp(1.292936 * pow(t - 60.0, -0.1332047), 0.0, 1.0);
  float g = t <= 66.0
    ? clamp(0.3900816 * log(t) - 0.6318414, 0.0, 1.0)
    : clamp(1.1298909 * pow(t - 60.0, -0.0755148), 0.0, 1.0);
  float b = t >= 66.0
    ? 1.0
    : (t <= 19.0 ? 0.0 : clamp(0.5432068 * log(t - 10.0) - 1.1962540, 0.0, 1.0));
  return vec3(r, g, b);
}

float diskStreakSample(float diskRadius, float turns, float swirl) {
  return vnoiseWrapY(vec2(diskRadius * 1.55, turns * 19.0 + swirl * 3.0), 19.0) * 0.65
    + vnoiseWrapY(vec2(diskRadius * 0.55, turns * 9.0 + swirl * 1.5 + 7.0), 9.0) * 0.35;
}

${KERR_SOLVER}
void sampleDiskSurface(float hitRadius, float hitPhi, float patternTime, out vec3 diskColor, out float diskAlpha) {
  float experimentDiskOuter = visualExperimentDiskOuter();
  float innerEdge = smoothstep(DISK_INNER, min(8.8, experimentDiskOuter), hitRadius);
  float outerSpan = experimentDiskOuter - DISK_INNER;
  float outerEdge = 1.0 - smoothstep(DISK_INNER + 0.12 * outerSpan, DISK_INNER + 0.92 * outerSpan, hitRadius);
  float radialEmission = innerEdge * outerEdge * pow(DISK_INNER / hitRadius, 0.30);
  float kepler = pow(DISK_INNER / hitRadius, 1.5);
  // Integer-period azimuth keeps both sides of the polar cut continuous.
  float turns = fract(hitPhi / (2.0 * PI) - patternTime * kepler * 0.017);
  float swirl = hitRadius * 0.14;
  float rawStreak = diskStreakSample(hitRadius, turns, swirl);
  float streak = mix(0.72 + 0.34 * rawStreak, 1.0, DISK_SOURCE_DIAGNOSTIC);
  float radialProgress = clamp((hitRadius - DISK_INNER) / (experimentDiskOuter - DISK_INNER), 0.0, 1.0);
  float innerHeat = 1.0 - smoothstep(0.04, 0.72, radialProgress); float streakHeat = smoothstep(0.28, 0.92, rawStreak);
  float grazing = mix(0.80 + 0.20 * smoothstep(0.0, 1.0, abs(sin(hitPhi))), 1.0, DISK_SOURCE_DIAGNOSTIC);
  float turbulence = vnoiseWrapY(vec2(hitRadius * 0.67, turns * 24.0 + swirl), 24.0);
  float fineNoise = vnoiseWrapY(vec2(hitRadius * 3.4 + turbulence, turns * 23.0 + swirl), 23.0);
  float broadNoise = vnoiseWrapY(vec2(hitRadius * 0.81, turns * 5.0 - swirl), 5.0);
  float radialWarp = (fineNoise - 0.5) * 5.5 + (broadNoise - 0.5) * 3.0;
  float corrugation = 0.9 * turbulence + 0.12 * radialWarp;
  float lane = vnoiseWrapY(vec2(hitRadius * 1.76 + corrugation, turns * 92.0 + swirl), 92.0);
  float ribbon = vnoiseWrapY(vec2(hitRadius * 4.7 + 0.4 * lane, turns * 83.0 + swirl), 83.0);
  float laneStructure = 0.17 + 0.75 * lane + 0.47 * ribbon + 0.27 * fineNoise;
  float filaments = mix(0.65, 1.47, smoothstep(0.1, 0.9, turbulence));
  float physicalLayers = mix(laneStructure * filaments, 1.0, DISK_SOURCE_DIAGNOSTIC);
  float brightness = radialEmission * streak * grazing;
  float sheared = vnoiseWrapY(vec2(hitRadius * 2.3 + 0.15 * radialWarp, turns * 358.0 + swirl), 358.0);
  brightness *= mix(0.64, 1.41, sheared);
  brightness *= physicalLayers;
  // Preserve broad radial support in the film band while leaving the
  // geodesic intersection and image topology untouched.
  float bandSupport = mix(0.82, 1.14, smoothstep(0.0, 1.0, radialProgress));
  brightness *= bandSupport;
  brightness *= mix(1.10, 0.62, smoothstep(0.04, 0.90, radialProgress)); brightness *= visualExperimentFilmDiskExposure();
  float localTemperature = mix(2900.0, 4800.0, clamp(0.74 * innerHeat + 0.26 * streakHeat, 0.0, 1.0));
  vec3 thermalColor = blackbody(localTemperature);
  vec3 linearDisk = pow(thermalColor, vec3(2.24)) * brightness * 2.40;
  diskColor = vec3(1.0) - exp(-linearDisk);
  diskAlpha = innerEdge * outerEdge * clamp(0.76 + brightness * 0.24, 0.0, 0.92);

}

float crossingColorGain(int crossingIndex) {
  if (crossingIndex <= 0) return 1.0;
  if (crossingIndex == 1) return 1.0;
  if (crossingIndex == 2) return 0.20;
  return 0.08;
}

float crossingAlphaGain(int crossingIndex) {
  if (crossingIndex <= 0) return 1.0;
  if (crossingIndex == 1) return 1.0;
  if (crossingIndex == 2) return 0.25;
  return 0.12;
}

float diskLocalIncidenceCosine(float diskRadius, float L, float kappa) {
  float r2 = diskRadius * diskRadius;
  float delta = max(r2 - 2.0 * diskRadius + KERR_A2, 1e-5);
  float equatorialPtheta = sqrt(max(kappa - KERR_A2 - L * L, 0.0));
  float radialPotential = (r2 + KERR_A2) * (r2 + KERR_A2)
    - 4.0 * KERR_A * diskRadius * L + KERR_A2 * L * L - delta * kappa;
  float localRadial = sqrt(max(radialPotential, 0.0)) / max(sqrt(delta) * diskRadius, 1e-4);
  float localTheta = equatorialPtheta / max(diskRadius, 1e-4);
  float equatorialSigmaMetric = sqrt((r2 + KERR_A2) * (r2 + KERR_A2) - KERR_A2 * delta);
  float localPhi = abs(L) * diskRadius / max(equatorialSigmaMetric, 1e-4);
  return localTheta / max(length(vec3(localRadial, localTheta, localPhi)), 1e-4);
}

void shapeIncidenceQualifiedDirectShoulder(
  float candidateWeight,
  float pathStretch,
  float incidenceCosine,
  inout vec3 diskColor,
  float diskAlpha
) {
  float shortPathWeight = 1.0 - smoothstep(1.05, 1.45, pathStretch);
  float grazingWeight = 1.0 - smoothstep(0.07, 0.26, incidenceCosine);
  float directTransferWeight = shortPathWeight * grazingWeight;
  float directPeak = max(diskColor.r, max(diskColor.g, diskColor.b));
  float shoulderBand = smoothstep(0.58, 0.72, directPeak)
    * (1.0 - smoothstep(0.78, 0.90, directPeak));
  float coreProtect = smoothstep(0.80, 0.94, directPeak)
    * smoothstep(0.50, 0.76, diskAlpha);
  float shoulderSuppression = candidateWeight
    * directTransferWeight
    * shoulderBand
    * (1.0 - coreProtect);
  diskColor *= mix(1.0, 0.93, shoulderSuppression);

  float warmShelfSupport = smoothstep(0.22, 0.68, shoulderSuppression);
  float warmShelfPeak = min(0.68, max(0.0, directPeak * 0.94));
  vec3 warmShelf = vec3(1.0, 0.93, 0.74) * warmShelfPeak;
  diskColor = mix(diskColor, max(diskColor, warmShelf), warmShelfSupport);
}

#ifdef KERR_GEOMETRY_PASS
// Cubic dense output of the accepted interval. Endpoint derivatives use
// the same affine parameter as the Cash-Karp step, including at a turn.
float interpolateStep(float a, float b, float da, float db, float h, float t) {
  float m = t * (1.0 - t);
  return mix(a, b, t*t*(3.0 - 2.0*t)) + m*h*((1.0-t)*da - t*db);
}

// Each texel belongs to one camera ray. Store radius (1/1024 M), azimuth
// (1/16384 turn) and equatorial order. Zero is outside the disk domain.
uint packHit(float radius, float azimuth, int order) {
  uint phase = uint(round(fract(azimuth / (2.0 * PI)) * 16384.0)) & 16383u;
  return uint(round(radius * 1024.0)) | (phase << 16u) | (uint(min(order, 3)) << 30u);
}

void main() {
  hitMap = uvec4(0u);
  pathMap = uvec4(0u);
  float aspect = u_resolution.x / max(u_resolution.y, 1.0);
  vec2 referenceUv = vec2(v_uv.x, 1.0 - v_uv.y);
  vec2 screen = (referenceUv - 0.5) * vec2(aspect, 1.0);
  float splitWeight = 1.0 - step(0.5, abs(u_visual_compare - 2.0));
  float candidateWeight = u_visual_compare < 0.5 ? 0.0 : mix(1.0, step(0.0, screen.x), splitWeight);

  float shadowRadius = mix(0.112, 0.105, u_expanded); float worldScale = B_CRIT / shadowRadius;
  float baselineAlpha = screen.x * worldScale; float baselineBeta = -screen.y * worldScale;
  vec2 baselineCameraPlane = vec2(baselineAlpha, baselineBeta) / OBSERVER_R;
  float cameraHalfTan = tan(0.5 * CAMERA_VERTICAL_FOV);
  vec2 candidateCameraPlane = vec2(screen.x * 2.0, -screen.y * 2.0) * cameraHalfTan;
  vec2 cameraPlane = mix(baselineCameraPlane, candidateCameraPlane, candidateWeight);
  float experimentDiskOuter = visualExperimentDiskOuter();
  float cameraImpact = OBSERVER_R * length(cameraPlane);
  if (cameraImpact > experimentDiskOuter + 10.0) {
    pathMap.x = 6u;
    return;
  }
  float r; float theta; float phi; float pr; float ptheta; float L; float kappa;
  initDngrCameraRay(cameraPlane.x, cameraPlane.y, r, theta, phi, pr, ptheta, L, kappa);
  float previousR = r; float previousPhi = phi; float previousSide = theta - 0.5 * PI;
  int diskCrossingCount = 0;
  int equatorOrder = 0;
  int equatorialCrossingCount = 0;
  float pathLength = 0.0;
  uint reason = 3u;
  float h = 0.90;
  for (int i = 0; i < N_STEPS; i++) {
    if (r <= KERR_HORIZON + 0.015) { reason = 1u; break; }
    float dr0; float dtheta0; float dphi0; float dpr0; float dptheta0;
    kerrDerivatives(r, theta, pr, ptheta, L, kappa, dr0, dtheta0, dphi0, dpr0, dptheta0);
    if (r > OBSERVER_R + 6.0 && dr0 > 0.0) { reason = 2u; break; }
    // Spend the larger budget on near-critical rays, not empty space.
    float stepCeiling = r > 40.0 ? 4.0 : KERR_MAX_STEP;
    h = clamp(h, KERR_MIN_STEP, stepCeiling);
    float axisDistance = min(theta, PI - theta); float axisStepLimit = 0.20 * axisDistance / max(abs(dtheta0), 1e-4);
    h = min(h, max(KERR_MIN_STEP, axisStepLimit));
    float angularStepLimit = 0.24 / max(abs(dtheta0) + abs(dphi0), 1e-4); h = min(h, max(KERR_MIN_STEP, angularStepLimit));
    float horizonDistance = max(r - KERR_HORIZON, 0.02); float radialStepLimit = 0.25 * horizonDistance / max(abs(dr0), 1e-4);
    h = min(h, max(KERR_MIN_STEP, radialStepLimit));
    vec4 state = vec4(r, theta, phi, pr); vec4 derivative = vec4(dr0, dtheta0, dphi0, dpr0);
    vec4 acceptedState = state; float acceptedPtheta = ptheta; float acceptedErrorRatio = 1.0; bool acceptedStep = false;
    for (int retry = 0; retry < KERR_MAX_RETRIES; retry++) {
      vec4 trialState; float trialPtheta; vec4 stateError; float pthetaError;
      rkckKerrTrial(state, ptheta, L, kappa, h, trialState, trialPtheta, stateError, pthetaError);
      float errorRatio = kerrErrorRatio(state, ptheta, derivative, dptheta0, h, stateError, pthetaError);
      if (errorRatio <= 1.0 || h <= KERR_MIN_STEP * 1.01) {
        acceptedState = trialState; acceptedPtheta = trialPtheta; acceptedErrorRatio = errorRatio; acceptedStep = true; break;
      }
      h = max(KERR_MIN_STEP, h * clamp(0.90 * pow(errorRatio, -0.25), 0.20, 0.80));
    }
    if (!acceptedStep) {
      reason = 5u;
      break;
    }
    previousR = r; previousPhi = phi;
    r = acceptedState.x; theta = acceptedState.y; phi = acceptedState.z; pr = acceptedState.w; ptheta = acceptedPtheta;
    normalizePolarState(theta, phi, ptheta); projectKerrMomenta(r, theta, L, kappa, pr, ptheta);
    float acceptedStepLength = h;
    h = clamp(h * clamp(0.90 * pow(max(acceptedErrorRatio, 1e-6), -0.20), 0.55, 1.80), KERR_MIN_STEP, stepCeiling);
    float side = theta - 0.5 * PI;
    if ((previousSide < 0.0) != (side < 0.0) && diskCrossingCount < MAX_DISK_CROSSINGS) {
      float dr1; float dtheta1; float dphi1; float dpr1; float dptheta1;
      kerrDerivatives(r, theta, pr, ptheta, L, kappa, dr1, dtheta1, dphi1, dpr1, dptheta1);
      float crossing = previousSide / (previousSide - side);
      float residual = interpolateStep(previousSide, side, dtheta0, dtheta1, acceptedStepLength, crossing);
      crossing = clamp(crossing - residual / (side - previousSide), 0.0, 1.0);
      float diskRadius = interpolateStep(previousR, r, dr0, dr1, acceptedStepLength, crossing);
      int currentEquatorOrder = equatorOrder;
      equatorOrder += 1;
      equatorialCrossingCount = min(equatorialCrossingCount + 1, 15);
      if (diskRadius > DISK_INNER && diskRadius < experimentDiskOuter) {
        float diskPhi = interpolateStep(previousPhi, phi, dphi0, dphi1, acceptedStepLength, crossing);
        // ANGLE requires constant component selectors on fragment outputs.
        uint packedHit = packHit(diskRadius, diskPhi, currentEquatorOrder);
        if (diskCrossingCount == 0) hitMap.x = packedHit;
        else if (diskCrossingCount == 1) hitMap.y = packedHit;
        else if (diskCrossingCount == 2) hitMap.z = packedHit;
        else hitMap.w = packedHit;
        if (diskCrossingCount == 0) {
          float hitPathLength = pathLength + crossing * acceptedStepLength;
          float pathStretch = hitPathLength / max(OBSERVER_R - diskRadius, 1.0);
          float incidenceCosine = diskLocalIncidenceCosine(diskRadius, L, kappa);
          pathMap.y = uint(round(min(pathStretch, 2.0) * 127.0))
            | (uint(round(clamp(incidenceCosine, 0.0, 1.0) * 255.0)) << 8u);
        }
        diskCrossingCount += 1;
      }
    }
    pathLength += acceptedStepLength;
    previousSide = side;
  }
  // Preserve the termination reason plus real equatorial and disk crossing
  // counts in the existing RGBA16UI path map. No second render path is used.
  pathMap.x = (reason & 15u)
    | (uint(equatorialCrossingCount) << 4u)
    | (uint(min(diskCrossingCount, 15)) << 8u);
  // The sky is a distant shell at the escape boundary, sampled by direction.
  if (reason == 2u) {
    pathMap.zw = uvec2(round(fract(vec2(phi / (2.0 * PI), theta / PI)) * 65535.0));
  }
}
#else
void main() {
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  uvec4 hits = texelFetch(u_hits, pixel, 0);
  uvec4 path = texelFetch(u_paths, pixel, 0);
  float crossingDiagnosticMode = crossingOrderDiagnosticMode();
  uint pathReason = path.x & 15u;
  uint equatorialCrossingCount = (path.x >> 4u) & 15u;
  float diagnosticTerminationReason = float(pathReason);
  bool captured = pathReason == 1u;
  float diagnosticCoverage = 0.0;
  float diagnosticThirdReached = equatorialCrossingCount >= 3u ? 1.0 : 0.0;
  vec3 diagnosticThirdPreTrans = vec3(0.0);
  float diagnosticThirdPreCoverage = 0.0;
  float patternTime = u_time * mix(1.0, DILATION_MIN, u_expanded);
  int diskCrossingCount = 0;
  vec3 accumulatedDisk = vec3(0.0);
  float transmittance = 1.0;

  for (int i = 0; i < MAX_DISK_CROSSINGS; i++) {
    uint hit = hits[i];
    if (hit == 0u) break;
    float diskRadius = float(hit & 65535u) / 1024.0;
    float diskPhi = float((hit >> 16u) & 16383u) * (2.0 * PI / 16384.0);
    uint order = hit >> 30u;
    vec3 diskColor; float diskAlpha;
    sampleDiskSurface(diskRadius, diskPhi, patternTime, diskColor, diskAlpha);
    if (order == 1u) diskAlpha *= 0.76;
    if (diskCrossingCount == 0) {
      float pathStretch = float(path.y & 255u) / 127.0;
      float incidenceCosine = float(path.y >> 8u) / 255.0;
      shapeIncidenceQualifiedDirectShoulder(1.0, pathStretch, incidenceCosine, diskColor, diskAlpha);
    }
    // A film contrast adjustment by equatorial order (including empty
    // passages through the disk's central hole), independent of hit count.
    // Each emitting hit still attenuates later ones by transmittance.
    if (order >= 2u) diskAlpha *= order == 2u ? 0.21 : 0.09;
    float colorGain = crossingColorGain(diskCrossingCount);
    float alphaGain = crossingAlphaGain(diskCrossingCount);
    float effectiveAlpha = clamp(diskAlpha * alphaGain, 0.0, 0.90);
    float incomingTransmittance = transmittance;
    if (diskCrossingCount >= 2) {
      diagnosticThirdReached = 1.0;
      diagnosticThirdPreTrans += (diskColor * colorGain) * effectiveAlpha;
      diagnosticThirdPreCoverage += effectiveAlpha;
    }
    if (includeCrossingInDiagnostic(crossingDiagnosticMode, diskCrossingCount)) {
      accumulatedDisk += incomingTransmittance * (diskColor * colorGain) * effectiveAlpha;
      diagnosticCoverage += incomingTransmittance * effectiveAlpha;
    }
    transmittance *= 1.0 - effectiveAlpha;
    diskCrossingCount += 1;
    if (transmittance < 0.02) { diagnosticTerminationReason = 4.0; break; }
  }
  if (crossingDiagnosticMode > 3.5 && crossingDiagnosticMode < 4.5) {
    // Stage 6 reports a third real equatorial-plane crossing, even when that
    // crossing misses the finite disk. This separates path reachability from
    // disk emission in the Windows evidence contract.
    float reachedThirdEquator = equatorialCrossingCount >= 3u ? 1.0 : 0.0;
    outColor = vec4(vec3(reachedThirdEquator), reachedThirdEquator);
    return;
  }
  if (crossingDiagnosticMode > 4.5 && crossingDiagnosticMode < 5.5) {
    outColor = vec4(diagnosticThirdPreTrans, clamp(diagnosticThirdPreCoverage, 0.0, 1.0));
    return;
  }
  if (crossingDiagnosticMode > 6.5 && crossingDiagnosticMode < 7.5) {
    uint diskCrossingCountInPath = (path.x >> 8u) & 15u;
    float reachedThirdDiskHit = diskCrossingCountInPath >= 3u ? 1.0 : 0.0;
    outColor = vec4(vec3(reachedThirdDiskHit), reachedThirdDiskHit);
    return;
  }
  if (crossingDiagnosticMode > 5.5 && crossingDiagnosticMode < 6.5) {
    vec3 terminationColor = diagnosticThirdReached > 0.5 ? vec3(0.50) : terminationDiagnosticColor(diagnosticTerminationReason);
    outColor = vec4(terminationColor, 1.0);
    return;
  }
  if (crossingDiagnosticMode > 0.5) {
    outColor = vec4(accumulatedDisk, clamp(diagnosticCoverage, 0.0, 1.0));
    return;
  }
  vec4 background = vec4(0.0, 0.0, 0.0, captured ? 1.0 : 0.0);
  if (pathReason == 2u && u_scene_ready > 0.5) {
    vec2 skyUv = fract(vec2(path.zw) / 65535.0 * vec2(5.0, 3.0));
    vec4 sky = textureLod(u_scene_texture, skyUv, 0.0);
    background = vec4(sky.rgb * sky.a, sky.a);
  }
  // Premultiplied until the final canvas write, including the mip chain.
  outColor = vec4(accumulatedDisk, 1.0 - transmittance) + transmittance * background;
}
#endif
`;
export const KERR_GEOMETRY_FRAGMENT = REFERENCE_BLACK_HOLE_FRAGMENT.replace(
  "#version 300 es", "#version 300 es\n#define KERR_GEOMETRY_PASS 1",
);




