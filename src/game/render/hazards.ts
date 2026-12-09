import * as THREE from 'three';
import { ARENA, COLORS, HAZARD, MAX_HAZARDS } from '../config';

const MAX = MAX_HAZARDS;
/** The floor this mesh covers: every place a zone can lie (its centre stays inside the heart's room). */
const HALF = ARENA.moveRadius + HAZARD.radiusMax + 0.6;

/**
 * Dissonance zones on the floor: crimson circles fixed in the world.
 *
 * A zone is read by its outline and by the ring that grows from its centre to
 * that outline over exactly one cycle — when the two meet, it goes off. The
 * fill stays faint, so several zones never turn the floor into a red slab.
 *
 * Purely a view, like the rim's warning arcs: the game writes `zone` and
 * `state` every frame. One mesh, one draw call, normal blending (over the blue
 * of the sky an additive crimson turns pink).
 */
export class Hazards {
  readonly mesh: THREE.Mesh;

  /** Per zone: x, z, radius, progress (0 = just appeared, 1 = going off). Written by the caller. */
  readonly zone = new Float32Array(MAX * 4);
  /** Per zone: how much of it shows (0..1), and the afterglow of one that went off (1 → 0). Written by the caller. */
  readonly state = new Float32Array(MAX * 2);

  constructor() {
    const geo = new THREE.PlaneGeometry(HALF * 2, HALF * 2, 1, 1);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uZone: { value: this.zone },
        uState: { value: this.state },
        uNoise: { value: new THREE.Color(COLORS.noise) },
        uHot: { value: new THREE.Color(COLORS.noiseHot) },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      vertexShader: /* glsl */ `
        varying vec2 vFloor;
        void main() {
          vFloor = position.xz;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        #define ZONES ${MAX}
        uniform vec4 uZone[ZONES];
        uniform vec2 uState[ZONES];
        uniform vec3 uNoise;
        uniform vec3 uHot;
        varying vec2 vFloor;

        // World units per pixel, taken once outside the loop (derivatives are
        // undefined inside non-constant loops on ANGLE).
        float gUnitsPerPx;

        float stroke(float d, float px) {
          return 1.0 - smoothstep(px - 1.0, px, abs(d) / gUnitsPerPx);
        }

        void main() {
          gUnitsPerPx = max(max(length(dFdx(vFloor)), length(dFdy(vFloor))), 1e-4);
          float alpha = 0.0;
          float heat = 0.0;
          for (int i = 0; i < ZONES; i++) {
            float level = uState[i].x;
            float flash = uState[i].y;
            if (level <= 0.003 && flash <= 0.003) continue;
            vec4 z = uZone[i];
            float r = length(vFloor - z.xy);
            if (r > z.z + 0.3) continue;
            float prog = clamp(z.w, 0.0, 1.0);
            float inside = 1.0 - smoothstep(z.z - 0.02, z.z + 0.02, r);
            // The outline: this is where it will strike.
            float rim = stroke(r - z.z, 2.6);
            // The ring that fills it, centre to outline, in one cycle.
            float fillR = z.z * prog;
            float front = stroke(r - fillR, 1.8) * step(0.03, prog) * inside;
            float filled = 1.0 - smoothstep(fillR - 0.03, fillR + 0.03, r);
            float wash = inside * (0.12 + 0.08 * filled + 0.02 * prog);
            float a = (rim * (0.7 + 0.3 * prog) + front * 0.75 + wash) * level;
            // Going off: the whole circle flares once and is gone.
            a += (inside * 0.5 + rim) * flash;
            alpha = max(alpha, a);
            heat = max(heat, inside * flash);
          }
          if (alpha < 0.004) discard;
          gl_FragColor = vec4(mix(uNoise, uHot, heat * 0.35), min(alpha, 0.9));
        }`,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.name = 'hazards';
    this.mesh.position.y = -0.012;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1;
    this.mesh.visible = false;
  }

  /** Call once a frame after writing `zone` and `state`. */
  update(): void {
    let any = false;
    for (let i = 0; i < MAX; i++) {
      if (this.state[i * 2] > 0.003 || this.state[i * 2 + 1] > 0.003) {
        any = true;
        break;
      }
    }
    this.mesh.visible = any;
  }

  reset(): void {
    this.state.fill(0);
    this.mesh.visible = false;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
