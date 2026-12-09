import * as THREE from 'three';
import { COLORS, MAX_NOISE_SHOTS } from '../config';

/**
 * Noise bolts: what a Spire or a boss throws at the heart.
 *
 * Purely a view: the game owns where a bolt is and tells this class every frame
 * (`begin`, one `push` per bolt in flight, `end`). One instanced quad per bolt,
 * laid along its heading in view space, so every bolt is a single draw call.
 *
 * A bolt must never be mistaken for an orb: an orb is a soft round light in an
 * orbit's colour, a bolt is a hard crimson kite with a sharp outline. Normal
 * blending, so it stays red over the blue of the sky and never adds up to white.
 */
export class NoiseShots {
  readonly mesh: THREE.Mesh;

  private readonly geo = new THREE.InstancedBufferGeometry();
  private readonly aPos = new Float32Array(MAX_NOISE_SHOTS * 3);
  private readonly aDir = new Float32Array(MAX_NOISE_SHOTS * 2);
  /** x = radius, y = alpha */
  private readonly aShape = new Float32Array(MAX_NOISE_SHOTS * 2);
  private count = 0;

  constructor() {
    const g = this.geo;
    // x: -1 at the tail, 1 at the point. y: across.
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    const attr = (name: string, array: Float32Array, size: number): void => {
      const a = new THREE.InstancedBufferAttribute(array, size);
      a.setUsage(THREE.DynamicDrawUsage);
      g.setAttribute(name, a);
    };
    attr('aPos', this.aPos, 3);
    attr('aDir', this.aDir, 2);
    attr('aShape', this.aShape, 2);
    g.instanceCount = 0;

    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uEdge: { value: new THREE.Color(COLORS.noise) },
        uHot: { value: new THREE.Color(COLORS.noiseHot) },
        uBody: { value: new THREE.Color(0x3a0610) },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        attribute vec3 aPos;
        attribute vec2 aDir;
        attribute vec2 aShape;
        varying vec2 vLocal;
        varying float vAlpha;
        void main() {
          vec4 c = viewMatrix * vec4(aPos, 1.0);
          vec4 h = viewMatrix * vec4(aPos + vec3(aDir.x, 0.0, aDir.y) * aShape.x * 3.0, 1.0);
          vec2 d = h.xy - c.xy;
          float len = length(d);
          vec2 dir = len > 1e-4 ? d / len : vec2(1.0, 0.0);
          vec2 nrm = vec2(-dir.y, dir.x);
          // Never thinner than it is wide: one flying straight at the camera is still a diamond.
          float halfLen = max(len, aShape.x * 1.5);
          vec4 p = c;
          p.xy += dir * position.x * halfLen + nrm * position.y * aShape.x * 1.3;
          vLocal = position.xy;
          vAlpha = aShape.y;
          gl_Position = projectionMatrix * p;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uEdge;
        uniform vec3 uHot;
        uniform vec3 uBody;
        varying vec2 vLocal;
        varying float vAlpha;
        void main() {
          float u = vLocal.x;
          float v = abs(vLocal.y);
          // A kite: widest a little ahead of its middle, a long tail behind, a sharp point ahead.
          float w = u < 0.3 ? (u + 1.0) / 1.3 : (1.0 - u) / 0.7;
          float d = w - v;
          float aa = max(fwidth(d), 1e-4);
          float inside = smoothstep(0.0, aa, d);
          if (inside < 0.01) discard;
          // A hard outline, a dark body, a thin hot spine.
          float rim = 1.0 - smoothstep(0.1, 0.1 + aa * 1.5 + 0.06, d);
          float spine = 1.0 - smoothstep(0.03, 0.14, v);
          vec3 col = mix(uBody, uEdge, rim);
          col = mix(col, uHot, spine * (1.0 - rim) * 0.7);
          gl_FragColor = vec4(col, inside * vAlpha);
        }`,
    });
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.name = 'noise-shots';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    this.mesh.visible = false;
  }

  begin(): void {
    this.count = 0;
  }

  /** One bolt in flight: where it is, its unit heading on the floor, its size and how much of it shows. */
  push(x: number, y: number, z: number, dx: number, dz: number, radius: number, alpha: number): void {
    const n = this.count;
    if (n >= MAX_NOISE_SHOTS) return;
    this.aPos[n * 3] = x;
    this.aPos[n * 3 + 1] = y;
    this.aPos[n * 3 + 2] = z;
    this.aDir[n * 2] = dx;
    this.aDir[n * 2 + 1] = dz;
    this.aShape[n * 2] = radius;
    this.aShape[n * 2 + 1] = alpha;
    this.count = n + 1;
  }

  end(): void {
    const n = this.count;
    this.geo.instanceCount = n;
    this.mesh.visible = n > 0;
    if (n === 0) return;
    const a = this.geo.attributes;
    a.aPos.needsUpdate = true;
    a.aDir.needsUpdate = true;
    a.aShape.needsUpdate = true;
  }

  dispose(): void {
    this.geo.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
