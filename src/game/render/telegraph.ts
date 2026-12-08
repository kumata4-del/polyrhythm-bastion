import * as THREE from 'three';
import { ARENA, COLORS, SECTORS } from '../config';

const MAX = SECTORS.maxArcs;
const BAND = 2.4;

/**
 * The arena's boundary ring, and on it the sectors the noise comes through.
 *
 *  - The boundary is one thin pale line: the edge of the field, always there.
 *  - A sector about to open blinks crimson on the rim with chevrons running
 *    inward (the warning); once open it settles to a steady, quieter arc.
 *
 * One mesh, fixed at the arena centre: it does not move with the heart.
 */
export class Telegraph {
  readonly mesh: THREE.Mesh;

  /** Centre direction of each arc (radians, 0 = -Z). Written by the caller. */
  readonly angle = new Float32Array(MAX);
  /** 0 = off, up to 1 = open. Written by the caller. */
  readonly level = new Float32Array(MAX);
  /** 1 while the arc is still a warning (blinks, chevrons), 0 once the sector is open. */
  readonly warn = new Float32Array(MAX);

  private readonly uniforms = {
    uAngle: { value: this.angle },
    uLevel: { value: this.level },
    uWarn: { value: this.warn },
    uTime: { value: 0 },
    uShown: { value: 0 },
    uRadius: { value: ARENA.radius as number },
    uHalf: { value: SECTORS.halfWidth as number },
    uRim: { value: new THREE.Color(COLORS.pulse) },
    uNoise: { value: new THREE.Color(COLORS.noise) },
  };
  private shown = 0;

  constructor() {
    const geo = new THREE.RingGeometry(ARENA.radius - BAND, ARENA.radius + 0.5, 128, 1);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      // Normal blending: over the blue sky an additive crimson turns pink, and this must read as red.
      blending: THREE.NormalBlending,
      vertexShader: /* glsl */ `
        varying vec2 vFloor;
        void main() {
          vFloor = position.xz;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        #define ARCS ${MAX}
        uniform float uAngle[ARCS];
        uniform float uLevel[ARCS];
        uniform float uWarn[ARCS];
        uniform float uTime;
        uniform float uShown;
        uniform float uRadius;
        uniform float uHalf;
        uniform vec3 uRim;
        uniform vec3 uNoise;
        varying vec2 vFloor;

        // World units per pixel, taken once outside the loop (derivatives are
        // undefined inside non-constant loops on ANGLE).
        float gUnitsPerPx;

        float stroke(float d, float px) {
          return 1.0 - smoothstep(px - 1.0, px, abs(d) / gUnitsPerPx);
        }

        void main() {
          gUnitsPerPx = max(max(length(dFdx(vFloor)), length(dFdy(vFloor))), 1e-4);
          float r = length(vFloor);
          // 0 at -Z, growing toward +X: the same convention as the orbits and the enemies.
          float ang = atan(vFloor.x, -vFloor.y);
          float d = r - uRadius;

          // The boundary: thin, pale, lightly ticked.
          float tick = 0.6 + 0.4 * step(0.5, fract(ang * 9.5493));
          vec3 col = uRim * stroke(d, 1.2) * 0.2 * tick;

          for (int i = 0; i < ARCS; i++) {
            if (uLevel[i] <= 0.003) continue;
            float da = abs(mod(ang - uAngle[i] + 3.14159265, 6.2831853) - 3.14159265);
            float inArc = 1.0 - smoothstep(uHalf - 0.025, uHalf + 0.025, da);
            if (inArc <= 0.0) continue;
            float warn = uWarn[i];
            float blink = mix(1.0, 0.45 + 0.55 * step(0.5, fract(uTime * 3.2)), warn);
            // A heavy line on the rim...
            float rimLine = stroke(d, 3.0);
            // ...a soft wash fading toward the heart...
            float inward = clamp(-d / ${BAND.toFixed(1)}, 0.0, 1.0);
            float wash = step(d, 0.0) * (1.0 - inward) * (1.0 - inward) * 0.14;
            // ...and, while it is still a warning, thin arcs sweeping inward off the rim.
            float sweep = smoothstep(0.8, 0.92, fract(-d * 1.5 - uTime * 1.8));
            float waves = step(d, -0.12) * sweep * (1.0 - inward) * 0.55 * warn;
            // Bright ends, so the width of the sector reads at a glance.
            float cap = (1.0 - smoothstep(0.0, 0.03, abs(da - uHalf))) * step(abs(d), 0.34) * 0.7;
            col += uNoise * (rimLine * 0.9 + wash + waves + cap) * inArc * blink * uLevel[i] * (1.0 + 0.25 * warn);
          }

          col *= uShown;
          float a = max(col.r, max(col.g, col.b));
          if (a < 0.003) discard;
          gl_FragColor = vec4(col / a, min(1.0, a));
        }`,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.name = 'telegraph';
    this.mesh.position.y = -0.02;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1;
    this.mesh.visible = false;
  }

  /** Strongest arc level right now: lets the rest of the scene react to incoming danger. */
  threat(): number {
    let m = 0;
    for (let i = 0; i < MAX; i++) m = Math.max(m, this.level[i]);
    return m;
  }

  update(dt: number, visible: boolean, animTime: number): void {
    this.shown += ((visible ? 1 : 0) - this.shown) * Math.min(1, dt * 4);
    if (this.shown < 0.004 && !visible) {
      this.shown = 0;
      this.mesh.visible = false;
      return;
    }
    this.mesh.visible = true;
    this.uniforms.uShown.value = this.shown;
    this.uniforms.uTime.value = animTime;
  }

  reset(): void {
    this.level.fill(0);
    this.warn.fill(0);
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
