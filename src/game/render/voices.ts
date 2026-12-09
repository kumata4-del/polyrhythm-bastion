import * as THREE from 'three';
import { COLORS, RING_SPECS, TWO_PI, type RingSpec, type VoiceCfg } from '../config';
import { withLegacyACES } from './legacyTonemap';
import { buildCrossedStripIndex, createRibbon, disposeTree, setRibbonBezier, type Ribbon } from './ribbon';

const TRAIL_SEGMENTS = 40;

interface BeatNode {
  index: number;
  isBeat0: boolean;
  theta: number;
  holder: THREE.Group;
  coreMesh: THREE.Mesh;
  coreMat: THREE.MeshStandardMaterial;
  haloMesh: THREE.Mesh;
  haloMat: THREE.MeshBasicMaterial;
  /** Muzzle flash: a glow that only exists for the instant the node fires. */
  flare: THREE.Sprite;
  flareMat: THREE.SpriteMaterial;
  /** Resting scale of the crystal (the strike pop multiplies it). */
  baseScale: THREE.Vector3;
  /** Height of the crystal above the track, in the orbit's own frame: where its attacks leave from. */
  muzzleY: number;
  baseEmissiveHex: number;
  /** Colours to return to when a Jammer lets go. */
  baseColorHex: number;
  haloColorHex: number;
  /** Muted by a Jammer: it does not fire, and shows it. */
  jammed: boolean;
  flash: number;
  coincidenceFlash: number;
}

/** A muted crystal: dark, with the noise's crimson flickering through it. */
const JAM_BODY = 0x2a0a12;

interface CometTrail {
  mesh: THREE.Mesh;
  geo: THREE.BufferGeometry;
  positions: Float32Array;
  uniforms: {
    uColor: { value: THREE.Color };
    uBrightColor: { value: THREE.Color };
    uDeepColor: { value: THREE.Color };
    uOpacity: { value: number };
    uFlare: { value: number };
  };
  currentArc: number;
}

export interface VoiceLayer {
  spec: RingSpec;
  n: number;
  group: THREE.Group;
  trackMat: THREE.MeshStandardMaterial;
  auraMat: THREE.MeshBasicMaterial;
  polyMat: THREE.LineBasicMaterial | null;
  poly: THREE.LineLoop | null;
  /** 1 → 0 over POLY_FLASH_SEC after a Coincidence lit the polygon; 0 = hidden. */
  polyFlash: number;
  polyPeak: number;
  nodes: BeatNode[];
  markerGroup: THREE.Group;
  markerShellMat: THREE.MeshBasicMaterial;
  markerGlow: THREE.Sprite;
  trail: CometTrail;
  trackFlash: number;
  markerFlare: number;
  /** 0..1: recede while a card preview draws a ghost of this orbit over it. */
  dim: number;
}

function buildCometTrail(spec: RingSpec): CometTrail {
  const { aT, aSide, indices, totalVerts } = buildCrossedStripIndex(TRAIL_SEGMENTS);
  const positions = new Float32Array(totalVerts * 3);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aT', new THREE.BufferAttribute(aT, 1));
  geo.setAttribute('aSide', new THREE.BufferAttribute(aSide, 1));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));

  const uniforms = {
    uColor: { value: new THREE.Color(spec.primary) },
    uBrightColor: { value: new THREE.Color(spec.bright) },
    uDeepColor: { value: new THREE.Color(spec.deep) },
    uOpacity: { value: 0.92 },
    uFlare: { value: 0 },
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      attribute float aT;
      attribute float aSide;
      varying float vT;
      varying float vSide;
      void main() {
        vT = aT;
        vSide = aSide;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform vec3 uBrightColor;
      uniform vec3 uDeepColor;
      uniform float uOpacity;
      uniform float uFlare;
      varying float vT;
      varying float vSide;
      void main() {
        float coreLine = exp(-vSide * vSide * 14.0);
        float softWake = exp(-vSide * vSide * 2.8) * 0.62;
        float along = pow(max(0.0, 1.0 - vT), 1.32);
        vec3 tailCol = mix(uDeepColor, uColor, pow(max(0.0, 1.0 - vT), 0.75));
        vec3 col = mix(tailCol, uBrightColor, coreLine * pow(max(0.0, 1.0 - vT), 1.1));
        col = mix(col, vec3(1.0, 0.99, 0.94), exp(-vT * 8.5) * coreLine * (0.4 + uFlare * 0.2));
        float alpha = (coreLine + softWake) * along * uOpacity * (0.88 + uFlare * 0.42);
        if (alpha < 0.004) discard;
        gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
      }`,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  return { mesh, geo, positions, uniforms, currentArc: 0.24 };
}

/**
 * The crystal each orbit mounts on its beat nodes: A a lance, B a faceted orb,
 * C a hexagonal lens. They are deliberately small and quiet — the one node that
 * has to stand out is the platinum resonance node (render/resonanceNodes.ts).
 */
function crystalGeometry(voice: number): THREE.BufferGeometry {
  if (voice === 0) return new THREE.OctahedronGeometry(0.19, 0);
  if (voice === 1) return new THREE.IcosahedronGeometry(0.2, 0);
  return new THREE.LatheGeometry([new THREE.Vector2(0, -0.16), new THREE.Vector2(0.29, 0), new THREE.Vector2(0, 0.16)], 6);
}

const CRYSTAL_SCALE: readonly (readonly [number, number, number])[] = [
  [0.6, 1.2, 0.6],
  [0.72, 0.72, 0.72],
  [0.72, 0.72, 0.72],
];
const CRYSTAL_LIFT = [0.32, 0.22, 0.19];
/** The downbeat node is the same crystal, a little larger and gold. */
const BEAT0_SCALE = 1.25;
/** A Coincidence shows an orbit's polygon for this long, at most this bright (1px additive lines). */
const POLY_FLASH_SEC = 0.35;
const POLY_FLASH_OPACITY = 0.85;
const HALO_OPACITY = 0.2;
const BEAT0_HALO_OPACITY = 0.3;
/**
 * Emissive strength of a beat crystal at rest. The downbeat one glows in its own deep gold
 * (not in its orbit's colour: gold plus cyan or rose adds up to white) and a little less,
 * so on the 12 o'clock spoke it reads as gold beside the platinum resonance node, not as one white lump with it.
 */
const NODE_GLOW = 0.56;
const BEAT0_GLOW = 0.5;

function updateCometTrail(trail: CometTrail, radius: number, theta: number, arcLength: number, flare: number): void {
  const pos = trail.positions;
  const maxHalfW = 0.148 + flare * 0.055;
  const vertsPerRibbon = (TRAIL_SEGMENTS + 1) * 2;

  for (let s = 0; s <= TRAIL_SEGMENTS; s++) {
    const t = s / TRAIL_SEGMENTS;
    const a = theta - t * arcLength;
    const sa = Math.sin(a);
    const ca = Math.cos(a);
    const cx = sa * radius;
    const cz = -ca * radius;
    const w = maxHalfW * Math.pow(1 - t, 1.15) + 0.006;

    const i0 = s * 2 * 3;
    pos[i0] = cx - sa * w;
    pos[i0 + 1] = 0;
    pos[i0 + 2] = cz + ca * w;
    pos[i0 + 3] = cx + sa * w;
    pos[i0 + 4] = 0;
    pos[i0 + 5] = cz - ca * w;

    const i1 = (vertsPerRibbon + s * 2) * 3;
    pos[i1] = cx;
    pos[i1 + 1] = -w * 0.85;
    pos[i1 + 2] = cz;
    pos[i1 + 3] = cx;
    pos[i1 + 4] = w * 0.85;
    pos[i1 + 5] = cz;
  }
  trail.geo.attributes.position.needsUpdate = true;
  trail.uniforms.uFlare.value = flare;
}

/**
 * The three tilted concentric orbits: track, rhythm polygon, beat nodes, comet
 * marker and trail. The whole assembly yaws as one so the player can aim the
 * nodes; comet angles always come from the audio clock.
 */
export class VoiceRings {
  /** Rotates about Y with the player's aim. */
  readonly group = new THREE.Group();
  readonly layers: (VoiceLayer | null)[] = [null, null, null];
  meridianGlow = 0;

  private readonly glowTexture: THREE.Texture;
  private readonly nodeHaloGeo = new THREE.TorusGeometry(0.17, 0.007, 8, 32);
  private readonly beat0HaloGeo = new THREE.TorusGeometry(0.23, 0.01, 8, 36);
  private readonly mountGeo = new THREE.CylinderGeometry(0.045, 0.1, 0.09, 6);
  /** Resonance nodes on orbit A: its beat crystals that share a spot with one step aside for it. */
  private resonance = 0;
  /** Drives the flicker of muted nodes. */
  private jamClock = 0;
  private readonly crystalGeos = [crystalGeometry(0), crystalGeometry(1), crystalGeometry(2)];
  private readonly shared: ReadonlySet<THREE.BufferGeometry>;
  private meridian: Ribbon[] = [];

  private readonly tmpColor = new THREE.Color();
  private readonly tmpColorB = new THREE.Color();
  private readonly tmpVec = new THREE.Vector3();

  constructor(glowTexture: THREE.Texture) {
    this.glowTexture = glowTexture;
    this.group.name = 'voices';
    this.shared = new Set<THREE.BufferGeometry>([
      this.nodeHaloGeo,
      this.beat0HaloGeo,
      this.mountGeo,
      ...this.crystalGeos,
    ]);
  }

  /** Rebuild only the layers whose division or enabled state changed. */
  setVoices(voices: readonly VoiceCfg[], cyclePos: number): void {
    let changed = false;
    for (let v = 0; v < RING_SPECS.length; v++) {
      const cfg = voices[v];
      const want = cfg && cfg.enabled ? Math.max(1, Math.round(cfg.n)) : 0;
      const layer = this.layers[v];
      const have = layer ? layer.n : 0;
      if (want === have) continue;
      changed = true;
      if (layer) {
        this.group.remove(layer.group);
        disposeTree(layer.group, this.shared);
        this.layers[v] = null;
      }
      if (want > 0) {
        const next = this.buildLayer(RING_SPECS[v], want, cyclePos);
        // Arrive with a flare so a new polyrhythm reads instantly.
        next.trackFlash = 1.4;
        next.markerFlare = 1;
        for (const node of next.nodes) node.flash = 1;
        this.layers[v] = next;
      }
    }
    if (changed) {
      this.rebuildMeridian();
      this.applyResonance();
      this.syncMatrices();
    }
  }

  /** Refresh world matrices for the orbits and their nodes once per frame (replaces per-call subtree traversals). */
  syncMatrices(): void {
    this.group.updateMatrixWorld(true);
  }

  /**
   * Orbit A carries `count` resonance nodes, evenly spaced from the downbeat.
   * A beat crystal standing on the same spot is hidden — the platinum node
   * stands there instead — but it keeps its place and still fires from it.
   */
  setResonance(count: number): void {
    this.resonance = Math.max(0, Math.round(count));
    this.applyResonance();
  }

  private applyResonance(): void {
    const layer = this.layers[0];
    if (!layer) return;
    for (const node of layer.nodes) {
      node.holder.visible = this.resonance === 0 || (node.index * this.resonance) % layer.n !== 0;
    }
  }

  private buildLayer(spec: RingSpec, n: number, cyclePos: number): VoiceLayer {
    const group = new THREE.Group();
    group.position.set(0, spec.y, 0);
    group.rotation.set(spec.rx, 0, spec.rz);

    // Jewel-coloured orbital track tube (controlled emissive to avoid whiteout).
    const trackMat = withLegacyACES(
      new THREE.MeshStandardMaterial({
        color: spec.primary,
        emissive: spec.emissive,
        emissiveIntensity: 0.48,
        metalness: 0.5,
        roughness: 0.28,
        transparent: true,
        opacity: 0.92,
      }),
    );
    const track = new THREE.Mesh(new THREE.TorusGeometry(spec.r, 0.022, 14, 144), trackMat);
    track.rotation.x = Math.PI / 2;
    group.add(track);

    const auraMat = withLegacyACES(
      new THREE.MeshBasicMaterial({
        color: spec.deep,
        transparent: true,
        opacity: 0.16,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    const aura = new THREE.Mesh(new THREE.TorusGeometry(spec.r, 0.056, 10, 128), auraMat);
    aura.rotation.x = Math.PI / 2;
    group.add(aura);

    // Rhythm geometry polygon (triangle = 3, square = 4, ...). Hidden: it only glints when a Coincidence strikes.
    let polyMat: THREE.LineBasicMaterial | null = null;
    let poly: THREE.LineLoop | null = null;
    if (n >= 2) {
      const polyVerts = new Float32Array(n * 3);
      for (let p = 0; p < n; p++) {
        const a = (p / n) * TWO_PI;
        polyVerts[p * 3] = Math.sin(a) * spec.r;
        polyVerts[p * 3 + 2] = -Math.cos(a) * spec.r;
      }
      const polyGeo = new THREE.BufferGeometry();
      polyGeo.setAttribute('position', new THREE.BufferAttribute(polyVerts, 3));
      polyMat = withLegacyACES(
        new THREE.LineBasicMaterial({
          color: spec.primary,
          transparent: true,
          opacity: 0,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      );
      poly = new THREE.LineLoop(polyGeo, polyMat);
      poly.visible = false;
      group.add(poly);
    }

    // Beat nodes: faceted crystal turrets on a small mount, flaring gold-white on strike.
    const mountMat = withLegacyACES(
      new THREE.MeshStandardMaterial({
        color: spec.deep,
        emissive: spec.emissive,
        emissiveIntensity: 0.3,
        metalness: 0.7,
        roughness: 0.35,
        flatShading: true,
      }),
    );
    const cScale = CRYSTAL_SCALE[spec.index];
    const nodes: BeatNode[] = [];
    for (let k = 0; k < n; k++) {
      const isBeat0 = k === 0;
      const theta = (k / n) * TWO_PI;
      const holder = new THREE.Group();
      holder.position.set(Math.sin(theta) * spec.r, 0, -Math.cos(theta) * spec.r);

      const baseEmissive = isBeat0 ? COLORS.goldDeep : spec.emissive;
      const coreMat = withLegacyACES(
        new THREE.MeshStandardMaterial({
          color: isBeat0 ? COLORS.goldDeep : spec.primary,
          emissive: baseEmissive,
          emissiveIntensity: isBeat0 ? BEAT0_GLOW : NODE_GLOW,
          metalness: 0.35,
          roughness: 0.16,
          flatShading: true,
        }),
      );
      const size = isBeat0 ? BEAT0_SCALE : 1;
      const baseScale = new THREE.Vector3(cScale[0] * size, cScale[1] * size, cScale[2] * size);
      const muzzleY = CRYSTAL_LIFT[spec.index] * (isBeat0 ? 1.18 : 1);
      const coreMesh = new THREE.Mesh(this.crystalGeos[spec.index], coreMat);
      coreMesh.scale.copy(baseScale);
      coreMesh.position.y = muzzleY;
      coreMesh.rotation.y = k * 1.3;
      holder.add(coreMesh);

      const mount = new THREE.Mesh(this.mountGeo, mountMat);
      mount.position.y = 0.045;
      holder.add(mount);

      const flareMat = withLegacyACES(
        new THREE.SpriteMaterial({
          map: this.glowTexture,
          color: isBeat0 ? COLORS.goldWarm : spec.primary,
          transparent: true,
          opacity: 0,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      );
      const flare = new THREE.Sprite(flareMat);
      flare.position.y = muzzleY;
      flare.visible = false;
      holder.add(flare);

      const haloMat = withLegacyACES(
        new THREE.MeshBasicMaterial({
          color: isBeat0 ? COLORS.goldWarm : spec.primary,
          transparent: true,
          opacity: isBeat0 ? BEAT0_HALO_OPACITY : HALO_OPACITY,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      );
      const haloMesh = new THREE.Mesh(isBeat0 ? this.beat0HaloGeo : this.nodeHaloGeo, haloMat);
      haloMesh.rotation.x = Math.PI / 2;
      holder.add(haloMesh);

      if (isBeat0) {
        // A short outward needle marks the downbeat node.
        const tickGeo = new THREE.BufferGeometry();
        tickGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, -0.26, 0, 0, -0.46]), 3));
        holder.add(
          new THREE.Line(
            tickGeo,
            withLegacyACES(
              new THREE.LineBasicMaterial({
                color: COLORS.goldWarm,
                transparent: true,
                opacity: 0.6,
                blending: THREE.AdditiveBlending,
                depthWrite: false,
              }),
            ),
          ),
        );
      }

      group.add(holder);
      nodes.push({
        index: k,
        isBeat0,
        theta,
        holder,
        coreMesh,
        coreMat,
        haloMesh,
        haloMat,
        flare,
        flareMat,
        baseScale,
        muzzleY,
        baseEmissiveHex: baseEmissive,
        baseColorHex: isBeat0 ? COLORS.goldDeep : spec.primary,
        haloColorHex: isBeat0 ? COLORS.goldWarm : spec.primary,
        jammed: false,
        flash: 0,
        coincidenceFlash: 0,
      });
    }

    // Orbiting comet marker: white-hot centre + voice-coloured corona.
    const markerGroup = new THREE.Group();
    markerGroup.add(
      new THREE.Mesh(
        new THREE.SphereGeometry(0.09, 20, 20),
        withLegacyACES(new THREE.MeshBasicMaterial({ color: COLORS.whiteWarm })),
      ),
    );
    const markerShellMat = withLegacyACES(
      new THREE.MeshBasicMaterial({
        color: spec.primary,
        transparent: true,
        opacity: 0.76,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    markerGroup.add(new THREE.Mesh(new THREE.SphereGeometry(0.172, 18, 18), markerShellMat));
    const markerGlow = new THREE.Sprite(
      withLegacyACES(
        new THREE.SpriteMaterial({
          map: this.glowTexture,
          color: spec.primary,
          transparent: true,
          opacity: 0.78,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      ),
    );
    markerGlow.scale.set(0.82, 0.82, 1);
    markerGroup.add(markerGlow);
    group.add(markerGroup);

    const trail = buildCometTrail(spec);
    group.add(trail.mesh);

    const theta0 = cyclePos * TWO_PI;
    markerGroup.position.set(Math.sin(theta0) * spec.r, 0, -Math.cos(theta0) * spec.r);
    updateCometTrail(trail, spec.r, theta0, trail.currentArc, 0);

    this.group.add(group);
    return {
      spec,
      n,
      group,
      trackMat,
      auraMat,
      polyMat,
      poly,
      polyFlash: 0,
      polyPeak: 0,
      nodes,
      markerGroup,
      markerShellMat,
      markerGlow,
      trail,
      trackFlash: 0,
      markerFlare: 0,
      dim: 0,
    };
  }

  /** Downbeat meridian: heart → beat-0 node of each orbit. Doubles as the aiming line. */
  private rebuildMeridian(): void {
    for (const rib of this.meridian) {
      this.group.remove(rib.mesh);
      disposeTree(rib.mesh);
    }
    this.meridian = [];

    const pts: THREE.Vector3[] = [new THREE.Vector3(0, 0, 0)];
    for (const layer of this.layers) {
      if (!layer) continue;
      layer.group.updateMatrix();
      pts.push(new THREE.Vector3(0, 0, -layer.spec.r).applyMatrix4(layer.group.matrix));
    }
    for (let p = 0; p < pts.length - 1; p++) {
      const rib = createRibbon(12, 0xcad8ff, false);
      this.tmpVec.addVectors(pts[p], pts[p + 1]).multiplyScalar(0.5);
      this.tmpVec.y += 0.04;
      setRibbonBezier(rib, pts[p], this.tmpVec, pts[p + 1], 0.017);
      rib.uniforms.uOpacity.value = 0.24;
      rib.mesh.visible = true;
      this.group.add(rib.mesh);
      this.meridian.push(rib);
    }
  }

  /** World position of the crystal on beat node `k` of voice `v`: where its attacks leave from. */
  nodeWorld(v: number, k: number, out: THREE.Vector3): THREE.Vector3 | null {
    const layer = this.layers[v];
    const node = layer?.nodes[k];
    if (!layer || !node) return null;
    out.copy(node.holder.position);
    out.y += node.muzzleY;
    return layer.group.localToWorld(out);
  }

  /**
   * Which beat nodes of orbit `v` a Jammer is muting (bit k = node k). A muted crystal goes dark
   * and flickers crimson; let go, it takes its own colours back at once.
   */
  setJammed(v: number, mask: number): void {
    const layer = this.layers[v];
    if (!layer) return;
    for (const node of layer.nodes) {
      const jammed = ((mask >> node.index) & 1) === 1;
      if (jammed === node.jammed) continue;
      node.jammed = jammed;
      node.coreMat.color.setHex(jammed ? JAM_BODY : node.baseColorHex);
      node.haloMat.color.setHex(jammed ? COLORS.noise : node.haloColorHex);
    }
  }

  /** Let one orbit's nodes recede (card preview draws a ghost over them). */
  setDim(v: number, amount: number): void {
    const layer = this.layers[v];
    if (!layer || layer.dim === amount) return;
    layer.dim = amount;
    const s = 1 - 0.42 * amount;
    for (const node of layer.nodes) node.holder.scale.setScalar(s);
  }

  /** World orientation of an orbit plane. */
  layerWorldQuaternion(v: number, out: THREE.Quaternion): THREE.Quaternion {
    const layer = this.layers[v];
    if (!layer) return out.identity();
    return layer.group.getWorldQuaternion(out);
  }

  /** World-space travel direction of the comet at beat node `k` (for spark drift). */
  nodeTangentWorld(v: number, k: number, out: THREE.Vector3): THREE.Vector3 {
    const layer = this.layers[v];
    const node = layer?.nodes[k];
    if (!layer || !node) return out.set(0, 0, 0);
    out.set(Math.cos(node.theta), 0, Math.sin(node.theta));
    return out.transformDirection(layer.group.matrixWorld);
  }

  flashBeat(v: number, k: number, coincident: boolean): void {
    const layer = this.layers[v];
    if (!layer) return;
    const node = layer.nodes[k];
    if (node) {
      node.flash = 1;
      if (coincident) node.coincidenceFlash = 1;
    }
    layer.trackFlash = Math.max(layer.trackFlash, coincident ? 1.0 : 0.75);
    layer.markerFlare = Math.max(layer.markerFlare, coincident ? 1.0 : 0.85);
  }

  /**
   * A Coincidence struck on this orbit: the polygon joining its beat nodes glints and is
   * gone again in POLY_FLASH_SEC. The polygons are never drawn otherwise.
   */
  flashPolygon(v: number, amount = 1): void {
    const layer = this.layers[v];
    if (!layer || !layer.poly) return;
    layer.polyFlash = 1;
    layer.polyPeak = Math.min(1, amount);
  }

  /** Put every polygon out at once (a card preview ended). */
  hidePolygons(): void {
    for (const layer of this.layers) if (layer) layer.polyFlash = 0;
  }

  flashAll(amount: number): void {
    for (const layer of this.layers) {
      if (!layer) continue;
      layer.trackFlash = Math.max(layer.trackFlash, amount);
      layer.markerFlare = Math.max(layer.markerFlare, amount);
    }
  }

  /**
   * @param cyclePos shared cycle position from the audio clock (0..1)
   * @param playing  whether the sequencer is running (long trails) or idle
   */
  update(dt: number, cyclePos: number, playing: boolean, cycleSec: number): void {
    this.jamClock += dt;
    const speedFactor = Math.max(0.75, Math.min(1.3, 3.2 / cycleSec));
    const targetArc = playing ? 0.95 * speedFactor : 0.24;
    const decayFast = Math.exp(-dt * 6.5);
    const decayMed = Math.exp(-dt * 4.5);
    const theta = cyclePos * TWO_PI;
    const sinT = Math.sin(theta);
    const cosT = Math.cos(theta);

    for (const layer of this.layers) {
      if (!layer) continue;
      const r = layer.spec.r;
      layer.markerGroup.position.set(sinT * r, 0, -cosT * r);

      layer.trackFlash *= decayMed;
      layer.markerFlare *= decayFast;
      if (layer.trackFlash < 0.002) layer.trackFlash = 0;
      if (layer.markerFlare < 0.002) layer.markerFlare = 0;

      const desiredArc = targetArc + layer.markerFlare * 0.22;
      layer.trail.currentArc += (desiredArc - layer.trail.currentArc) * Math.min(1, dt * 8.0);
      updateCometTrail(layer.trail, r, theta, layer.trail.currentArc, layer.markerFlare);

      // The head swells on its beat, but not by much: on the downbeat two or three of them cross the same spoke at once.
      layer.markerGroup.scale.setScalar(1.0 + layer.markerFlare * 0.28);
      layer.markerShellMat.opacity = 0.74 + layer.markerFlare * 0.26;
      const sGlow = 0.7 + layer.markerFlare * 0.3;
      layer.markerGlow.scale.set(sGlow, sGlow, 1);
      layer.markerGlow.material.opacity = 0.44 + layer.markerFlare * 0.1;

      layer.trackMat.emissiveIntensity = 0.48 + Math.min(1, layer.trackFlash) * 0.5;
      layer.auraMat.opacity = 0.14 + Math.min(1, layer.trackFlash) * 0.2;
      if (layer.poly && layer.polyMat) {
        if (layer.polyFlash > 0) layer.polyFlash = Math.max(0, layer.polyFlash - dt / POLY_FLASH_SEC);
        layer.poly.visible = layer.polyFlash > 0;
        // Full at once, then a quick fall: a glint, not a glow.
        layer.polyMat.opacity = POLY_FLASH_OPACITY * layer.polyPeak * Math.pow(layer.polyFlash, 1.6) * (1 - 0.75 * layer.dim);
      }

      for (const node of layer.nodes) {
        // The crystals turn slowly on their mounts: they are objects, not dots.
        node.coreMesh.rotation.y += dt * (node.isBeat0 ? 0.9 : 0.55);
        if (node.jammed) {
          // Muted: no strike, no flare — a dim crystal with an unsteady crimson light in it.
          const f = 0.5 + 0.5 * Math.sin(this.jamClock * 23 + node.index * 1.7) * Math.sin(this.jamClock * 7.3 + node.index);
          node.flash = 0;
          node.coincidenceFlash = 0;
          node.coreMesh.scale.copy(node.baseScale).multiplyScalar(0.86);
          node.coreMat.emissive.setHex(COLORS.noise);
          node.coreMat.emissiveIntensity = 0.08 + 0.3 * f;
          node.haloMesh.scale.set(1, 1, 1);
          node.haloMat.opacity = 0.1 + 0.2 * f;
          node.flare.visible = false;
          continue;
        }
        if (node.flash > 0 || node.coincidenceFlash > 0) {
          node.flash *= decayFast;
          node.coincidenceFlash *= decayMed;
          if (node.flash < 0.002) node.flash = 0;
          if (node.coincidenceFlash < 0.002) node.coincidenceFlash = 0;

          const combined = Math.min(1, Math.max(node.flash, node.coincidenceFlash));
          const pop = 1.0 + Math.min(0.6, node.flash * 0.5 + node.coincidenceFlash * 0.2);
          node.coreMesh.scale.copy(node.baseScale).multiplyScalar(pop);

          this.tmpColor.setHex(node.baseEmissiveHex);
          // Flash toward the orbit's own bright tone (gold on a Coincidence), never to plain white.
          this.tmpColorB.setHex(node.coincidenceFlash > 0.2 ? COLORS.goldWarm : layer.spec.bright);
          this.tmpColor.lerp(this.tmpColorB, combined * 0.4);
          node.coreMat.emissive.copy(this.tmpColor);
          node.coreMat.emissiveIntensity = (node.isBeat0 ? BEAT0_GLOW : NODE_GLOW) + combined * 0.4;

          const haloScale = 1.0 + combined * 0.35;
          node.haloMesh.scale.set(haloScale, haloScale, 1);
          node.haloMat.opacity = Math.min(0.6, (node.isBeat0 ? BEAT0_HALO_OPACITY : HALO_OPACITY) + combined * 0.25);

          // Muzzle flash: big and brief, gone well before the next beat.
          const flare = node.flash * node.flash;
          node.flare.visible = flare > 0.015;
          if (node.flare.visible) {
            const fs = (node.isBeat0 ? 0.6 : 0.5) + flare * 0.5;
            node.flare.scale.set(fs, fs, 1);
            node.flareMat.opacity = Math.min(0.2, flare * 0.28);
          }
        } else {
          node.coreMesh.scale.copy(node.baseScale);
          node.flare.visible = false;
          node.haloMesh.scale.set(1, 1, 1);
          node.haloMat.opacity = node.isBeat0 ? BEAT0_HALO_OPACITY : HALO_OPACITY;
          node.coreMat.emissive.setHex(node.baseEmissiveHex);
          node.coreMat.emissiveIntensity = node.isBeat0 ? BEAT0_GLOW : NODE_GLOW;
        }
      }
    }

    this.meridianGlow *= Math.exp(-dt * 4.2);
    if (this.meridianGlow < 0.002) this.meridianGlow = 0;
    this.tmpColor.setHex(0xc8dcff);
    this.tmpColorB.setHex(COLORS.goldWarm);
    this.tmpColor.lerp(this.tmpColorB, this.meridianGlow);
    for (const rib of this.meridian) {
      rib.uniforms.uOpacity.value = 0.22 + this.meridianGlow * 0.56;
      rib.uniforms.uColor.value.copy(this.tmpColor);
    }
  }

  /** Aligned node positions for a coincidence at `cyclePos`, written into `out`. Returns the count. */
  alignedNodes(cyclePos: number, out: { pos: THREE.Vector3; voice: number }[]): number {
    let count = 0;
    for (let i = 0; i < this.layers.length; i++) {
      const layer = this.layers[i];
      if (!layer) continue;
      let k = Math.round(cyclePos * layer.n) % layer.n;
      if (k < 0) k += layer.n;
      const diff = Math.abs(cyclePos - k / layer.n);
      if (diff > 1e-3 && Math.abs(diff - 1) > 1e-3) continue;
      const slot = out[count];
      if (!slot || !this.nodeWorld(i, k, slot.pos)) continue;
      slot.voice = i;
      layer.nodes[k].coincidenceFlash = 1;
      count++;
    }
    return count;
  }

  dispose(): void {
    for (let v = 0; v < this.layers.length; v++) {
      const layer = this.layers[v];
      if (layer) disposeTree(layer.group, this.shared);
      this.layers[v] = null;
    }
    for (const rib of this.meridian) disposeTree(rib.mesh);
    this.meridian = [];
    this.shared.forEach((g) => g.dispose());
  }
}
