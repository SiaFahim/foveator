export const FULLSCREEN_VERT = `#version 300 es
precision highp float;

const vec2 POS[3] = vec2[3](
  vec2(-1.0, -1.0),
  vec2( 3.0, -1.0),
  vec2(-1.0,  3.0)
);

out vec2 vUv;

void main() {
  vec2 p = POS[gl_VertexID];
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

/**
 * Separable 9-tap Gaussian filter in true linear light.
 * When uDecodeSrgb is true (pass from original source image), converts sRGB -> linear first.
 * When uEncodeSrgb is true (RGBA8 fallback without float FBO), encodes back to sRGB on store.
 */
export const GAUSSIAN_BLUR_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uSource;
uniform vec2 uTexelStep;
uniform int uDecodeSrgb;
uniform int uEncodeSrgb;

vec3 srgbToLinear(vec3 c) {
  vec3 lo = c / 12.92;
  vec3 hi = pow((c + 0.055) / 1.055, vec3(2.4));
  return mix(hi, lo, lessThanEqual(c, vec3(0.04045)));
}

vec3 linearToSrgb(vec3 c) {
  vec3 clamped = max(c, vec3(0.0));
  vec3 lo = clamped * 12.92;
  vec3 hi = 1.055 * pow(clamped, vec3(1.0 / 2.4)) - 0.055;
  return mix(hi, lo, lessThanEqual(clamped, vec3(0.0031308)));
}

vec3 fetchLinear(vec2 uv) {
  vec3 raw = texture(uSource, clamp(uv, vec2(0.0005), vec2(0.9995))).rgb;
  return uDecodeSrgb == 1 ? srgbToLinear(raw) : raw;
}

void main() {
  // Normalized 9-tap Gaussian weights (sigma ~ 2.0)
  const float W0 = 0.20416369;
  const float W1 = 0.18017382;
  const float W2 = 0.12383154;
  const float W3 = 0.06628225;
  const float W4 = 0.02763055;

  vec3 acc = fetchLinear(vUv) * W0;
  acc += (fetchLinear(vUv + uTexelStep * 1.0) + fetchLinear(vUv - uTexelStep * 1.0)) * W1;
  acc += (fetchLinear(vUv + uTexelStep * 2.0) + fetchLinear(vUv - uTexelStep * 2.0)) * W2;
  acc += (fetchLinear(vUv + uTexelStep * 3.0) + fetchLinear(vUv - uTexelStep * 3.0)) * W3;
  acc += (fetchLinear(vUv + uTexelStep * 4.0) + fetchLinear(vUv - uTexelStep * 4.0)) * W4;

  vec3 outRgb = uEncodeSrgb == 1 ? linearToSrgb(acc) : acc;
  fragColor = vec4(outRgb, 1.0);
}
`;

/**
 * GPU Ping-Pong Perceptual Scene Memory PDE:
 *   R = rememberedSpatial   [0..1]
 *   G = rememberedChroma    [0..1]
 *   B = consolidation       [0..1]  (grows on revisits & dwell; raises acuity ceiling & slows forgetting)
 *   A = dwellPhase          [0..1]  (tracks active presence vs away state to detect true revisits)
 */
export const MEMORY_UPDATE_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uPrevMemory;
uniform vec2 uGaze;
uniform float uAspect;
uniform float uFovDeg;
uniform float uE2Spatial;
uniform float uDt;
uniform float uGazeSpeed;
uniform float uInitialRecall;
uniform float uRevisitGain;
uniform float uHalfLife;
uniform float uInterference;
uniform int uMemoryEnabled;
uniform int uHasGaze;

void main() {
  if (uMemoryEnabled == 0) {
    fragColor = vec4(0.0);
    return;
  }

  vec4 prev = texture(uPrevMemory, vUv);
  float remSpatial = prev.r;
  float remChroma = prev.g;
  float consol = prev.b;
  float dwell = prev.a;

  float dt = clamp(uDt, 0.0, 0.1);
  if (dt <= 0.00001) {
    fragColor = prev;
    return;
  }

  vec2 delta = vUv - uGaze;
  delta.y /= max(uAspect, 0.001);
  float eccDeg = length(delta) * uFovDeg;

  float foveaWrite = 0.0;
  float chromaWrite = 0.0;
  if (uHasGaze == 1) {
    foveaWrite = 1.0 / (1.0 + pow(eccDeg / max(0.5, uE2Spatial * 2.35), 2.3));
    chromaWrite = 1.0 / (1.0 + pow(eccDeg / max(0.6, uE2Spatial * 2.8), 1.9));
  }

  float isAttended = smoothstep(0.28, 0.58, foveaWrite);

  // Detect distinct revisit vs sustained dwell
  if (isAttended > 0.2) {
    if (dwell < 0.35 && (remSpatial > 0.06 || consol > 0.04)) {
      float revisitImpulse =
        (1.0 - consol) *
        0.28 *
        uRevisitGain *
        (1.0 - dwell) *
        min(1.0, dt * 8.0) *
        isAttended;
      consol = min(1.0, consol + revisitImpulse);
    }
    float dwellGain = (1.0 - consol) * 0.045 * uRevisitGain * foveaWrite * dt;
    consol = min(1.0, consol + dwellGain);
    dwell = mix(dwell, 1.0, 1.0 - exp(-dt * 6.0));
  } else {
    dwell *= exp(-dt * 2.2);
  }

  // Consolidation progressively raises the remembered acuity ceiling from initialRecall -> ~0.985
  float spatialCeiling = mix(uInitialRecall, 0.985, pow(consol, 0.68));
  float chromaBase = min(0.92, uInitialRecall + 0.16);
  float chromaCeiling = mix(chromaBase, 0.99, pow(consol, 0.65));

  float targetSpatial = foveaWrite * spatialCeiling;
  float targetChroma = chromaWrite * chromaCeiling;

  float chargeSpatial = mix(remSpatial, targetSpatial, 1.0 - exp(-dt * 9.0));
  float chargeChroma = mix(remChroma, targetChroma, 1.0 - exp(-dt * 10.0));
  remSpatial = max(remSpatial, chargeSpatial);
  remChroma = max(remChroma, chargeChroma);

  // Exponential forgetting curve with consolidation protection & saccadic interference
  float unattended = 1.0 - isAttended;
  float baseRate = 0.69314718 / max(2.0, uHalfLife);
  float interferenceBoost = 1.0 + uInterference * clamp(uGazeSpeed * 1.4, 0.0, 2.2);
  float protection = 1.0 + 3.0 * consol;

  float spatialDecay = (baseRate * interferenceBoost / protection) * unattended;
  float chromaDecay = (baseRate * 0.82 * interferenceBoost / protection) * unattended;
  float consolDecay = (baseRate * 0.38 * interferenceBoost) * unattended;

  remSpatial *= exp(-spatialDecay * dt);
  remChroma *= exp(-chromaDecay * dt);
  consol *= exp(-consolDecay * dt);

  if (remSpatial < 0.002) remSpatial = 0.0;
  if (remChroma < 0.002) remChroma = 0.0;
  if (consol < 0.002) consol = 0.0;

  fragColor = vec4(remSpatial, remChroma, consol, dwell);
}
`;

/**
 * Biologically Grounded Human Retinal Composite Shader:
 * - Multi-scale 7-level Gaussian Pyramid continuous trilinear sampling
 * - Bouma's Law radial peripheral crowding/pooling (world-locked, zero swimming)
 * - Linear RGB <-> Hunt-Pointer-Estevez LMS Cone Excitation <-> Human Opponent Channels (A, L-M, S-(L+M))
 * - Asymmetric Red-Green (steep) vs Blue-Yellow (gradual) cone density attenuation
 * - Subtle Purkinje rod spectral luminance shift in far periphery
 * - Seamless Perceptual Scene Memory fusion + Analytical Lens Modes (Retina / Memory Map / Split / Original)
 */
export const RETINA_COMPOSITE_FRAG = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uPyramid0;
uniform sampler2D uPyramid1;
uniform sampler2D uPyramid2;
uniform sampler2D uPyramid3;
uniform sampler2D uPyramid4;
uniform sampler2D uPyramid5;
uniform sampler2D uPyramid6;
uniform sampler2D uMemoryTex;

uniform vec2 uGaze;
uniform float uAspect;
uniform vec2 uImageSize;
uniform int uPyramidIsLinear;

uniform float uFovDeg;
uniform float uE2Spatial;
uniform float uE2RedGreen;
uniform float uE2BlueYellow;
uniform float uBlurScale;
uniform float uConeLossStrength;
uniform float uRodPurkinjeShift;
uniform float uPeripheralCrowding;
uniform float uRetinalCurvature;

uniform int uMemoryEnabled;
uniform int uLensMode; // 0 = retina, 1 = memory-map, 2 = split, 3 = original
uniform float uSplitPos;

vec3 srgbToLinear(vec3 c) {
  vec3 lo = c / 12.92;
  vec3 hi = pow((c + 0.055) / 1.055, vec3(2.4));
  return mix(hi, lo, lessThanEqual(c, vec3(0.04045)));
}

vec3 linearToSrgb(vec3 c) {
  vec3 clamped = clamp(c, vec3(0.0), vec3(1.0));
  vec3 lo = clamped * 12.92;
  vec3 hi = 1.055 * pow(clamped, vec3(1.0 / 2.4)) - 0.055;
  return mix(hi, lo, lessThanEqual(clamped, vec3(0.0031308)));
}

vec3 sampleLevel(int level, vec2 uv) {
  vec2 cuv = clamp(uv, vec2(0.0005), vec2(0.9995));
  vec3 c;
  if (level <= 0) {
    c = srgbToLinear(texture(uPyramid0, cuv).rgb);
  } else {
    if (level == 1) c = texture(uPyramid1, cuv).rgb;
    else if (level == 2) c = texture(uPyramid2, cuv).rgb;
    else if (level == 3) c = texture(uPyramid3, cuv).rgb;
    else if (level == 4) c = texture(uPyramid4, cuv).rgb;
    else if (level == 5) c = texture(uPyramid5, cuv).rgb;
    else c = texture(uPyramid6, cuv).rgb;
    if (uPyramidIsLinear == 0) {
      c = srgbToLinear(c);
    }
  }
  return c;
}

vec3 samplePyramidContinuous(vec2 uv, float lod) {
  float clamped = clamp(lod, 0.0, 6.0);
  int l0 = int(floor(clamped));
  int l1 = min(6, l0 + 1);
  float f = fract(clamped);
  // Smooth cubic hermite interpolation between adjacent Gaussian octaves
  float sf = f * f * (3.0 - 2.0 * f);
  return mix(sampleLevel(l0, uv), sampleLevel(l1, uv), sf);
}

// Deterministic world-locked hash for subtle static peripheral crowding (zero temporal flicker)
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

// Hunt-Pointer-Estevez D65-normalized linear sRGB -> LMS cone excitations (explicit row dot products)
vec3 linearRgbToLms(vec3 rgb) {
  float l = dot(rgb, vec3(0.31399022, 0.63951294, 0.04649755));
  float m = dot(rgb, vec3(0.15537241, 0.75789446, 0.08670142));
  float s = dot(rgb, vec3(0.01775239, 0.10944209, 0.87256922));
  return vec3(l, m, s);
}

// Exact inverse LMS -> linear sRGB (D65 white maps (1,1,1) -> (1,1,1))
vec3 lmsToLinearRgb(vec3 lms) {
  float r = dot(lms, vec3( 5.47221206, -4.64196010,  0.16963708));
  float g = dot(lms, vec3(-1.12524190,  2.29317094, -0.16789520));
  float b = dot(lms, vec3( 0.02980165, -0.19318073,  1.16364789));
  return vec3(r, g, b);
}

vec3 renderRetina(
  vec2 uv,
  vec2 deltaIso,
  float eccDeg,
  float liveQuality,
  vec4 mem
) {
  float effSpatialQuality = uMemoryEnabled == 1 ? max(liveQuality, mem.r) : liveQuality;
  float effLod = (1.0 - effSpatialQuality) * 6.0;

  // Opponent cone eccentricity gains
  float strength = clamp(uConeLossStrength, 0.0, 1.5);
  float rawRg = 1.0 / (1.0 + pow(eccDeg / max(0.4, uE2RedGreen), 1.55));
  float rawBy = 1.0 / (1.0 + pow(eccDeg / max(0.6, uE2BlueYellow), 1.35));
  float liveRg = clamp(1.0 - (1.0 - rawRg) * strength, 0.0, 1.0);
  float liveBy = clamp(1.0 - (1.0 - rawBy) * strength, 0.0, 1.0);

  float effRg = uMemoryEnabled == 1 ? max(liveRg, mem.g * 0.96) : liveRg;
  float effBy = uMemoryEnabled == 1 ? max(liveBy, mem.g * 0.99) : liveBy;

  // Spatial sampling with Bouma-law radial peripheral crowding
  vec3 spatialRgb = samplePyramidContinuous(uv, effLod);
  if (uPeripheralCrowding > 0.005 && effLod > 0.8) {
    float crowdFactor = smoothstep(0.8, 4.8, effLod) * uPeripheralCrowding;
    vec2 radialDir = length(deltaIso) > 0.0001 ? normalize(deltaIso) : vec2(1.0, 0.0);
    // Map back from isotropic space to UV space
    vec2 radialUv = vec2(radialDir.x, radialDir.y * uAspect);
    vec2 tangUv = vec2(-radialDir.y, radialDir.x * uAspect);

    // World-locked deterministic pooling phase at coarse receptive-field grid
    vec2 rfCell = floor(uv * uImageSize / exp2(max(1.0, effLod)));
    float n1 = (hash12(rfCell) - 0.5) * 2.0;
    float n2 = (hash12(rfCell + 19.37) - 0.5) * 2.0;

    float radialSpan = (0.0022 + 0.0038 * crowdFactor) * (effLod / 6.0);
    vec2 offA = radialUv * (radialSpan * (1.0 + 0.35 * n1)) + tangUv * (radialSpan * 0.32 * n2);
    vec2 offB = -radialUv * (radialSpan * (0.9 - 0.30 * n1)) - tangUv * (radialSpan * 0.28 * n2);

    vec3 tapA = samplePyramidContinuous(uv + offA, min(6.0, effLod + 0.35));
    vec3 tapB = samplePyramidContinuous(uv + offB, min(6.0, effLod + 0.35));
    vec3 pooled = spatialRgb * 0.52 + (tapA + tapB) * 0.24;
    spatialRgb = mix(spatialRgb, pooled, crowdFactor * 0.65);
  }

  // Chromatic pathway has lower spatial resolution than luminance pathway
  float avgChroma = 0.5 * (effRg + effBy);
  float chromaLod = clamp(effLod + 0.85 * (1.0 - avgChroma), 0.0, 6.0);
  vec3 chromaRgb = samplePyramidContinuous(uv, chromaLod);

  vec3 lmsLum = linearRgbToLms(spatialRgb);
  vec3 lmsChr = linearRgbToLms(chromaRgb);

  // Photopic luminance Y = 0.6667*L + 0.3333*M (D65 normalized so (1,1,1) -> Y = 1.0)
  float yCone = 0.6666667 * lmsLum.x + 0.3333333 * lmsLum.y;
  // Scotopic rod luminance V'(lambda) peaks ~498nm (cyan-green), white-balanced for neutral grays
  float yRod = 0.14 * lmsLum.x + 0.66 * lmsLum.y + 0.20 * lmsLum.z;

  float rodBlend = smoothstep(5.0, 28.0, eccDeg) * (1.0 - (uMemoryEnabled == 1 ? mem.g : 0.0)) * uRodPurkinjeShift * 0.42;
  float yFinal = mix(yCone, yRod, rodBlend);

  // Opponent chromaticity differences relative to luminance
  float rg = (lmsChr.x - lmsChr.y) * effRg;
  float lmAvg = 0.5 * (lmsChr.x + lmsChr.y);
  float by = (lmsChr.z - lmAvg) * effBy;

  // Invert (yFinal = 2/3 L + 1/3 M, rg = L - M, by = S - 0.5(L+M))
  // => L = yFinal + 1/3 rg, M = yFinal - 2/3 rg, S = 0.5(L+M) + by
  float lOut = yFinal + 0.3333333 * rg;
  float mOut = yFinal - 0.6666667 * rg;
  float sOut = 0.5 * (lOut + mOut) + by;

  vec3 outLinear = lmsToLinearRgb(vec3(lOut, mOut, sOut));
  // Preserve subtle dark-room perceptual luminance floor without clipping negative out-of-gamut excursions
  outLinear = max(outLinear, vec3(0.0));
  return linearToSrgb(outLinear);
}

vec3 renderMemoryMap(vec2 uv, float eccDeg, float liveQuality, vec4 mem) {
  // Subtle monochrome architectural underlay of the scene
  vec3 baseLin = sampleLevel(0, uv);
  float lum = dot(baseLin, vec3(0.2126, 0.7152, 0.0722));
  vec3 underlay = vec3(linearToSrgb(vec3(lum)).r * 0.34);

  float liveRing = smoothstep(0.0, 1.0, liveQuality);
  float memVal = uMemoryEnabled == 1 ? mem.r : 0.0;
  float consolVal = uMemoryEnabled == 1 ? mem.b : 0.0;

  // Calibrated scientific heat palette:
  // Deep slate -> Cool cyan (first-glance memory) -> Warm optical amber (consolidated revisits / live fovea)
  vec3 col = underlay;
  vec3 memTint = mix(vec3(0.16, 0.58, 0.78), vec3(0.95, 0.68, 0.24), pow(consolVal, 0.7));
  col = mix(col, memTint, clamp(memVal * 0.82, 0.0, 0.85));

  // Live fovea highlight
  vec3 foveaTint = vec3(0.98, 0.74, 0.32);
  col = mix(col, foveaTint, smoothstep(0.55, 0.98, liveRing) * 0.55);

  // Subtle topographic iso-acuity contour lines for scientific lab aesthetic
  float eff = max(liveQuality, memVal);
  float iso = abs(fract(eff * 6.0) - 0.5);
  float line = 1.0 - smoothstep(0.0, 0.045, iso);
  col += vec3(0.92, 0.94, 0.98) * line * 0.14 * smoothstep(0.08, 0.25, eff);

  // Eccentricity reference rings at 2°, 5°, 10°
  float r2 = 1.0 - smoothstep(0.0, 0.14, abs(eccDeg - 2.5));
  float r5 = 1.0 - smoothstep(0.0, 0.16, abs(eccDeg - 5.0));
  float r10 = 1.0 - smoothstep(0.0, 0.18, abs(eccDeg - 10.0));
  col += vec3(0.94, 0.66, 0.24) * (r2 * 0.55 + r5 * 0.28 + r10 * 0.16);

  return clamp(col, 0.0, 1.0);
}

// Signed fovea-centered spherical retinal geometry inverse projection:
//   signedCurvature > 0 : Concave Dome (curves AROUND observer POV — corners flare forward)
//   signedCurvature < 0 : Retinal / V1 Map (flattened retinal projection — fovea magnified, periphery compressed)
vec2 warpRetinalDome(vec2 screenUv, vec2 gazeUv, float aspect, float signedCurv, out float radialIso) {
  vec2 deltaIso = screenUv - gazeUv;
  deltaIso.y /= max(aspect, 0.001);
  radialIso = length(deltaIso);
  float c = abs(signedCurv);
  if (c <= 0.0005 || radialIso <= 0.00001) {
    return screenUv;
  }
  float scale;
  if (signedCurv > 0.0) {
    float k = 2.85 * c;
    float zoomOut = 1.0 + 0.48 * c;
    float rSrc = (asinh(k * radialIso) / k) * zoomOut;
    scale = rSrc / radialIso;
  } else {
    float r2 = radialIso * radialIso;
    scale = 1.0 + 0.68 * c * r2 + 0.36 * c * r2 * r2;
  }
  return vec2(gazeUv.x + deltaIso.x * scale, gazeUv.y + deltaIso.y * scale * aspect);
}

void main() {
  // Pure Original mode (always flat ground truth)
  if (uLensMode == 3) {
    fragColor = vec4(texture(uPyramid0, vUv).rgb, 1.0);
    return;
  }

  // Split mode: left side remains flat uncompressed planar screen for direct geometric comparison
  if (uLensMode == 2 && vUv.x < uSplitPos) {
    fragColor = vec4(texture(uPyramid0, vUv).rgb, 1.0);
    return;
  }

  float signedCurv = clamp(uRetinalCurvature, -1.0, 1.0);
  float curv = abs(signedCurv);
  float screenRadialIso = 0.0;
  vec2 sampleUv = warpRetinalDome(vUv, uGaze, uAspect, signedCurv, screenRadialIso);

  // Compute smooth anti-aliased boundary of the curved retinal surface in UV space
  vec2 fw = max(fwidth(sampleUv), vec2(0.0005));
  vec2 edgeDist = min(sampleUv, 1.0 - sampleUv);
  vec2 edgePx = edgeDist / fw;
  float minEdgePx = min(edgePx.x, edgePx.y);
  float insideMask = curv > 0.001 ? smoothstep(-0.75, 0.85, minEdgePx) : 1.0;

  // Deep matte obsidian void outside the curved retinal screen boundary
  const vec3 VOID_BG = vec3(0.0275, 0.0314, 0.0392); // #07080A

  if (insideMask <= 0.001) {
    // Subtle outer optical bezel highlight right outside the curved edge
    float outerRim = smoothstep(-2.4, -0.5, minEdgePx) * smoothstep(0.4, -0.8, minEdgePx);
    vec3 voidCol = VOID_BG + vec3(0.14, 0.15, 0.18) * outerRim * curv;
    if (uLensMode == 2) {
      float pxDist = abs(vUv.x - uSplitPos) * uImageSize.x;
      if (pxDist < 1.25) {
        voidCol = mix(voidCol, vec3(0.94, 0.66, 0.24), 0.85);
      }
    }
    fragColor = vec4(voidCol, 1.0);
    return;
  }

  // Eccentricity along the curved retinal arc from the live foveal apex
  vec2 deltaIso = sampleUv - uGaze;
  deltaIso.y /= max(uAspect, 0.001);
  // On the curved hemisphere, arc eccentricity smoothly compresses at extreme tangent angles
  float rawEccDeg = length(deltaIso) * uFovDeg;
  float screenEccDeg = screenRadialIso * uFovDeg;
  float eccDeg = mix(rawEccDeg, screenEccDeg, curv * 0.55);

  float liveLod = clamp(log2(1.0 + pow(eccDeg / max(0.25, uE2Spatial), 1.18) * max(0.1, uBlurScale) * 1.6), 0.0, 6.0);
  float liveQuality = clamp(1.0 - liveLod / 6.0, 0.0, 1.0);
  vec4 mem = texture(uMemoryTex, clamp(sampleUv, vec2(0.0005), vec2(0.9995)));

  vec3 outColor;
  if (uLensMode == 1) {
    outColor = renderMemoryMap(sampleUv, eccDeg, liveQuality, mem);
    // Subtle curved spherical coordinate grid lines in Memory Map mode when curved
    if (curv > 0.02) {
      vec2 grid = abs(fract(sampleUv * vec2(12.0, 7.0)) - 0.5);
      float gLine = 1.0 - smoothstep(0.0, 0.032, min(grid.x, grid.y));
      outColor += vec3(0.55, 0.72, 0.88) * gLine * 0.14 * curv;
    }
  } else {
    outColor = renderRetina(sampleUv, deltaIso, eccDeg, liveQuality, mem);
  }

  // Mode-matched optical depth cue + machined bezel rim along the curved viewport border
  if (curv > 0.001) {
    if (signedCurv > 0.0) {
      // Concave cup: gentle luminous wrap toward flared outer edges vs recessed center
      float concaveDepth = 0.94 + 0.08 * smoothstep(0.15, 0.85, screenRadialIso);
      outColor *= mix(1.0, concaveDepth, curv);
    } else {
      // Retinal / V1 projection: subtle peripheral Stiles-Crawford directional falloff
      float domeShade = 1.0 - 0.16 * curv * smoothstep(0.16, 0.92, screenRadialIso);
      outColor *= domeShade;
    }

    // Fine 1.3px machined optical glass rim along the curved viewport border
    float bezelLine = (1.0 - smoothstep(0.0, 1.45, abs(minEdgePx - 0.6))) * curv;
    float foveaProximity = 1.0 - smoothstep(0.08, 0.45, screenRadialIso);
    vec3 rimTint = mix(vec3(0.42, 0.46, 0.54), vec3(0.94, 0.68, 0.28), foveaProximity * 0.65);
    outColor = mix(outColor, rimTint, bezelLine * 0.52);

    // Composite cleanly over matte obsidian void along anti-aliased curve edge
    outColor = mix(VOID_BG, outColor, insideMask);
  }

  if (uLensMode == 2) {
    // Crisp 1px optical divider seam
    float pxDist = abs(vUv.x - uSplitPos) * uImageSize.x;
    if (pxDist < 1.25) {
      outColor = mix(outColor, vec3(0.94, 0.66, 0.24), 0.85);
    }
  }

  fragColor = vec4(outColor, 1.0);
}
`;
