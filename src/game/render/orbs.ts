import * as THREE from 'three';
import { MAX_ORBS } from '../config';

/** How quickly an orb's tail catches up with its head (1/s): the streak is about speed / this long. */
const TAIL_RATE = 11;
/** A spent orb's light collapses into the point it struck over this long. */
const FADE_SEC = 0.16;
/** Fades in over its first moments, so the muzzle is not a white dot on top of the node's own flash. */
const RISE_RATE = 16;

/**
 * The orbs the beat nodes throw, and the short streak each one drags behind it.
 *
 * Purely a view: the game owns where an orb is and what it hits, and tells this
 * class the head position every frame. One instanced quad per orb, stretched
 * from tail to head in view space, so every orb in flight is a single draw call.
 *
 * Additive, so the body is the orbit's own colour and only the very centre
 * leans toward its bright tone; alpha is capped well below 1.
 */
export class OrbField {
  readonly mesh: THREE.Mesh;

  private readonly geo = new THREE.InstancedBufferGeometry();
  private readonly aHead = new Float32Array(MAX_ORBS * 3);
  private readonly aTail = new Float32Array(MAX_ORBS * 3);
  private readonly aColor = new Float32Array(MAX_ORBS * 3);
  private readonly aBright = new Float32Array(MAX_ORBS * 3);
  /** x = radius, y = alpha */
  private readonly aShape = new Float32Array(MAX_ORBS * 2);

  // Per-slot state (slot index = the game's orb index).
  private readonly head = new Float32Array(MAX_ORBS * 3);
  private readonly tail = new Float32Array(MAX_ORBS * 3);
  private readonly color = new Float32Array(MAX_ORBS * 3);
  private readonly bright = new Float32Array(MAX_ORBS * 3);
  private readonly radius = new Float32Array(MAX_ORBS);
  /** 0 = unused, 1 = flying, 2 = fading out after it was spent. */
  private readonly state = new Uint8Array(MAX_ORBS);
  private readonly alpha = new Float32Array(MAX_ORBS);
  /** The game's own dimming of an orb that is running out (1 = full). */
  private readonly fade = new Float32Array(MAX_ORBS);
  private liveCount = 0;
  private readonly tmp = new THREE.Color();

  constructor() {
    const g = this.geo;
    // x: 0 at the tail, 1 at the head. y: across the streak.
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0]), 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    const attr = (name: string, array: Float32Array, size: number): void => {
      const a = new THREE.InstancedBufferAttribute(array, size);
      a.setUsage(THREE.DynamicDrawUsage);
      g.setAttribute(name, a);
    };
    attr('aHead', this.aHead, 3);
    attr('aTail', this.aTail, 3);
    attr('aColor', this.aColor, 3);
    attr('aBright', this.aBright, 3);
    attr('aShape', this.aShape, 2);
    g.instanceCount = 0;

    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        attribute vec3 aHead;
        attribute vec3 aTail;
        attribute vec3 aColor;
        attribute vec3 aBright;
        attribute vec2 aShape;
        varying vec3 vColor;
        varying vec3 vBright;
        varying vec2 vLocal;
        varying float vLen;
        varying float vRadius;
        varying float vAlpha;
        void main() {
          vec4 h = viewMatrix * vec4(aHead, 1.0);
          vec4 t = viewMatrix * vec4(aTail, 1.0);
          vec2 d = h.xy - t.xy;
          float len = length(d);
          vec2 dir = len > 1e-4 ? d / len : vec2(1.0, 0.0);
          vec2 nrm = vec2(-dir.y, dir.x);
          // Room round the orb for its glow.
          float pad = aShape.x * 2.4;
          float end = position.x * 2.0 - 1.0;
          vec4 p = mix(t, h, position.x);
          p.xy += dir * end * pad + nrm * position.y * pad;
          vLocal = vec2(position.x * len + end * pad, position.y * pad);
          vLen = len;
          vRadius = aShape.x;
          vAlpha = aShape.y;
          vColor = aColor;
          vBright = aBright;
          gl_Position = projectionMatrix * p;
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        varying vec3 vBright;
        varying vec2 vLocal;
        varying float vLen;
        varying float vRadius;
        varying float vAlpha;
        void main() {
          // The orb itself: a disc with a bright heart and a soft halo.
          float dHead = length(vLocal - vec2(vLen, 0.0)) / vRadius;
          float disc = 1.0 - smoothstep(0.78, 1.0, dHead);
          float core = exp(-dHead * dHead * 3.2);
          float glow = exp(-dHead * dHead * 0.85) * 0.22;
          // The streak: narrow at the tail, as wide as the orb where it joins it.
          float along = clamp(vLocal.x / max(vLen, 1e-3), 0.0, 1.0);
          float w = vRadius * (0.1 + 0.62 * along);
          float side = vLocal.y / w;
          float inside = step(0.0, vLocal.x) * step(vLocal.x, vLen);
          float streak = exp(-side * side * 1.5) * along * along * inside * 0.5;

          vec3 col = mix(vColor, vBright, core * 0.7);
          col = mix(col, vec3(1.0, 0.98, 0.94), core * 0.12);
          float a = (max(disc * (0.5 + 0.5 * core), streak) + glow) * vAlpha;
          if (a < 0.004) discard;
          gl_FragColor = vec4(col, min(a, 0.7));
        }`,
    });
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.name = 'orbs';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    this.mesh.visible = false;
  }

  /** Slot `i` leaves a muzzle at (x, y, z). */
  spawn(i: number, x: number, y: number, z: number, radius: number, colorHex: number, brightHex: number): void {
    const o = i * 3;
    this.head[o] = this.tail[o] = x;
    this.head[o + 1] = this.tail[o + 1] = y;
    this.head[o + 2] = this.tail[o + 2] = z;
    this.tmp.setHex(colorHex);
    this.color[o] = this.tmp.r;
    this.color[o + 1] = this.tmp.g;
    this.color[o + 2] = this.tmp.b;
    this.tmp.setHex(brightHex);
    this.bright[o] = this.tmp.r;
    this.bright[o + 1] = this.tmp.g;
    this.bright[o + 2] = this.tmp.b;
    this.radius[i] = radius;
    this.alpha[i] = 0.2;
    this.fade[i] = 1;
    if (this.state[i] === 0) this.liveCount++;
    this.state[i] = 1;
  }

  /** Where slot `i` is now, and how much of its light is left (an orb that met nothing fades as it flies). */
  setHead(i: number, x: number, y: number, z: number, fade = 1): void {
    const o = i * 3;
    this.head[o] = x;
    this.head[o + 1] = y;
    this.head[o + 2] = z;
    this.fade[i] = fade;
  }

  /** Slot `i` is spent: its light closes on the last head position and goes out. */
  release(i: number): void {
    if (this.state[i] === 1) this.state[i] = 2;
  }

  update(dt: number): void {
    if (this.liveCount === 0) {
      this.mesh.visible = false;
      return;
    }
    const follow = 1 - Math.exp(-dt * TAIL_RATE);
    let n = 0;
    for (let i = 0; i < MAX_ORBS; i++) {
      const st = this.state[i];
      if (st === 0) continue;
      const o = i * 3;
      this.tail[o] += (this.head[o] - this.tail[o]) * follow;
      this.tail[o + 1] += (this.head[o + 1] - this.tail[o + 1]) * follow;
      this.tail[o + 2] += (this.head[o + 2] - this.tail[o + 2]) * follow;
      if (st === 1) {
        this.alpha[i] = Math.min(1, this.alpha[i] + dt * RISE_RATE);
      } else {
        this.alpha[i] -= dt / FADE_SEC;
        if (this.alpha[i] <= 0) {
          this.state[i] = 0;
          this.liveCount--;
          continue;
        }
      }
      const w = n * 3;
      this.aHead[w] = this.head[o];
      this.aHead[w + 1] = this.head[o + 1];
      this.aHead[w + 2] = this.head[o + 2];
      this.aTail[w] = this.tail[o];
      this.aTail[w + 1] = this.tail[o + 1];
      this.aTail[w + 2] = this.tail[o + 2];
      this.aColor[w] = this.color[o];
      this.aColor[w + 1] = this.color[o + 1];
      this.aColor[w + 2] = this.color[o + 2];
      this.aBright[w] = this.bright[o];
      this.aBright[w + 1] = this.bright[o + 1];
      this.aBright[w + 2] = this.bright[o + 2];
      this.aShape[n * 2] = this.radius[i];
      this.aShape[n * 2 + 1] = this.alpha[i] * this.fade[i];
      n++;
    }
    this.geo.instanceCount = n;
    this.mesh.visible = n > 0;
    if (n === 0) return;
    const a = this.geo.attributes;
    a.aHead.needsUpdate = true;
    a.aTail.needsUpdate = true;
    a.aColor.needsUpdate = true;
    a.aBright.needsUpdate = true;
    a.aShape.needsUpdate = true;
  }

  /** Every orb gone at once (retry, end of a card preview). */
  clear(): void {
    this.state.fill(0);
    this.liveCount = 0;
    this.geo.instanceCount = 0;
    this.mesh.visible = false;
  }

  dispose(): void {
    this.geo.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
