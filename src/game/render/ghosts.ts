import * as THREE from 'three';
import { COLORS, MAX_BEATS, RING_SPECS, TWO_PI, type RingSpec } from '../config';
import { withLegacyACES } from './legacyTonemap';
import { disposeTree } from './ribbon';

interface GhostNode {
  holder: THREE.Group;
  glow: THREE.Sprite;
  halo: THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>;
}

interface GhostLayer {
  spec: RingSpec;
  group: THREE.Group;
  ringMat: THREE.MeshBasicMaterial;
  polyLine: THREE.LineLoop;
  polyMat: THREE.LineBasicMaterial;
  polyPos: Float32Array;
  nodes: GhostNode[];
  comet: THREE.Group;
  cometGlow: THREE.Sprite;
  n: number;
  polygon: boolean;
  showComet: boolean;
  hologram: boolean;
}

export interface GhostOpts {
  /** Draw the rhythm polygon of the previewed division. */
  polygon?: boolean;
  /** Draw a ghost comet riding the previewed phase. */
  comet?: boolean;
  /** Flickering hologram treatment (an orbit that does not exist yet). */
  hologram?: boolean;
}

/** Mostly the orbit's own colour (so the ghost reads as that orbit), lifted a little toward its bright tone. */
function ghostColor(spec: RingSpec): THREE.Color {
  return new THREE.Color(spec.primary).lerp(new THREE.Color(spec.bright), 0.25);
}

function additive<T extends THREE.Material>(mat: T): T {
  mat.transparent = true;
  mat.depthWrite = false;
  mat.blending = THREE.AdditiveBlending;
  return withLegacyACES(mat);
}

/**
 * Translucent "what you would get" orbits for the upgrade-card previews: an
 * orbit ring, the beat nodes of a previewed division flashing in their new
 * pattern, the rhythm polygon and a ghost comet. Parented to the voice rings so
 * it turns with the player's aim. Purely visual — no sound, no damage.
 */
export class PreviewGhosts {
  readonly group = new THREE.Group();

  private readonly layers: GhostLayer[];
  private readonly haloGeo = new THREE.TorusGeometry(0.21, 0.012, 8, 36);
  private readonly cometGeo = new THREE.SphereGeometry(0.085, 14, 14);
  private readonly shared: ReadonlySet<THREE.BufferGeometry>;
  private anyVisible = false;

  constructor(glowTexture: THREE.Texture) {
    this.group.name = 'preview-ghosts';
    this.shared = new Set<THREE.BufferGeometry>([this.haloGeo, this.cometGeo]);
    this.layers = RING_SPECS.map((spec) => this.buildLayer(spec, glowTexture));
  }

  private buildLayer(spec: RingSpec, glowTexture: THREE.Texture): GhostLayer {
    const group = new THREE.Group();
    group.position.set(0, spec.y, 0);
    group.rotation.set(spec.rx, 0, spec.rz);
    group.visible = false;

    const tint = ghostColor(spec);
    const ringMat = additive(new THREE.MeshBasicMaterial({ color: tint, opacity: 0.4 }));
    const ring = new THREE.Mesh(new THREE.TorusGeometry(spec.r, 0.03, 8, 144), ringMat);
    ring.rotation.x = Math.PI / 2;
    group.add(ring);

    const polyPos = new Float32Array(MAX_BEATS * 3);
    const polyGeo = new THREE.BufferGeometry();
    polyGeo.setAttribute('position', new THREE.BufferAttribute(polyPos, 3));
    const polyMat = additive(new THREE.LineBasicMaterial({ color: tint, opacity: 0.5 }));
    const polyLine = new THREE.LineLoop(polyGeo, polyMat);
    polyLine.frustumCulled = false;
    group.add(polyLine);

    const nodes: GhostNode[] = [];
    for (let k = 0; k < MAX_BEATS; k++) {
      const holder = new THREE.Group();
      const color = k === 0 ? COLORS.goldWarm : tint;
      const glow = new THREE.Sprite(additive(new THREE.SpriteMaterial({ map: glowTexture, color, opacity: 0.6 })));
      holder.add(glow);
      const halo = new THREE.Mesh(this.haloGeo, additive(new THREE.MeshBasicMaterial({ color, opacity: 0.6 })));
      halo.rotation.x = Math.PI / 2;
      holder.add(halo);
      holder.visible = false;
      group.add(holder);
      nodes.push({ holder, glow, halo });
    }

    const comet = new THREE.Group();
    comet.add(new THREE.Mesh(this.cometGeo, additive(new THREE.MeshBasicMaterial({ color: spec.bright, opacity: 0.85 }))));
    const cometHalo = new THREE.Mesh(this.haloGeo, additive(new THREE.MeshBasicMaterial({ color: tint, opacity: 0.8 })));
    cometHalo.rotation.x = Math.PI / 2;
    cometHalo.scale.setScalar(1.25);
    comet.add(cometHalo);
    const cometGlow = new THREE.Sprite(additive(new THREE.SpriteMaterial({ map: glowTexture, color: spec.primary, opacity: 0.7 })));
    cometGlow.scale.set(1.1, 1.1, 1);
    comet.add(cometGlow);
    comet.visible = false;
    group.add(comet);

    this.group.add(group);
    return { spec, group, ringMat, polyLine, polyMat, polyPos, nodes, comet, cometGlow, n: 0, polygon: false, showComet: false, hologram: false };
  }

  /** Show the ghost of voice `v` divided into `n` beats. */
  show(v: number, n: number, opts: GhostOpts = {}): void {
    const layer = this.layers[v];
    if (!layer) return;
    const count = Math.max(1, Math.min(MAX_BEATS, Math.round(n)));
    layer.n = count;
    layer.polygon = (opts.polygon ?? false) && count >= 2;
    layer.showComet = opts.comet ?? false;
    layer.hologram = opts.hologram ?? false;

    const r = layer.spec.r;
    for (let k = 0; k < MAX_BEATS; k++) {
      const node = layer.nodes[k];
      node.holder.visible = k < count;
      if (k >= count) continue;
      const a = (k / count) * TWO_PI;
      const x = Math.sin(a) * r;
      const z = -Math.cos(a) * r;
      node.holder.position.set(x, 0, z);
      layer.polyPos[k * 3] = x;
      layer.polyPos[k * 3 + 1] = 0;
      layer.polyPos[k * 3 + 2] = z;
    }
    layer.polyLine.geometry.attributes.position.needsUpdate = true;
    layer.polyLine.geometry.setDrawRange(0, count);
    layer.polyLine.visible = layer.polygon;
    layer.comet.visible = layer.showComet;
    layer.group.visible = true;
    this.anyVisible = true;
  }

  /** World position of ghost node `k` of voice `v`: where a previewed orbit's orbs leave from. */
  nodeWorld(v: number, k: number, out: THREE.Vector3): THREE.Vector3 | null {
    const layer = this.layers[v];
    if (!layer || !layer.group.visible || k < 0 || k >= layer.n) return null;
    layer.group.updateWorldMatrix(true, false);
    out.copy(layer.nodes[k].holder.position);
    out.y += 0.2;
    return layer.group.localToWorld(out);
  }

  hideAll(): void {
    if (!this.anyVisible) return;
    for (const layer of this.layers) layer.group.visible = false;
    this.anyVisible = false;
  }

  /**
   * @param cyclePos previewed cycle position (0..1); beats flash as it passes them
   * @param cycleSec previewed cycle length, to time the flash decay
   */
  update(animTime: number, cyclePos: number, cycleSec: number): void {
    if (!this.anyVisible) return;
    const theta = cyclePos * TWO_PI;
    for (let v = 0; v < this.layers.length; v++) {
      const layer = this.layers[v];
      if (!layer.group.visible) continue;
      const flicker = layer.hologram ? 0.78 + 0.22 * Math.sin(animTime * 13 + v * 2.1) * Math.sin(animTime * 3.1) : 1;
      const breathe = 0.82 + 0.18 * Math.sin(animTime * 4.4);
      layer.ringMat.opacity = 0.42 * breathe * flicker;
      layer.polyMat.opacity = 0.55 * flicker;

      for (let k = 0; k < layer.n; k++) {
        const node = layer.nodes[k];
        let since = cyclePos - k / layer.n;
        since -= Math.floor(since);
        const flash = Math.exp(-since * cycleSec * 5.5);
        const s = 0.5 + flash * 1.0;
        node.glow.scale.set(s, s, 1);
        node.glow.material.opacity = (0.4 + 0.6 * flash) * flicker;
        const hs = 1 + flash * 0.7;
        node.halo.scale.set(hs, hs, 1);
        node.halo.material.opacity = (0.5 + 0.5 * flash) * flicker;
      }

      if (layer.showComet) {
        layer.comet.position.set(Math.sin(theta) * layer.spec.r, 0, -Math.cos(theta) * layer.spec.r);
        layer.cometGlow.material.opacity = 0.75 * flicker;
      }
    }
  }

  dispose(): void {
    disposeTree(this.group, this.shared);
    this.shared.forEach((g) => g.dispose());
  }
}
