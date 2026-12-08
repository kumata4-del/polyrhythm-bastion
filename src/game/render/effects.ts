import * as THREE from 'three';
import { COLORS, TWO_PI } from '../config';
import { createRibbon, setRibbonBezier, type Ribbon } from './ribbon';

const SHOCKWAVE_POOL = 30;
const ARC_POOL = 56;
const DOME_POOL = 8;
const PARTICLE_POOL = 1600;
const ARC_SEGMENTS = 20;
const JITTER_INTERVAL = 0.045;

const Q_FLAT = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);

interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

export interface ShockwaveOpts {
  color?: number;
  startRadius?: number;
  endRadius?: number;
  worldWidth?: number;
  duration?: number;
  delay?: number;
  opacity?: number;
  position?: Vec3Like;
  /** World orientation of the plane the ring lies in (defaults to the ground plane). */
  quaternion?: THREE.Quaternion;
  /** The ring rides with `origin` (the heart) instead of staying where it was thrown. */
  follow?: boolean;
  /**
   * A wave that strikes: the ring has a hard leading edge and stays bright until it has
   * reached its full radius, so where it stops — and what it reached — can be read.
   */
  sustain?: boolean;
}

interface Shockwave {
  mesh: THREE.Mesh;
  uniforms: {
    uColor: { value: THREE.Color };
    uOpacity: { value: number };
    uRingWidth: { value: number };
    uFront: { value: number };
  };
  follow: boolean;
  sustain: boolean;
  active: boolean;
  age: number;
  duration: number;
  delay: number;
  startRadius: number;
  endRadius: number;
  worldWidth: number;
  maxOpacity: number;
}

export interface ArcOpts {
  from: Vec3Like;
  to: Vec3Like;
  /** Height of the arch above the straight line. */
  arch?: number;
  color?: number;
  duration?: number;
  opacity?: number;
  halfWidth?: number;
  /** > 0 turns the arc into a flickering lightning bolt. */
  jitter?: number;
}

interface Arc {
  ribbon: Ribbon;
  active: boolean;
  age: number;
  duration: number;
  maxOpacity: number;
  halfWidth: number;
  jitter: number;
  jitterClock: number;
  p0: THREE.Vector3;
  ctrl: THREE.Vector3;
  p1: THREE.Vector3;
}

export interface DomeOpts {
  position: Vec3Like;
  radius: number;
  color?: number;
  duration?: number;
  opacity?: number;
}

interface Dome {
  mesh: THREE.Mesh;
  uniforms: { uColor: { value: THREE.Color }; uOpacity: { value: number }; uTime: { value: number } };
  active: boolean;
  age: number;
  duration: number;
  radius: number;
  maxOpacity: number;
}

/**
 * Shockwaves ease out with this exponent. Gameplay damage waves use the same curve, so a
 * wave's front is at the ring's radius on every frame, not only at the end.
 */
export function shockwaveEase(progress: number): number {
  return 1 - Math.pow(1 - progress, 2.4);
}

/**
 * Where on its quad the ring is drawn (the rest is room for its halo). The quad is scaled
 * by radius / RING_AT, so the bright line sits at exactly the radius that was asked for.
 */
const RING_AT = 0.9;

/**
 * Pooled transient effects: shockwave rings, arcs / beams / lightning, domes,
 * spark particles. Everything here is additive, so every opacity is capped
 * below 1 and nothing mixes far toward white: stacked effects must keep their
 * hue instead of burning the middle of the screen out.
 */
export class Effects {
  readonly group = new THREE.Group();
  /** Where an effect appears when it is given no position: the heart. */
  readonly origin = new THREE.Vector3();

  private readonly shockwaves: Shockwave[] = [];
  private readonly arcs: Arc[] = [];
  private readonly domes: Dome[] = [];
  private readonly tmpColor = new THREE.Color();

  private readonly pGeo = new THREE.BufferGeometry();
  private readonly pUniforms = { uPixelRatio: { value: 1 } };
  private readonly pPos = new Float32Array(PARTICLE_POOL * 3);
  private readonly pCol = new Float32Array(PARTICLE_POOL * 3);
  private readonly pSize = new Float32Array(PARTICLE_POOL);
  private readonly pAlpha = new Float32Array(PARTICLE_POOL);
  private readonly pVel = new Float32Array(PARTICLE_POOL * 3);
  private readonly pAge = new Float32Array(PARTICLE_POOL);
  private readonly pLife = new Float32Array(PARTICLE_POOL);
  private readonly pBase = new Float32Array(PARTICLE_POOL);
  private pCursor = 0;
  private pDirty = false;

  constructor() {
    this.group.name = 'effects';
    this.buildShockwaves();
    this.buildArcs();
    this.buildDomes();
    this.buildParticles();
  }

  // ---------------------------------------------------------------------------
  // Razor-crisp shockwave rings (constant world-space filament width)
  // ---------------------------------------------------------------------------
  private buildShockwaves(): void {
    const quad = new THREE.PlaneGeometry(2, 2);
    const vertexShader = /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`;
    const fragmentShader = /* glsl */ `
      uniform vec3 uColor;
      uniform float uOpacity;
      uniform float uRingWidth;
      uniform float uFront;
      varying vec2 vUv;
      const float RING_AT = ${RING_AT.toFixed(3)};
      void main() {
        vec2 p = (vUv - 0.5) * 2.0;
        float r = length(p);
        if (r > 1.0) discard;
        float d = abs(r - RING_AT);
        float w = max(0.008, uRingWidth);
        // A striking wave (uFront = 1) is cut hard on its leading side: nothing glows past the radius it has reached.
        float ahead = step(RING_AT, r) * uFront;
        float crisp = exp(-pow(d / (w * mix(1.0, 0.3, ahead)), 2.0));
        float halo = exp(-pow(d / (w * 2.6), 2.0)) * 0.18 * (1.0 - ahead);
        float wake = smoothstep(RING_AT, RING_AT - w * 4.5, r) * smoothstep(0.0, RING_AT, r) * (0.05 + 0.05 * uFront);
        float a = (crisp + halo + wake) * uOpacity;
        if (a < 0.003) discard;
        gl_FragColor = vec4(uColor, clamp(a, 0.0, 0.7));
      }`;

    for (let i = 0; i < SHOCKWAVE_POOL; i++) {
      const uniforms = {
        uColor: { value: new THREE.Color(COLORS.goldWarm) },
        uOpacity: { value: 0 },
        uRingWidth: { value: 0.04 },
        uFront: { value: 0 },
      };
      const mesh = new THREE.Mesh(
        quad,
        new THREE.ShaderMaterial({
          uniforms,
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
          vertexShader,
          fragmentShader,
        }),
      );
      mesh.visible = false;
      mesh.frustumCulled = false;
      this.group.add(mesh);
      this.shockwaves.push({
        mesh,
        uniforms,
        follow: false,
        sustain: false,
        active: false,
        age: 0,
        duration: 0.8,
        delay: 0,
        startRadius: 0.5,
        endRadius: 5,
        worldWidth: 0.075,
        maxOpacity: 0.62,
      });
    }
  }

  spawnShockwave(o: ShockwaveOpts): void {
    let slot: Shockwave | null = null;
    let oldest: Shockwave | null = null;
    for (const s of this.shockwaves) {
      if (!s.active) {
        slot = s;
        break;
      }
      if (!oldest || s.age > oldest.age) oldest = s;
    }
    slot = slot ?? oldest;
    if (!slot) return;

    slot.active = true;
    slot.age = 0;
    slot.delay = o.delay ?? 0;
    slot.duration = o.duration ?? 0.78;
    slot.startRadius = o.startRadius ?? 0.48;
    slot.endRadius = o.endRadius ?? 5.2;
    slot.worldWidth = o.worldWidth ?? 0.075;
    slot.maxOpacity = o.opacity ?? 0.6;
    slot.uniforms.uColor.value.setHex(o.color ?? COLORS.goldWarm);
    slot.follow = o.follow ?? false;
    slot.sustain = o.sustain ?? false;
    slot.uniforms.uFront.value = slot.sustain ? 1 : 0;
    slot.uniforms.uRingWidth.value = this.ringWidth(slot.worldWidth, slot.startRadius);
    slot.uniforms.uOpacity.value = 0;

    if (o.position) slot.mesh.position.set(o.position.x, o.position.y, o.position.z);
    else slot.mesh.position.copy(this.origin);
    if (o.quaternion) slot.mesh.quaternion.copy(o.quaternion).multiply(Q_FLAT);
    else slot.mesh.quaternion.copy(Q_FLAT);
    slot.mesh.scale.set(slot.startRadius / RING_AT, slot.startRadius / RING_AT, 1);
    slot.mesh.visible = slot.delay <= 0;
  }

  /** Ring width in quad units for a constant width in world units. */
  private ringWidth(worldWidth: number, radius: number): number {
    return Math.max(0.01, Math.min(0.18, (worldWidth * RING_AT) / Math.max(0.35, radius)));
  }

  /**
   * World radius of the brightest live ring that rides with the heart (0 when there is none).
   * Only for checking the picture against the damage wave it stands for.
   */
  followRadius(): number {
    let best = 0;
    let bestOpacity = 0;
    for (const sw of this.shockwaves) {
      if (!sw.active || !sw.follow || !sw.sustain || sw.delay > 0 || sw.maxOpacity < bestOpacity) continue;
      bestOpacity = sw.maxOpacity;
      best = sw.mesh.scale.x * RING_AT;
    }
    return best;
  }

  // ---------------------------------------------------------------------------
  // Arcs: resonance arcs, node beams and lightning share one ribbon pool
  // ---------------------------------------------------------------------------
  private buildArcs(): void {
    for (let i = 0; i < ARC_POOL; i++) {
      const ribbon = createRibbon(ARC_SEGMENTS, COLORS.coincidence, true);
      this.group.add(ribbon.mesh);
      this.arcs.push({
        ribbon,
        active: false,
        age: 0,
        duration: 0.6,
        maxOpacity: 0.88,
        halfWidth: 0.046,
        jitter: 0,
        jitterClock: 0,
        p0: new THREE.Vector3(),
        ctrl: new THREE.Vector3(),
        p1: new THREE.Vector3(),
      });
    }
  }

  spawnArc(o: ArcOpts): void {
    let slot: Arc | null = null;
    let oldest: Arc | null = null;
    for (const a of this.arcs) {
      if (!a.active) {
        slot = a;
        break;
      }
      if (!oldest || a.age / a.duration > oldest.age / oldest.duration) oldest = a;
    }
    slot = slot ?? oldest;
    if (!slot) return;

    slot.p0.set(o.from.x, o.from.y, o.from.z);
    slot.p1.set(o.to.x, o.to.y, o.to.z);
    slot.ctrl.addVectors(slot.p0, slot.p1).multiplyScalar(0.5);
    slot.ctrl.y += o.arch ?? 0.5;
    slot.halfWidth = o.halfWidth ?? 0.046;
    slot.jitter = o.jitter ?? 0;
    slot.jitterClock = 0;
    setRibbonBezier(slot.ribbon, slot.p0, slot.ctrl, slot.p1, slot.halfWidth, slot.jitter);

    slot.active = true;
    slot.age = 0;
    slot.duration = o.duration ?? 0.6;
    slot.maxOpacity = o.opacity ?? 0.9;
    slot.ribbon.uniforms.uColor.value.setHex(o.color ?? COLORS.coincidence);
    slot.ribbon.uniforms.uOpacity.value = slot.maxOpacity;
    slot.ribbon.mesh.visible = true;
  }

  // ---------------------------------------------------------------------------
  // Domes: a thin shell swelling out of the floor (orbit C's gravity wave)
  // ---------------------------------------------------------------------------
  private buildDomes(): void {
    const geo = new THREE.SphereGeometry(1, 36, 12, 0, TWO_PI, 0, Math.PI / 2);
    for (let i = 0; i < DOME_POOL; i++) {
      const uniforms = {
        uColor: { value: new THREE.Color(COLORS.goldWarm) },
        uOpacity: { value: 0 },
        uTime: { value: 0 },
      };
      const mesh = new THREE.Mesh(
        geo,
        new THREE.ShaderMaterial({
          uniforms,
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
          vertexShader: /* glsl */ `
            varying vec3 vNormalView;
            varying vec3 vViewDir;
            varying float vHeight;
            void main() {
              vHeight = position.y;
              vec4 mv = modelViewMatrix * vec4(position, 1.0);
              vNormalView = normalize(normalMatrix * normal);
              vViewDir = normalize(-mv.xyz);
              gl_Position = projectionMatrix * mv;
            }`,
          fragmentShader: /* glsl */ `
            uniform vec3 uColor;
            uniform float uOpacity;
            uniform float uTime;
            varying vec3 vNormalView;
            varying vec3 vViewDir;
            varying float vHeight;
            void main() {
              // A shell, not a ball: light only where the surface turns away, plus latitude lines sinking to the floor.
              float ndv = abs(dot(normalize(vNormalView), normalize(vViewDir)));
              float rim = pow(1.0 - ndv, 2.4);
              float bands = smoothstep(0.82, 0.95, fract(vHeight * 5.0 + uTime * 1.4)) * 0.35;
              float foot = exp(-vHeight * 9.0) * 0.5;
              float a = (rim * 0.75 + bands + foot) * uOpacity;
              if (a < 0.004) discard;
              gl_FragColor = vec4(uColor, clamp(a, 0.0, 0.6));
            }`,
        }),
      );
      mesh.visible = false;
      mesh.frustumCulled = false;
      this.group.add(mesh);
      this.domes.push({ mesh, uniforms, active: false, age: 0, duration: 0.5, radius: 1, maxOpacity: 0.6 });
    }
  }

  spawnDome(o: DomeOpts): void {
    let slot: Dome | null = null;
    let oldest: Dome | null = null;
    for (const d of this.domes) {
      if (!d.active) {
        slot = d;
        break;
      }
      if (!oldest || d.age / d.duration > oldest.age / oldest.duration) oldest = d;
    }
    slot = slot ?? oldest;
    if (!slot) return;
    slot.active = true;
    slot.age = 0;
    slot.duration = o.duration ?? 0.55;
    slot.radius = o.radius;
    slot.maxOpacity = o.opacity ?? 0.6;
    slot.uniforms.uColor.value.setHex(o.color ?? COLORS.goldWarm);
    slot.uniforms.uOpacity.value = slot.maxOpacity;
    slot.mesh.position.set(o.position.x, o.position.y, o.position.z);
    slot.mesh.scale.setScalar(o.radius * 0.3);
    slot.mesh.visible = true;
  }

  // ---------------------------------------------------------------------------
  // Spark particles
  // ---------------------------------------------------------------------------
  private buildParticles(): void {
    this.pGeo.setAttribute('position', new THREE.BufferAttribute(this.pPos, 3));
    this.pGeo.setAttribute('aColor', new THREE.BufferAttribute(this.pCol, 3));
    this.pGeo.setAttribute('aSize', new THREE.BufferAttribute(this.pSize, 1));
    this.pGeo.setAttribute('aAlpha', new THREE.BufferAttribute(this.pAlpha, 1));

    const mat = new THREE.ShaderMaterial({
      uniforms: this.pUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        uniform float uPixelRatio;
        attribute vec3 aColor;
        attribute float aSize;
        attribute float aAlpha;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vColor = aColor;
          vAlpha = aAlpha;
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          float dist = max(1.0, -mvPos.z);
          gl_PointSize = clamp(aSize * uPixelRatio * (76.0 / dist), 1.8, 24.0);
          gl_Position = projectionMatrix * mvPos;
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          if (vAlpha <= 0.004) discard;
          vec2 uv = gl_PointCoord - vec2(0.5);
          float r2 = dot(uv, uv);
          if (r2 > 0.25) discard;
          float core = exp(-r2 * 30.0);
          float glow = exp(-r2 * 8.5) * 0.45;
          vec3 col = mix(vColor, vec3(1.0, 0.98, 0.92), core * 0.12);
          gl_FragColor = vec4(col, clamp((core + glow) * vAlpha, 0.0, 0.7));
        }`,
    });
    const points = new THREE.Points(this.pGeo, mat);
    points.frustumCulled = false;
    this.group.add(points);
  }

  /**
   * Burst of sparks. `drift` adds a shared velocity (e.g. the orbit tangent or
   * the direction a destroyed enemy was knocked).
   */
  burst(
    origin: Vec3Like,
    count: number,
    colorHex: number,
    speedMin: number,
    speedMax: number,
    sizeScale = 1,
    drift?: Vec3Like,
  ): void {
    this.tmpColor.setHex(colorHex);
    const { r, g, b } = this.tmpColor;
    const dx0 = drift ? drift.x * 0.65 : 0;
    const dy0 = drift ? drift.y * 0.65 : 0;
    const dz0 = drift ? drift.z * 0.65 : 0;

    for (let i = 0; i < count; i++) {
      const idx = this.pCursor;
      this.pCursor = (idx + 1) % PARTICLE_POOL;
      const theta = Math.random() * TWO_PI;
      const phi = Math.acos(2 * Math.random() - 1);
      const sinPhi = Math.sin(phi);
      const dx = sinPhi * Math.cos(theta);
      const dy = Math.cos(phi) * 0.72 + 0.22;
      const dz = sinPhi * Math.sin(theta);
      const spd = speedMin + Math.random() * (speedMax - speedMin);

      this.pPos[idx * 3] = origin.x + dx * 0.06;
      this.pPos[idx * 3 + 1] = origin.y + dy * 0.06;
      this.pPos[idx * 3 + 2] = origin.z + dz * 0.06;
      this.pVel[idx * 3] = dx * spd + dx0;
      this.pVel[idx * 3 + 1] = dy * spd + dy0;
      this.pVel[idx * 3 + 2] = dz * spd + dz0;

      const whiteMix = Math.random() * 0.12;
      this.pCol[idx * 3] = r + (1 - r) * whiteMix;
      this.pCol[idx * 3 + 1] = g + (1 - g) * whiteMix;
      this.pCol[idx * 3 + 2] = b + (1 - b) * whiteMix;

      const sz = (2.0 + Math.random() * 2.4) * sizeScale;
      this.pBase[idx] = sz;
      this.pSize[idx] = sz;
      // Born dim: a burst starts as a tight cluster, and thirty additive sprites on one spot would be a white blob.
      this.pAlpha[idx] = 0.2;
      this.pAge[idx] = 0;
      this.pLife[idx] = 0.48 + Math.random() * 0.52;
    }
    this.pDirty = true;
  }

  // ---------------------------------------------------------------------------
  update(dt: number, pixelRatio: number): void {
    this.pUniforms.uPixelRatio.value = pixelRatio;

    for (const sw of this.shockwaves) {
      if (!sw.active) continue;
      if (sw.delay > 0) {
        sw.delay -= dt;
        if (sw.delay > 0) continue;
        sw.mesh.visible = true;
      }
      sw.age += dt;
      const prog = sw.age / sw.duration;
      if (prog >= 1) {
        sw.active = false;
        sw.mesh.visible = false;
        continue;
      }
      const rad = sw.startRadius + (sw.endRadius - sw.startRadius) * shockwaveEase(prog);
      sw.mesh.scale.set(rad / RING_AT, rad / RING_AT, 1);
      if (sw.follow) sw.mesh.position.copy(this.origin);
      sw.uniforms.uRingWidth.value = this.ringWidth(sw.worldWidth, rad);
      // A striking wave holds its light until it has arrived, then goes out where it stopped.
      sw.uniforms.uOpacity.value = sw.maxOpacity * (sw.sustain ? 1 - Math.pow(prog, 3.5) : Math.pow(1 - prog, 2.0));
    }

    for (const arc of this.arcs) {
      if (!arc.active) continue;
      arc.age += dt;
      const ap = arc.age / arc.duration;
      if (ap >= 1) {
        arc.active = false;
        arc.ribbon.mesh.visible = false;
        continue;
      }
      if (arc.jitter > 0) {
        arc.jitterClock += dt;
        if (arc.jitterClock >= JITTER_INTERVAL) {
          arc.jitterClock = 0;
          setRibbonBezier(arc.ribbon, arc.p0, arc.ctrl, arc.p1, arc.halfWidth, arc.jitter);
        }
      }
      arc.ribbon.uniforms.uOpacity.value = arc.maxOpacity * Math.pow(1 - ap, 1.65);
    }

    for (const dome of this.domes) {
      if (!dome.active) continue;
      dome.age += dt;
      const dp = dome.age / dome.duration;
      if (dp >= 1) {
        dome.active = false;
        dome.mesh.visible = false;
        continue;
      }
      // Swells fast to its full radius, then hangs and thins.
      const grow = 1 - Math.pow(1 - Math.min(1, dp / 0.45), 3);
      dome.mesh.scale.setScalar(dome.radius * (0.3 + 0.7 * grow));
      dome.uniforms.uOpacity.value = dome.maxOpacity * Math.pow(1 - dp, 1.3);
      dome.uniforms.uTime.value += dt;
    }

    let anyAlive = false;
    const damping = Math.exp(-dt * 2.1);
    for (let p = 0; p < PARTICLE_POOL; p++) {
      if (this.pLife[p] <= 0) continue;
      this.pAge[p] += dt;
      const pp = this.pAge[p] / this.pLife[p];
      if (pp >= 1) {
        this.pLife[p] = 0;
        this.pAlpha[p] = 0;
        this.pDirty = true;
        continue;
      }
      anyAlive = true;
      const i3 = p * 3;
      this.pVel[i3] *= damping;
      this.pVel[i3 + 1] = this.pVel[i3 + 1] * damping + dt * 0.28;
      this.pVel[i3 + 2] *= damping;
      this.pPos[i3] += this.pVel[i3] * dt;
      this.pPos[i3 + 1] += this.pVel[i3 + 1] * dt;
      this.pPos[i3 + 2] += this.pVel[i3 + 2] * dt;
      // Fades in over the first tenth of a second (while the cluster spreads), then out over its life.
      this.pAlpha[p] = 0.75 * Math.pow(1 - pp, 1.45) * Math.min(1, 0.25 + this.pAge[p] * 7.5);
      this.pSize[p] = this.pBase[p] * (0.48 + 0.62 * (1 - pp));
    }
    if (anyAlive || this.pDirty) {
      this.pGeo.attributes.position.needsUpdate = true;
      this.pGeo.attributes.aColor.needsUpdate = true;
      this.pGeo.attributes.aSize.needsUpdate = true;
      this.pGeo.attributes.aAlpha.needsUpdate = true;
      this.pDirty = false;
    }
  }

  /** Kill everything in flight (used on retry). */
  clear(): void {
    for (const sw of this.shockwaves) {
      sw.active = false;
      sw.mesh.visible = false;
    }
    for (const arc of this.arcs) {
      arc.active = false;
      arc.ribbon.mesh.visible = false;
    }
    for (const dome of this.domes) {
      dome.active = false;
      dome.mesh.visible = false;
    }
    this.pLife.fill(0);
    this.pAlpha.fill(0);
    this.pDirty = true;
  }
}
