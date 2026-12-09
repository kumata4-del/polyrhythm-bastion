import * as THREE from 'three';
import { COLORS, TWO_PI } from '../config';
import { createRibbon, disposeTree, setRibbonBezier, type Ribbon } from './ribbon';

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
 *
 * All spawn methods take flat positional arguments (zero per-call option objects),
 * and particles are kept in a dense swap-removed array so idle frames do zero work
 * and the GPU only draws live sparks.
 */
export class Effects {
  readonly group = new THREE.Group();
  /** Where an effect appears when it is given no position: the heart. */
  readonly origin = new THREE.Vector3();

  private readonly shockwaves: Shockwave[] = [];
  private readonly arcs: Arc[] = [];
  private readonly domes: Dome[] = [];
  private swActive = 0;
  private arcActive = 0;
  private domeActive = 0;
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
  private pPoints!: THREE.Points;
  private pPosAttr!: THREE.BufferAttribute;
  private pColAttr!: THREE.BufferAttribute;
  private pSizeAttr!: THREE.BufferAttribute;
  private pAlphaAttr!: THREE.BufferAttribute;
  /** Number of live particles packed into slots 0 .. pCount - 1. */
  private pCount = 0;
  private pColDirty = false;
  private pCursor = 0;

  private swQuad!: THREE.PlaneGeometry;
  private domeGeo!: THREE.SphereGeometry;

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
    this.swQuad = new THREE.PlaneGeometry(2, 2);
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
        this.swQuad,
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

  /**
   * Spawn a shockwave ring with flat parameters (zero allocation).
   * Pass `position = null` to spawn at `this.origin` (the heart).
   */
  spawnShockwave(
    color: number,
    startRadius: number,
    endRadius: number,
    worldWidth: number,
    duration: number,
    opacity: number,
    position: Vec3Like | null = null,
    quaternion: THREE.Quaternion | null = null,
    delay = 0,
    follow = false,
    sustain = false,
  ): void {
    let slot: Shockwave | null = null;
    let oldest: Shockwave | null = null;
    for (let i = 0; i < SHOCKWAVE_POOL; i++) {
      const s = this.shockwaves[i];
      if (!s.active) {
        slot = s;
        break;
      }
      if (!oldest || s.age > oldest.age) oldest = s;
    }
    slot = slot ?? oldest;
    if (!slot) return;

    if (!slot.active) this.swActive++;
    slot.active = true;
    slot.age = 0;
    slot.delay = delay;
    slot.duration = duration;
    slot.startRadius = startRadius;
    slot.endRadius = endRadius;
    slot.worldWidth = worldWidth;
    slot.maxOpacity = opacity;
    slot.uniforms.uColor.value.setHex(color);
    slot.follow = follow;
    slot.sustain = sustain;
    slot.uniforms.uFront.value = sustain ? 1 : 0;
    slot.uniforms.uRingWidth.value = this.ringWidth(worldWidth, startRadius);
    slot.uniforms.uOpacity.value = 0;

    if (position) slot.mesh.position.set(position.x, position.y, position.z);
    else slot.mesh.position.copy(this.origin);
    if (quaternion) slot.mesh.quaternion.copy(quaternion).multiply(Q_FLAT);
    else slot.mesh.quaternion.copy(Q_FLAT);
    slot.mesh.scale.set(startRadius / RING_AT, startRadius / RING_AT, 1);
    slot.mesh.visible = delay <= 0;
  }

  /** Ring width in quad units for a constant width in world units. */
  private ringWidth(worldWidth: number, radius: number): number {
    return Math.max(0.01, Math.min(0.18, (worldWidth * RING_AT) / Math.max(0.35, radius)));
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

  spawnArc(
    from: Vec3Like,
    to: Vec3Like,
    color: number,
    duration: number,
    opacity: number,
    halfWidth: number,
    arch = 0.5,
    jitter = 0,
  ): void {
    let slot: Arc | null = null;
    let oldest: Arc | null = null;
    for (let i = 0; i < ARC_POOL; i++) {
      const a = this.arcs[i];
      if (!a.active) {
        slot = a;
        break;
      }
      if (!oldest || a.age / a.duration > oldest.age / oldest.duration) oldest = a;
    }
    slot = slot ?? oldest;
    if (!slot) return;

    if (!slot.active) this.arcActive++;
    slot.p0.set(from.x, from.y, from.z);
    slot.p1.set(to.x, to.y, to.z);
    slot.ctrl.addVectors(slot.p0, slot.p1).multiplyScalar(0.5);
    slot.ctrl.y += arch;
    slot.halfWidth = halfWidth;
    slot.jitter = jitter;
    slot.jitterClock = 0;
    setRibbonBezier(slot.ribbon, slot.p0, slot.ctrl, slot.p1, halfWidth, jitter);

    slot.active = true;
    slot.age = 0;
    slot.duration = duration;
    slot.maxOpacity = opacity;
    slot.ribbon.uniforms.uColor.value.setHex(color);
    slot.ribbon.uniforms.uOpacity.value = opacity;
    slot.ribbon.mesh.visible = true;
  }

  // ---------------------------------------------------------------------------
  // Domes: a thin shell swelling out of the floor (orbit C's gravity wave)
  // ---------------------------------------------------------------------------
  private buildDomes(): void {
    this.domeGeo = new THREE.SphereGeometry(1, 36, 12, 0, TWO_PI, 0, Math.PI / 2);
    for (let i = 0; i < DOME_POOL; i++) {
      const uniforms = {
        uColor: { value: new THREE.Color(COLORS.goldWarm) },
        uOpacity: { value: 0 },
        uTime: { value: 0 },
      };
      const mesh = new THREE.Mesh(
        this.domeGeo,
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

  spawnDome(position: Vec3Like, radius: number, color: number, duration: number, opacity: number): void {
    let slot: Dome | null = null;
    let oldest: Dome | null = null;
    for (let i = 0; i < DOME_POOL; i++) {
      const d = this.domes[i];
      if (!d.active) {
        slot = d;
        break;
      }
      if (!oldest || d.age / d.duration > oldest.age / oldest.duration) oldest = d;
    }
    slot = slot ?? oldest;
    if (!slot) return;
    if (!slot.active) this.domeActive++;
    slot.active = true;
    slot.age = 0;
    slot.duration = duration;
    slot.radius = radius;
    slot.maxOpacity = opacity;
    slot.uniforms.uColor.value.setHex(color);
    slot.uniforms.uOpacity.value = opacity;
    slot.mesh.position.set(position.x, position.y, position.z);
    slot.mesh.scale.setScalar(radius * 0.3);
    slot.mesh.visible = true;
  }

  // ---------------------------------------------------------------------------
  // Spark particles (dense swap-removed pool: GPU draws only live sparks)
  // ---------------------------------------------------------------------------
  private buildParticles(): void {
    this.pPosAttr = new THREE.BufferAttribute(this.pPos, 3).setUsage(THREE.DynamicDrawUsage);
    this.pColAttr = new THREE.BufferAttribute(this.pCol, 3).setUsage(THREE.DynamicDrawUsage);
    this.pSizeAttr = new THREE.BufferAttribute(this.pSize, 1).setUsage(THREE.DynamicDrawUsage);
    this.pAlphaAttr = new THREE.BufferAttribute(this.pAlpha, 1).setUsage(THREE.DynamicDrawUsage);
    this.pGeo.setAttribute('position', this.pPosAttr);
    this.pGeo.setAttribute('aColor', this.pColAttr);
    this.pGeo.setAttribute('aSize', this.pSizeAttr);
    this.pGeo.setAttribute('aAlpha', this.pAlphaAttr);
    this.pGeo.setDrawRange(0, 0);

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
    this.pPoints = new THREE.Points(this.pGeo, mat);
    this.pPoints.frustumCulled = false;
    this.pPoints.visible = false;
    this.group.add(this.pPoints);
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
    const r = this.tmpColor.r;
    const g = this.tmpColor.g;
    const b = this.tmpColor.b;
    const dx0 = drift ? drift.x * 0.65 : 0;
    const dy0 = drift ? drift.y * 0.65 : 0;
    const dz0 = drift ? drift.z * 0.65 : 0;
    const span = speedMax - speedMin;

    for (let i = 0; i < count; i++) {
      let idx: number;
      if (this.pCount < PARTICLE_POOL) {
        idx = this.pCount++;
      } else {
        idx = this.pCursor;
        this.pCursor = (idx + 1) % PARTICLE_POOL;
      }
      const theta = Math.random() * TWO_PI;
      const cosPhi = 2 * Math.random() - 1;
      const sinPhi = Math.sqrt(Math.max(0, 1 - cosPhi * cosPhi));
      const dx = sinPhi * Math.cos(theta);
      const dy = cosPhi * 0.72 + 0.22;
      const dz = sinPhi * Math.sin(theta);
      const spd = speedMin + Math.random() * span;
      const i3 = idx * 3;

      this.pPos[i3] = origin.x + dx * 0.06;
      this.pPos[i3 + 1] = origin.y + dy * 0.06;
      this.pPos[i3 + 2] = origin.z + dz * 0.06;
      this.pVel[i3] = dx * spd + dx0;
      this.pVel[i3 + 1] = dy * spd + dy0;
      this.pVel[i3 + 2] = dz * spd + dz0;

      const whiteMix = Math.random() * 0.12;
      this.pCol[i3] = r + (1 - r) * whiteMix;
      this.pCol[i3 + 1] = g + (1 - g) * whiteMix;
      this.pCol[i3 + 2] = b + (1 - b) * whiteMix;

      const sz = (2.0 + Math.random() * 2.4) * sizeScale;
      this.pBase[idx] = sz;
      this.pSize[idx] = sz;
      // Born dim: a burst starts as a tight cluster, and thirty additive sprites on one spot would be a white blob.
      this.pAlpha[idx] = 0.2;
      this.pAge[idx] = 0;
      this.pLife[idx] = 0.48 + Math.random() * 0.52;
    }
    this.pColDirty = true;
  }

  // ---------------------------------------------------------------------------
  update(dt: number, pixelRatio: number): void {
    this.pUniforms.uPixelRatio.value = pixelRatio;

    if (this.swActive > 0) {
      for (let i = 0; i < SHOCKWAVE_POOL; i++) {
        const sw = this.shockwaves[i];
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
          this.swActive--;
          continue;
        }
        const rad = sw.startRadius + (sw.endRadius - sw.startRadius) * shockwaveEase(prog);
        sw.mesh.scale.set(rad / RING_AT, rad / RING_AT, 1);
        if (sw.follow) sw.mesh.position.copy(this.origin);
        sw.uniforms.uRingWidth.value = this.ringWidth(sw.worldWidth, rad);
        // A striking wave holds its light until it has arrived, then goes out where it stopped.
        sw.uniforms.uOpacity.value = sw.maxOpacity * (sw.sustain ? 1 - Math.pow(prog, 3.5) : (1 - prog) * (1 - prog));
      }
    }

    if (this.arcActive > 0) {
      for (let i = 0; i < ARC_POOL; i++) {
        const arc = this.arcs[i];
        if (!arc.active) continue;
        arc.age += dt;
        const ap = arc.age / arc.duration;
        if (ap >= 1) {
          arc.active = false;
          arc.ribbon.mesh.visible = false;
          this.arcActive--;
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
    }

    if (this.domeActive > 0) {
      for (let i = 0; i < DOME_POOL; i++) {
        const dome = this.domes[i];
        if (!dome.active) continue;
        dome.age += dt;
        const dp = dome.age / dome.duration;
        if (dp >= 1) {
          dome.active = false;
          dome.mesh.visible = false;
          this.domeActive--;
          continue;
        }
        // Swells fast to its full radius, then hangs and thins.
        const inv = 1 - Math.min(1, dp / 0.45);
        const grow = 1 - inv * inv * inv;
        dome.mesh.scale.setScalar(dome.radius * (0.3 + 0.7 * grow));
        dome.uniforms.uOpacity.value = dome.maxOpacity * Math.pow(1 - dp, 1.3);
        dome.uniforms.uTime.value += dt;
      }
    }

    let n = this.pCount;
    if (n > 0) {
      const damping = Math.exp(-dt * 2.1);
      const lift = dt * 0.28;
      let p = 0;
      while (p < n) {
        const age = (this.pAge[p] += dt);
        const pp = age / this.pLife[p];
        if (pp >= 1) {
          // Swap with the last live particle so slots 0 .. n - 1 stay dense.
          n--;
          if (p < n) {
            const dst3 = p * 3;
            const src3 = n * 3;
            this.pPos[dst3] = this.pPos[src3];
            this.pPos[dst3 + 1] = this.pPos[src3 + 1];
            this.pPos[dst3 + 2] = this.pPos[src3 + 2];
            this.pVel[dst3] = this.pVel[src3];
            this.pVel[dst3 + 1] = this.pVel[src3 + 1];
            this.pVel[dst3 + 2] = this.pVel[src3 + 2];
            this.pCol[dst3] = this.pCol[src3];
            this.pCol[dst3 + 1] = this.pCol[src3 + 1];
            this.pCol[dst3 + 2] = this.pCol[src3 + 2];
            this.pBase[p] = this.pBase[n];
            this.pSize[p] = this.pSize[n];
            this.pAlpha[p] = this.pAlpha[n];
            this.pAge[p] = this.pAge[n];
            this.pLife[p] = this.pLife[n];
            this.pColDirty = true;
          }
          continue;
        }
        const i3 = p * 3;
        const vx = this.pVel[i3] * damping;
        const vy = this.pVel[i3 + 1] * damping + lift;
        const vz = this.pVel[i3 + 2] * damping;
        this.pVel[i3] = vx;
        this.pVel[i3 + 1] = vy;
        this.pVel[i3 + 2] = vz;
        this.pPos[i3] += vx * dt;
        this.pPos[i3 + 1] += vy * dt;
        this.pPos[i3 + 2] += vz * dt;
        // Fades in over the first tenth of a second (while the cluster spreads), then out over its life.
        const rem = 1 - pp;
        this.pAlpha[p] = 0.75 * Math.pow(rem, 1.45) * Math.min(1, 0.25 + age * 7.5);
        this.pSize[p] = this.pBase[p] * (0.48 + 0.62 * rem);
        p++;
      }
      this.pCount = n;
      this.pGeo.setDrawRange(0, n);
      this.pPoints.visible = n > 0;
      if (n > 0) {
        this.pPosAttr.needsUpdate = true;
        this.pSizeAttr.needsUpdate = true;
        this.pAlphaAttr.needsUpdate = true;
        if (this.pColDirty) {
          this.pColAttr.needsUpdate = true;
          this.pColDirty = false;
        }
      } else {
        this.pColDirty = false;
      }
    }
  }

  /** Kill everything in flight (used on retry). */
  clear(): void {
    for (let i = 0; i < SHOCKWAVE_POOL; i++) {
      this.shockwaves[i].active = false;
      this.shockwaves[i].mesh.visible = false;
    }
    for (let i = 0; i < ARC_POOL; i++) {
      this.arcs[i].active = false;
      this.arcs[i].ribbon.mesh.visible = false;
    }
    for (let i = 0; i < DOME_POOL; i++) {
      this.domes[i].active = false;
      this.domes[i].mesh.visible = false;
    }
    this.swActive = 0;
    this.arcActive = 0;
    this.domeActive = 0;
    this.pCount = 0;
    this.pCursor = 0;
    this.pColDirty = false;
    this.pGeo.setDrawRange(0, 0);
    this.pPoints.visible = false;
  }

  dispose(): void {
    disposeTree(this.group);
  }
}
