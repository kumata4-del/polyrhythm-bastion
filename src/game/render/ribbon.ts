import * as THREE from 'three';
import { COLORS } from '../config';

/**
 * Volumetric crossed-ribbon: two perpendicular strips along a curve, shaded
 * with a soft gaussian profile. Replaces 1px WebGL lines for arcs and beams.
 */
export interface Ribbon {
  mesh: THREE.Mesh;
  geo: THREE.BufferGeometry;
  positions: Float32Array;
  uniforms: {
    uColor: { value: THREE.Color };
    uOpacity: { value: number };
    uTaperEnds: { value: number };
  };
  segments: number;
}

const RIBBON_VERT = /* glsl */ `
attribute float aT;
attribute float aSide;
varying float vT;
varying float vSide;
void main() {
  vT = aT;
  vSide = aSide;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const RIBBON_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;
uniform float uTaperEnds;
varying float vT;
varying float vSide;
void main() {
  float core = exp(-vSide * vSide * 10.0);
  float glow = exp(-vSide * vSide * 2.8) * 0.55;
  float endMask = mix(1.0, sin(clamp(vT, 0.0, 1.0) * 3.14159265), uTaperEnds);
  float alpha = (core + glow) * pow(max(0.0, endMask), 0.55) * uOpacity;
  if (alpha < 0.004) discard;
  vec3 col = mix(uColor, vec3(1.0, 0.98, 0.92), core * 0.14);
  // The two crossed planes add up: capped so a beam keeps its orbit's colour instead of clipping to white.
  gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.5));
}`;

export function buildCrossedStripIndex(segments: number): {
  aT: Float32Array;
  aSide: Float32Array;
  indices: Uint16Array;
  totalVerts: number;
} {
  const vertsPerPlane = (segments + 1) * 2;
  const totalVerts = vertsPerPlane * 2;
  const indices = new Uint16Array(segments * 6 * 2);
  const aT = new Float32Array(totalVerts);
  const aSide = new Float32Array(totalVerts);
  let vOff = 0;
  let iOff = 0;
  for (let plane = 0; plane < 2; plane++) {
    const baseV = vOff;
    for (let s = 0; s <= segments; s++) {
      const t = s / segments;
      aT[vOff] = t;
      aSide[vOff++] = -1;
      aT[vOff] = t;
      aSide[vOff++] = 1;
    }
    for (let seg = 0; seg < segments; seg++) {
      const r0 = baseV + seg * 2;
      const r1 = r0 + 2;
      indices[iOff++] = r0;
      indices[iOff++] = r1;
      indices[iOff++] = r0 + 1;
      indices[iOff++] = r0 + 1;
      indices[iOff++] = r1;
      indices[iOff++] = r1 + 1;
    }
  }
  return { aT, aSide, indices, totalVerts };
}

export function createRibbon(segments: number, colorHex: number = COLORS.coincidence, taperEnds = true): Ribbon {
  const { aT, aSide, indices, totalVerts } = buildCrossedStripIndex(segments);
  const positions = new Float32Array(totalVerts * 3);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aT', new THREE.BufferAttribute(aT, 1));
  geo.setAttribute('aSide', new THREE.BufferAttribute(aSide, 1));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));

  const uniforms = {
    uColor: { value: new THREE.Color(colorHex) },
    uOpacity: { value: 0 },
    uTaperEnds: { value: taperEnds ? 1 : 0 },
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    vertexShader: RIBBON_VERT,
    fragmentShader: RIBBON_FRAG,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.visible = false;
  mesh.frustumCulled = false;
  return { mesh, geo, positions, uniforms, segments };
}

interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

/**
 * Lay the ribbon along a quadratic Bezier. `jitter` > 0 displaces each sample
 * sideways by a random amount (tapered to zero at both ends) for a lightning
 * look; call again to re-roll the bolt.
 */
export function setRibbonBezier(
  ribbon: Ribbon,
  p0: Vec3Like,
  ctrl: Vec3Like,
  p2: Vec3Like,
  halfWidth: number,
  jitter = 0,
): void {
  const segs = ribbon.segments;
  const pos = ribbon.positions;
  const vertsPerPlane = (segs + 1) * 2;

  for (let s = 0; s <= segs; s++) {
    const t = s / segs;
    const inv = 1 - t;
    const w0 = inv * inv;
    const w1 = 2 * inv * t;
    const w2 = t * t;

    let px = w0 * p0.x + w1 * ctrl.x + w2 * p2.x;
    let py = w0 * p0.y + w1 * ctrl.y + w2 * p2.y;
    let pz = w0 * p0.z + w1 * ctrl.z + w2 * p2.z;

    let tx = 2 * inv * (ctrl.x - p0.x) + 2 * t * (p2.x - ctrl.x);
    let ty = 2 * inv * (ctrl.y - p0.y) + 2 * t * (p2.y - ctrl.y);
    let tz = 2 * inv * (ctrl.z - p0.z) + 2 * t * (p2.z - ctrl.z);
    const tLen = Math.sqrt(tx * tx + ty * ty + tz * tz) || 1;
    tx /= tLen;
    ty /= tLen;
    tz /= tLen;

    // Orthonormal basis (side1, side2) perpendicular to the tangent.
    let ux = 0;
    let uy = 1;
    const uz = 0;
    if (Math.abs(ty) > 0.92) {
      ux = 1;
      uy = 0;
    }
    let s1x = ty * uz - tz * uy;
    let s1y = tz * ux - tx * uz;
    let s1z = tx * uy - ty * ux;
    const s1Len = Math.sqrt(s1x * s1x + s1y * s1y + s1z * s1z) || 1;
    s1x /= s1Len;
    s1y /= s1Len;
    s1z /= s1Len;

    const s2x = ty * s1z - tz * s1y;
    const s2y = tz * s1x - tx * s1z;
    const s2z = tx * s1y - ty * s1x;

    const envelope = Math.sin(t * Math.PI);
    if (jitter > 0) {
      const j1 = (Math.random() * 2 - 1) * jitter * envelope;
      const j2 = (Math.random() * 2 - 1) * jitter * envelope;
      px += s1x * j1 + s2x * j2;
      py += s1y * j1 + s2y * j2;
      pz += s1z * j1 + s2z * j2;
    }

    const w = halfWidth * (0.45 + 0.55 * envelope);

    const idx0 = s * 2 * 3;
    pos[idx0] = px - s1x * w;
    pos[idx0 + 1] = py - s1y * w;
    pos[idx0 + 2] = pz - s1z * w;
    pos[idx0 + 3] = px + s1x * w;
    pos[idx0 + 4] = py + s1y * w;
    pos[idx0 + 5] = pz + s1z * w;

    const idx1 = (vertsPerPlane + s * 2) * 3;
    pos[idx1] = px - s2x * w;
    pos[idx1 + 1] = py - s2y * w;
    pos[idx1 + 2] = pz - s2z * w;
    pos[idx1 + 3] = px + s2x * w;
    pos[idx1 + 4] = py + s2y * w;
    pos[idx1 + 5] = pz + s2z * w;
  }

  ribbon.geo.attributes.position.needsUpdate = true;
}

/**
 * Lay the ribbon along a polyline of `ribbon.segments + 1` points (flat xyz,
 * point 0 = head). The strip is widest at the head and thins toward the tail.
 */
export function setRibbonTrail(ribbon: Ribbon, pts: Float32Array, halfWidth: number): void {
  const segs = ribbon.segments;
  const pos = ribbon.positions;
  const vertsPerPlane = (segs + 1) * 2;

  for (let s = 0; s <= segs; s++) {
    const a = Math.max(0, s - 1) * 3;
    const b = Math.min(segs, s + 1) * 3;
    let tx = pts[b] - pts[a];
    let ty = pts[b + 1] - pts[a + 1];
    let tz = pts[b + 2] - pts[a + 2];
    const tLen = Math.sqrt(tx * tx + ty * ty + tz * tz);
    if (tLen < 1e-6) {
      tx = 1;
      ty = 0;
      tz = 0;
    } else {
      tx /= tLen;
      ty /= tLen;
      tz /= tLen;
    }

    let ux = 0;
    let uy = 1;
    if (Math.abs(ty) > 0.92) {
      ux = 1;
      uy = 0;
    }
    let s1x = -tz * uy;
    let s1y = tz * ux;
    let s1z = tx * uy - ty * ux;
    const s1Len = Math.sqrt(s1x * s1x + s1y * s1y + s1z * s1z) || 1;
    s1x /= s1Len;
    s1y /= s1Len;
    s1z /= s1Len;
    const s2x = ty * s1z - tz * s1y;
    const s2y = tz * s1x - tx * s1z;
    const s2z = tx * s1y - ty * s1x;

    const w = halfWidth * (1 - 0.82 * (s / segs));
    const px = pts[s * 3];
    const py = pts[s * 3 + 1];
    const pz = pts[s * 3 + 2];

    const idx0 = s * 2 * 3;
    pos[idx0] = px - s1x * w;
    pos[idx0 + 1] = py - s1y * w;
    pos[idx0 + 2] = pz - s1z * w;
    pos[idx0 + 3] = px + s1x * w;
    pos[idx0 + 4] = py + s1y * w;
    pos[idx0 + 5] = pz + s1z * w;

    const idx1 = (vertsPerPlane + s * 2) * 3;
    pos[idx1] = px - s2x * w;
    pos[idx1 + 1] = py - s2y * w;
    pos[idx1 + 2] = pz - s2z * w;
    pos[idx1 + 3] = px + s2x * w;
    pos[idx1 + 4] = py + s2y * w;
    pos[idx1 + 5] = pz + s2z * w;
  }

  ribbon.geo.attributes.position.needsUpdate = true;
}

/** Procedural soft radial glow sprite texture. */
export function createGlowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const half = size * 0.5;
    const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
    grad.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
    grad.addColorStop(0.16, 'rgba(255, 255, 255, 0.80)');
    grad.addColorStop(0.38, 'rgba(255, 255, 255, 0.28)');
    grad.addColorStop(0.68, 'rgba(255, 255, 255, 0.05)');
    grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

export function disposeTree(obj: THREE.Object3D, keep?: ReadonlySet<THREE.BufferGeometry>): void {
  obj.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (mesh.geometry && !(keep && keep.has(mesh.geometry))) mesh.geometry.dispose();
    const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
    else if (mat) mat.dispose();
  });
}
