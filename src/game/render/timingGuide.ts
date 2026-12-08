import * as THREE from 'three';
import { COLORS, TIMING_GUIDE } from '../config';
import { guideFirst } from '../sim/rules';

const MAX = TIMING_GUIDE.maxRings;

/**
 * The timing guide for the manual pulse. Every upcoming resonance node sends
 * one platinum ring shrinking across the floor toward the heart; it lands on
 * the fixed target rim at the exact moment a comet crosses that node. "Press
 * when the ring touches the rim" is the whole rule.
 *
 * Ring positions are derived from the audio clock's cycle position every
 * frame — never integrated — so they cannot drift from the sound. The mesh
 * rides with the heart; the shader works in the mesh's own floor coordinates.
 */
export class TimingGuide {
  readonly mesh: THREE.Mesh;

  private readonly radius = new Float32Array(MAX);
  private readonly intensity = new Float32Array(MAX);
  private readonly times = new Float32Array(MAX);
  private land = 0;
  private shown = 0;
  /** Time-to-crossing of the nearest upcoming ring last frame, to notice a landing. */
  private lastLead = Infinity;

  private readonly uniforms = {
    uRadius: { value: this.radius },
    uIntensity: { value: this.intensity },
    uTarget: { value: TIMING_GUIDE.targetRadius as number },
    uShown: { value: 0 },
    uLand: { value: 0 },
    uColor: { value: new THREE.Color(COLORS.resonance) },
    uRim: { value: new THREE.Color(COLORS.pulse) },
  };

  constructor() {
    const geo = new THREE.RingGeometry(0.75, TIMING_GUIDE.startRadius + 0.35, 72, 1);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        varying vec2 vFloor;
        void main() {
          vFloor = position.xz;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        #define RINGS ${MAX}
        uniform float uRadius[RINGS];
        uniform float uIntensity[RINGS];
        uniform float uTarget;
        uniform float uShown;
        uniform float uLand;
        uniform vec3 uColor;
        uniform vec3 uRim;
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
          vec3 col = vec3(0.0);

          // The rim the ring lands on, ticked like a dial so it reads as a target rather than a track.
          float dT = r - uTarget;
          float tick = 0.55 + 0.45 * step(0.5, fract(atan(vFloor.y, vFloor.x) * 3.8197));
          col += uRim * stroke(dT, 1.4) * 0.34 * tick;
          // A comet just crossed a resonance node: the rim rings platinum.
          col += uColor * (stroke(dT, 2.0) + exp(-pow(dT / 0.08, 2.0)) * 0.18) * uLand * 0.8;

          for (int i = 0; i < RINGS; i++) {
            if (uIntensity[i] <= 0.003) continue;
            float d = r - uRadius[i];
            // One crisp line with a faint second line outside it: unmistakably not an orbit track.
            float line = stroke(d, 1.7);
            line = max(line, stroke(d - 0.09, 1.0) * 0.45);
            float halo = exp(-pow(d / 0.05, 2.0)) * 0.12;
            col += uColor * (line + halo) * uIntensity[i];
          }

          col *= uShown;
          float a = max(col.r, max(col.g, col.b));
          if (a < 0.003) discard;
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.name = 'timing-guide';
    this.mesh.position.y = 0.02;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    this.mesh.visible = false;
  }

  /**
   * @param cyclePos shared cycle position from the audio clock (0..1)
   * @param nodes    resonance nodes per cycle
   */
  update(dt: number, visible: boolean, cyclePos: number, cycleSec: number, nodes: number): void {
    this.shown += ((visible ? 1 : 0) - this.shown) * Math.min(1, dt * 7);
    if (this.shown < 0.004 && !visible) {
      this.shown = 0;
      this.mesh.visible = false;
      this.lastLead = Infinity;
      return;
    }
    this.mesh.visible = true;

    const G = TIMING_GUIDE;
    const unitsPerSec = (G.startRadius - G.targetRadius) / G.leadSec;
    const n = Math.max(1, nodes);
    const gapSec = cycleSec / n;
    const x = cyclePos * n;
    let count = 0;
    let nextLead = Infinity;
    let landed = false;

    // First crossing still inside the trailing window, then every one up to the lead time.
    let k = guideFirst(x, gapSec);
    for (; count < MAX; k++) {
      const lead = (k - x) * gapSec;
      if (lead > G.leadSec) break;
      this.times[count] = lead;
      this.radius[count] = G.targetRadius + lead * unitsPerSec;
      if (lead >= 0) {
        // Fades in at the outer edge and firms up as it closes.
        const u = 1 - lead / G.leadSec;
        this.intensity[count] = Math.min(1, u * 5) * (0.3 + 0.6 * u * u);
        if (lead < nextLead) nextLead = lead;
      } else {
        this.intensity[count] = Math.max(0, 1 + lead / G.trailSec) * 0.7;
        landed = true;
      }
      count++;
    }
    for (let i = count; i < MAX; i++) this.intensity[i] = 0;

    // The ring crossed the rim since last frame: flash the rim.
    if (landed && nextLead > this.lastLead + 1e-3) this.land = 1;
    this.lastLead = nextLead;
    this.land *= Math.exp(-dt * 9);
    if (this.land < 0.003) this.land = 0;

    this.uniforms.uShown.value = this.shown;
    this.uniforms.uLand.value = this.land;
  }

  reset(): void {
    this.shown = 0;
    this.land = 0;
    this.lastLead = Infinity;
    this.mesh.visible = false;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
