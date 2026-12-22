// Kerr null-geodesic equations follow Pu, Yun, Younsi & Yoon's public Odyssey GPU tracer.
// Camera initialization follows James, von Tunzelmann, Franklin & Thorne (2015),
// Appendix A.1: one camera event, a FIDO tetrad and a varying camera-local sky direction.
// Application interaction and WebGL lifecycle stay in blackHoleRenderer.ts.
export const REFERENCE_BLACK_HOLE_VERTEX = `#version 300 es
in vec2 a_position;
out vec2 v_uv;

void main() {
  v_uv = a_position * 0.5 + 0.5;
  gl_Position = vec4(a_position, 0.0, 1.0);
}`;

export const KERR_SOLVER = String.raw`void kerrDerivatives(
  float r,
  float theta,
  float pr,
  float ptheta,
  float L,
  float kappa,
  out float dr,
  out float dtheta,
  out float dphi,
  out float dpr,
  out float dptheta
) {
  float r2 = r * r;
  float twoR = 2.0 * r;
  float safeSin = max(abs(sin(theta)), 1e-4);
  float cosTheta = cos(theta);
  float sin2 = safeSin * safeSin;
  float sigma = r2 + KERR_A2 * cosTheta * cosTheta;
  float delta = max(r2 - twoR + KERR_A2, 1e-5);
  float sigmaDelta = sigma * delta;

  dr = -pr * delta / sigma;
  dtheta = -ptheta / sigma;
  dphi = -(twoR * KERR_A + (sigma - twoR) * L / sin2) / sigmaDelta;
  dpr = -(
    (((r - 1.0) * (-kappa) + twoR * (r2 + KERR_A2) - 2.0 * KERR_A * L) / sigmaDelta)
    - 2.0 * pr * pr * (r - 1.0) / sigma
  );
  dptheta = -safeSin * cosTheta * (L * L / (sin2 * sin2) - KERR_A2) / sigma;
}

void projectKerrMomenta(
  float r,
  float theta,
  float L,
  float kappa,
  inout float pr,
  inout float ptheta
) {
  float safeSin = max(abs(sin(theta)), 1e-4);
  float sin2 = safeSin * safeSin;
  float prSign = pr < 0.0 ? -1.0 : 1.0;
  float pthetaSign = ptheta < 0.0 ? -1.0 : 1.0;
  float thetaPotential = max(kappa - KERR_A2 * sin2 - L * L / sin2, 0.0);
  ptheta = pthetaSign * sqrt(thetaPotential);
  float r2 = r * r;
  float delta = max(r2 - 2.0 * r + KERR_A2, 1e-5);
  float radialPotential = (r2 + KERR_A2) * (r2 + KERR_A2)
    - 4.0 * KERR_A * r * L + KERR_A2 * L * L - delta * kappa;
  pr = prSign * sqrt(max(radialPotential, 0.0)) / delta;
}

void normalizePolarStage(inout float theta, inout float ptheta) {
  if (theta < 0.0) { theta = -theta; ptheta = -ptheta; }
  if (theta > PI) { theta = 2.0 * PI - theta; ptheta = -ptheta; }
}

void normalizePolarState(inout float theta, inout float phi, inout float ptheta) {
  if (theta < 0.0) { theta = -theta; phi += PI; ptheta = -ptheta; }
  if (theta > PI) { theta = 2.0 * PI - theta; phi += PI; ptheta = -ptheta; }
}

void kerrPackedDerivatives(vec4 state, float ptheta, float L, float kappa, out vec4 derivative, out float dptheta) {
  float dr; float dtheta; float dphi; float dpr;
  kerrDerivatives(state.x, state.y, state.w, ptheta, L, kappa, dr, dtheta, dphi, dpr, dptheta);
  derivative = vec4(dr, dtheta, dphi, dpr);
}

void normalizePackedStage(inout vec4 state, inout float ptheta) {
  float theta = state.y;
  normalizePolarStage(theta, ptheta);
  state.y = theta;
}

void rkckKerrTrial(vec4 state, float ptheta, float L, float kappa, float h, out vec4 stateOut, out float pthetaOut, out vec4 stateError, out float pthetaError) {
  vec4 k1; float q1; kerrPackedDerivatives(state, ptheta, L, kappa, k1, q1);
  vec4 s2 = state + h * (0.2 * k1); float p2 = ptheta + h * (0.2 * q1); normalizePackedStage(s2, p2);
  vec4 k2; float q2; kerrPackedDerivatives(s2, p2, L, kappa, k2, q2);
  vec4 s3 = state + h * (0.075 * k1 + 0.225 * k2); float p3 = ptheta + h * (0.075 * q1 + 0.225 * q2); normalizePackedStage(s3, p3);
  vec4 k3; float q3; kerrPackedDerivatives(s3, p3, L, kappa, k3, q3);
  vec4 s4 = state + h * (0.3 * k1 - 0.9 * k2 + 1.2 * k3); float p4 = ptheta + h * (0.3 * q1 - 0.9 * q2 + 1.2 * q3); normalizePackedStage(s4, p4);
  vec4 k4; float q4; kerrPackedDerivatives(s4, p4, L, kappa, k4, q4);
  vec4 s5 = state + h * (-0.2037037037 * k1 + 2.5 * k2 - 2.5925925926 * k3 + 1.2962962963 * k4);
  float p5 = ptheta + h * (-0.2037037037 * q1 + 2.5 * q2 - 2.5925925926 * q3 + 1.2962962963 * q4); normalizePackedStage(s5, p5);
  vec4 k5; float q5; kerrPackedDerivatives(s5, p5, L, kappa, k5, q5);
  vec4 s6 = state + h * (0.0294958044 * k1 + 0.3417968750 * k2 + 0.0415943287 * k3 + 0.4003454138 * k4 + 0.0617675781 * k5);
  float p6 = ptheta + h * (0.0294958044 * q1 + 0.3417968750 * q2 + 0.0415943287 * q3 + 0.4003454138 * q4 + 0.0617675781 * q5); normalizePackedStage(s6, p6);
  vec4 k6; float q6; kerrPackedDerivatives(s6, p6, L, kappa, k6, q6);
  stateOut = state + h * (0.0978835979 * k1 + 0.4025764895 * k3 + 0.2104377104 * k4 + 0.2891022021 * k6);
  pthetaOut = ptheta + h * (0.0978835979 * q1 + 0.4025764895 * q3 + 0.2104377104 * q4 + 0.2891022021 * q6);
  vec4 fourthOrder = state + h * (0.1021773727 * k1 + 0.3839079034 * k3 + 0.2445927373 * k4 + 0.0193219866 * k5 + 0.25 * k6);
  float fourthPtheta = ptheta + h * (0.1021773727 * q1 + 0.3839079034 * q3 + 0.2445927373 * q4 + 0.0193219866 * q5 + 0.25 * q6);
  stateError = stateOut - fourthOrder;
  pthetaError = pthetaOut - fourthPtheta;
}

float kerrErrorRatio(vec4 state, float ptheta, vec4 derivative, float dptheta, float h, vec4 stateError, float pthetaError) {
  vec4 scale = abs(state) + abs(derivative * h) + vec4(1e-3, 1e-4, 1e-3, 1e-3);
  vec4 scaledError = abs(stateError) / scale;
  float pthetaScale = abs(ptheta) + abs(dptheta * h) + 1e-3;
  float worst = max(max(scaledError.x, scaledError.y), max(scaledError.z, scaledError.w));
  worst = max(worst, abs(pthetaError) / pthetaScale);
  return worst / KERR_ERROR_TOL;
}

void initDngrCameraRay(float cameraRight, float cameraUp, out float r, out float theta, out float phi, out float pr, out float ptheta, out float L, out float kappa) {
  r = OBSERVER_R; theta = OBSERVER_THETA; phi = 0.0;
  vec3 localSky = normalize(vec3(1.0, cameraUp, -cameraRight));
  float nFidoRadial = localSky.x; float nFidoTheta = localSky.y; float nFidoPhi = localSky.z;
  float safeSin = max(abs(sin(theta)), 1e-5); float cosTheta = cos(theta); float sin2 = safeSin * safeSin; float r2 = r * r;
  float rho = sqrt(r2 + KERR_A2 * cosTheta * cosTheta); float delta = max(r2 - 2.0 * r + KERR_A2, 1e-5); float sqrtDelta = sqrt(delta);
  float sigmaMetric = sqrt((r2 + KERR_A2) * (r2 + KERR_A2) - KERR_A2 * delta * sin2);
  float lapse = rho * sqrtDelta / sigmaMetric; float omega = 2.0 * KERR_A * r / (sigmaMetric * sigmaMetric); float varpi = sigmaMetric * safeSin / rho;
  float cameraEnergy = 1.0 / (lapse + omega * varpi * nFidoPhi);
  pr = cameraEnergy * (rho / sqrtDelta) * nFidoRadial; ptheta = cameraEnergy * rho * nFidoTheta; L = cameraEnergy * varpi * nFidoPhi;
  kappa = ptheta * ptheta + KERR_A2 * sin2 + L * L / sin2;
}

`;

export const REFERENCE_BLACK_HOLE_INFO = {
  model: "interstellar-gargantua-kerr-geodesic",
  integrationSteps: 320,
  tracePadding: 3,
  starGain: 0,
  sceneInput: "svg-gpu-texture",
  alphaMode: "reference-webgl-straight-alpha",
  reference: "https://github.com/s0xDk/ghostty-blackhole",
  styleReference: "https://arxiv.org/abs/1502.03808",
  physicsReference: "https://github.com/hungyipu/Odyssey",
  cameraReference: "DNGR Appendix A.1 fixed-event FIDO local sky",
  cameraVerticalFovDeg: 32,
  webglReference: "https://ebruneton.github.io/black_hole_shader/",
} as const;