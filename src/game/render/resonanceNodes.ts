import * as THREE from 'three';
import { COLORS, RESONANCE_NODE, RING_SPECS, TWO_PI } from '../config';
import { withLegacyACES } from './legacyTonemap';

const MAX_NODES = 3;
/** Height of the crystal's centre over the track. Its halo reaches down to the track, so the comet threads it. */
const NODE_Y = 0.52;
/** Radii of the two halo rings. The closing ring lands on the outer one. */
const HALO_INNER = 0.46;
const HALO_OUTER = RESONANCE_NODE.convergeTo;
/** The closing ring stays on the halo this long after the comet has passed, fading. */
const LAND_SEC = 0.12;
/**
 * Brightness budget. The node is read by its outline — two thin halo rings turning about a
 * faceted crystal — so nothing here may fill in: the crystal stays under the bloom threshold,
 * the halos are thin lines, and the soft glow behind them is barely there. Crossing and JUST
 * flashes lift every part a little instead of pouring light on the middle.
 */
const CRYSTAL_GLOW = 0.24;
const CRYSTAL_FLASH = 0.2;
const HALO_INNER_OPACITY = 0.56;
const HALO_OUTER_OPACITY = 0.46;
const HALO_FLASH = 0.14;
const GLOW_OPACITY = 0.03;
const GLOW_FLASH = 0.07;
/** Most the closing ring may add where it lands on the halo. */
const RING_ALPHA_MAX = 0.68;
/** Half-size of the quad the closing ring is drawn on. */
const QUAD = RESONANCE_NODE.convergeFrom + 0.3;

interface ResNode {
  holder: THREE.Group;
  crystal: THREE.Mesh;
  crystalMat: THREE.MeshStandardMaterial;
  inner: THREE.Mesh;
  outer: THREE.Mesh;
  innerMat: THREE.MeshBasicMaterial;
  outerMat: THREE.MeshBasicMaterial;
  glow: THREE.Sprite;
  glowMat: THREE.SpriteMaterial;
  ring: THREE.Mesh;
  ringUniforms: { uColor: { value: THREE.Color }; uRadius: { value: number }; uAlpha: { value: number }; uSize: { value: number } };
  /** Its place on the orbit, as a fraction of the cycle. */
  slot: number;
  flash: number;
  /** 0→1 as the node arrives when a stage adds it. */
  arrive: number;
  /** Seconds left of the "this is new" beacon after it arrives. */
  herald: number;
}

/**
 * The resonance nodes: the only nodes the manual pulse is judged against, so
 * they look like nothing else on the orbits. Each is a platinum crystal well
 * over half as large again as a beat crystal, wearing two halo rings that turn
 * about it at all times.
 *
 * As orbit A's comet comes up to one, a ring closes on that node and lands on
 * its halo at the instant the comet passes: the press can be timed by watching
 * the node alone. The ring's radius is derived from the audio clock's cycle
 * position every frame — never integrated — so it cannot drift from the sound.
 *
 * `count` nodes sit evenly round orbit A, the first on the downbeat spoke. The
 * group carries orbit A's tilt and must be parented to the yawing voices group.
 */
export class ResonanceNodes {
  readonly group = new THREE.Group();
  count = 0;

  private readonly nodes: ResNode[] = [];
  private readonly crystalGeo = new THREE.OctahedronGeometry(0.19, 0);
  private readonly innerGeo = new THREE.TorusGeometry(HALO_INNER, 0.022, 8, 72);
  private readonly outerGeo = new THREE.TorusGeometry(HALO_OUTER, 0.017, 8, 80);
  private readonly quadGeo = new THREE.PlaneGeometry(2, 2);
  private readonly radius = RING_SPECS[0].r;
  private readonly baseScale = new THREE.Vector3(0.6, 1.2, 0.6).multiplyScalar(RESONANCE_NODE.scale);

  constructor(glowTexture: THREE.Texture) {
    const spec = RING_SPECS[0];
    this.group.name = 'resonance-nodes';
    this.group.position.set(0, spec.y, 0);
    this.group.rotation.set(spec.rx, 0, spec.rz);

    for (let i = 0; i < MAX_NODES; i++) {
      const holder = new THREE.Group();

      const crystalMat = withLegacyACES(
        new THREE.MeshStandardMaterial({
          // Well under the halo's platinum: lit facets must stay below the bloom threshold, or the crystal fills in white.
          color: 0x5f6c9c,
          emissive: 0x5f6ca8,
          emissiveIntensity: CRYSTAL_GLOW,
          metalness: 0.4,
          roughness: 0.3,
          flatShading: true,
        }),
      );
      const crystal = new THREE.Mesh(this.crystalGeo, crystalMat);
      crystal.position.y = NODE_Y;
      crystal.scale.copy(this.baseScale);
      holder.add(crystal);

      const halo = (geo: THREE.BufferGeometry, opacity: number): [THREE.Mesh, THREE.MeshBasicMaterial] => {
        const mat = withLegacyACES(
          new THREE.MeshBasicMaterial({
            color: COLORS.resonance,
            transparent: true,
            opacity,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          }),
        );
        const mesh = new THREE.Mesh(geo, mat);
        mesh.position.y = NODE_Y;
        // Yaw first, then tilt: the tilted ring precesses about the vertical like a gyroscope.
        mesh.rotation.order = 'YXZ';
        holder.add(mesh);
        return [mesh, mat];
      };
      const [inner, innerMat] = halo(this.innerGeo, HALO_INNER_OPACITY);
      const [outer, outerMat] = halo(this.outerGeo, HALO_OUTER_OPACITY);

      const glowMat = withLegacyACES(
        new THREE.SpriteMaterial({
          map: glowTexture,
          color: COLORS.resonance,
          transparent: true,
          opacity: GLOW_OPACITY,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      );
      const glow = new THREE.Sprite(glowMat);
      glow.position.y = NODE_Y;
      holder.add(glow);

      // The closing ring: a camera-facing circle of constant line width, whatever the orbits' tilt and yaw.
      const ringUniforms = {
        uColor: { value: new THREE.Color(COLORS.resonance) },
        uRadius: { value: RESONANCE_NODE.convergeFrom as number },
        uAlpha: { value: 0 },
        uSize: { value: QUAD },
      };
      const ring = new THREE.Mesh(
        this.quadGeo,
        new THREE.ShaderMaterial({
          uniforms: ringUniforms,
          transparent: true,
          depthWrite: false,
          depthTest: false,
          blending: THREE.AdditiveBlending,
          vertexShader: /* glsl */ `
            uniform float uSize;
            varying vec2 vP;
            void main() {
              vP = position.xy * uSize;
              vec4 mv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
              mv.xy += vP;
              gl_Position = projectionMatrix * mv;
            }`,
          fragmentShader: /* glsl */ `
            uniform vec3 uColor;
            uniform float uRadius;
            uniform float uAlpha;
            varying vec2 vP;
            void main() {
              float d = length(vP) - uRadius;
              // One crisp line with a fainter one outside it: the same mark as the ring that closes on the heart.
              float line = exp(-pow(d / 0.026, 2.0));
              float second = exp(-pow((d - 0.12) / 0.016, 2.0)) * 0.4;
              float halo = exp(-pow(d / 0.1, 2.0)) * 0.07;
              float a = (line + second + halo) * uAlpha;
              if (a < 0.004) discard;
              gl_FragColor = vec4(uColor, min(a, ${RING_ALPHA_MAX.toFixed(2)}));
            }`,
        }),
      );
      ring.position.y = NODE_Y;
      ring.frustumCulled = false;
      ring.renderOrder = 3;
      ring.visible = false;
      holder.add(ring);

      holder.visible = false;
      this.group.add(holder);
      this.nodes.push({ holder, crystal, crystalMat, inner, outer, innerMat, outerMat, glow, glowMat, ring, ringUniforms, slot: 0, flash: 0, arrive: 1, herald: 0 });
    }
  }

  /**
   * Lay out `count` nodes evenly. With `announce`, a node that is new — or that
   * had to move to make room — arrives from above, and every node beacons for a
   * moment so the new count reads at a glance.
   */
  setCount(count: number, announce: boolean): void {
    const n = Math.max(0, Math.min(MAX_NODES, Math.round(count)));
    const before = this.count;
    this.count = n;
    for (let i = 0; i < MAX_NODES; i++) {
      const node = this.nodes[i];
      node.holder.visible = i < n;
      node.ring.visible = false;
      if (i >= n) continue;
      const slot = i / n;
      const moved = i >= before || Math.abs(slot - node.slot) > 1e-6;
      node.slot = slot;
      const theta = slot * TWO_PI;
      node.holder.position.set(Math.sin(theta) * this.radius, 0, -Math.cos(theta) * this.radius);
      if (announce) {
        if (moved) node.arrive = 0;
        node.flash = 1;
        node.herald = n !== before ? 2.6 : 0;
      } else {
        node.arrive = 1;
        node.herald = 0;
      }
    }
  }

  /** Node `index` was just crossed (or struck by a JUST pulse: pass a bigger `amount`). */
  flash(index: number, amount = 1): void {
    const node = this.nodes[index];
    if (node && index < this.count) node.flash = Math.max(node.flash, amount);
  }

  /** World position of the centre of node `index`. */
  nodeWorld(index: number, out: THREE.Vector3): THREE.Vector3 | null {
    const node = this.nodes[index];
    if (!node || index >= this.count) return null;
    this.group.updateWorldMatrix(true, false);
    out.copy(node.holder.position);
    out.y += NODE_Y;
    return this.group.localToWorld(out);
  }

  /**
   * @param cyclePos shared cycle position from the audio clock (0..1)
   * @param converge draw the closing rings (only while the pulse can be used)
   */
  update(dt: number, animTime: number, cyclePos: number, cycleSec: number, converge: boolean): void {
    const R = RESONANCE_NODE;
    const decay = Math.exp(-dt * 5.5);
    for (let i = 0; i < this.count; i++) {
      const node = this.nodes[i];
      node.flash *= decay;
      if (node.flash < 0.002) node.flash = 0;
      if (node.arrive < 1) node.arrive = Math.min(1, node.arrive + dt * 1.5);
      if (node.herald > 0) node.herald = Math.max(0, node.herald - dt);
      const a = 1 - Math.pow(1 - node.arrive, 3);
      const f = Math.min(1.5, node.flash);
      // A slow beacon while the count is news: three swells a second, dying away.
      const beacon = node.herald > 0 ? Math.min(1, node.herald) * (0.5 + 0.5 * Math.sin(animTime * 9.5)) : 0;

      // The crystal turns on its axis and comes down from above when it arrives.
      node.crystal.rotation.y = animTime * 0.9 + i * 2.1;
      node.crystal.position.y = NODE_Y + (1 - a) * 2.4;
      node.crystal.scale.copy(this.baseScale).multiplyScalar(a * (1 + f * 0.18));
      node.crystalMat.emissiveIntensity = CRYSTAL_GLOW + Math.min(1, f) * CRYSTAL_FLASH + beacon * 0.14;

      // Two halos, always turning, in opposite senses.
      const hs = (2.4 - 1.4 * a) * (1 + f * 0.12 + beacon * 0.2);
      node.inner.rotation.set(Math.PI / 2 - 0.62, animTime * 1.25 + i * 2.1, 0);
      node.outer.rotation.set(Math.PI / 2 + 0.5, -animTime * 0.85 + i * 1.3, 0);
      node.inner.scale.setScalar(hs);
      node.outer.scale.setScalar(hs);
      node.innerMat.opacity = Math.min(0.74, HALO_INNER_OPACITY + f * HALO_FLASH + beacon * 0.16) * a;
      node.outerMat.opacity = Math.min(0.64, HALO_OUTER_OPACITY + f * HALO_FLASH + beacon * 0.16) * a;

      const gs = 0.75 + f * 0.4 + beacon * 0.3;
      node.glow.scale.set(gs, gs, 1);
      node.glowMat.opacity = Math.min(0.12, GLOW_OPACITY + f * GLOW_FLASH + beacon * 0.05) * a;

      // The closing ring. Time to this node's crossing, straight from the cycle position.
      let lead = node.slot - cyclePos;
      lead -= Math.floor(lead);
      lead *= cycleSec;
      const since = cycleSec - lead;
      let alpha = 0;
      let radius = HALO_OUTER;
      if (converge && node.arrive >= 1) {
        if (lead <= R.convergeSec) {
          const u = lead / R.convergeSec;
          radius = R.convergeTo + (R.convergeFrom - R.convergeTo) * u;
          // Appears at once at the outer edge and firms up as it closes.
          alpha = Math.min(1, (1 - u) * 6) * (0.5 + 0.5 * (1 - u));
        } else if (since < LAND_SEC) {
          alpha = (1 - since / LAND_SEC) * 0.8;
        }
      }
      node.ring.visible = alpha > 0.004;
      if (node.ring.visible) {
        node.ringUniforms.uRadius.value = radius;
        node.ringUniforms.uAlpha.value = alpha;
      }
    }
  }

  dispose(): void {
    this.crystalGeo.dispose();
    this.innerGeo.dispose();
    this.outerGeo.dispose();
    this.quadGeo.dispose();
    for (const node of this.nodes) {
      node.crystalMat.dispose();
      node.innerMat.dispose();
      node.outerMat.dispose();
      node.glowMat.dispose();
      (node.ring.material as THREE.Material).dispose();
    }
  }
}
