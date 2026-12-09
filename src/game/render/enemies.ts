import * as THREE from 'three';
import { ARENA, BALANCE, COLORS, ENEMY_SPECS, MAX_ENEMIES, type EnemyKind, type EnemyShape } from '../config';
import { decayKnockStress, holdsHere } from '../sim/rules';

export interface Enemy {
  active: boolean;
  /** Index inside `EnemyField.active` (-1 while inactive), for O(1) swap-remove. */
  activeIdx: number;
  /** Unique per spawn; pooled slots are reused, ids are not. */
  uid: number;
  kind: EnemyKind;
  /**
   * Polar position around the heart (theta 0 points at -Z, matching the orbits).
   * Derived from `pos` every step: the heart moves, the world position is the truth.
   */
  r: number;
  theta: number;
  y0: number;
  hp: number;
  maxHp: number;
  speed: number;
  drift: number;
  /** Sideways fling (rad/s) that dies away: Mites scattering from a Splitter. */
  scatter: number;
  /** Outward knockback speed, decays quickly. */
  knock: number;
  /** How braced it is against the heart's waves: each push adds one, and it fades (sim/rules.ts). */
  knockStress: number;
  /** A kind that shoots: downbeats until its next bolt, and whether it has warned for it. */
  shotLeft: number;
  shotTold: boolean;
  /** Seconds of slow left (orbit C's splash). */
  slow: number;
  /** Fraction of non-piercing damage it shrugs off right now (starts at its kind's value). */
  armor: number;
  /** Seconds of a Siphon's lent armour left (refreshed while it stands inside the aura). */
  lent: number;
  /** Cadence Break: seconds its armour stays cut, and the share of it that is left meanwhile. */
  breakSec: number;
  breakFactor: number;
  /** A kind that holds its distance: where it stops, and how long it still will. */
  holdR: number;
  holdLeft: number;
  flash: number;
  age: number;
  /** `age` at its last hit-spark burst: several hits on one frame share one burst. */
  sparkAge: number;
  spin: number;
  spinSpeed: number;
  bobPhase: number;
  readonly axis: THREE.Vector3;
  /** World position, refreshed every sim step. */
  readonly pos: THREE.Vector3;
}

const UP = new THREE.Vector3(0, 1, 0);

const VERT = /* glsl */ `
attribute vec3 aBary;
attribute float aFlash;
attribute float aWound;
attribute float aDim;
varying vec3 vBary;
varying vec3 vViewPos;
varying float vFlash;
varying float vWound;
varying float vDim;
void main() {
  vBary = aBary;
  vFlash = aFlash;
  vWound = aWound;
  vDim = aDim;
  #ifdef USE_INSTANCING
    vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  #else
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
  #endif
  vViewPos = mv.xyz;
  gl_Position = projectionMatrix * mv;
}`;

// Flat-shaded dark crystal with neon wire edges (barycentric), so the noise
// reads as hard geometry against the soft glowing orbits. Each kind brings its
// own edge / body colours; WIRE_ONLY keeps just the edges (armour ring, boss cage).
const FRAG = /* glsl */ `
uniform vec3 uEdge;
uniform vec3 uHot;
uniform vec3 uBodyA;
uniform vec3 uBodyB;
uniform float uTime;
varying vec3 vBary;
varying vec3 vViewPos;
varying float vFlash;
varying float vWound;
varying float vDim;
void main() {
  vec3 n = normalize(cross(dFdx(vViewPos), dFdy(vViewPos)));
  float ndv = abs(dot(n, normalize(-vViewPos)));
  float d = min(vBary.x, min(vBary.y, vBary.z));
  float w = fwidth(d);
  float edge = 1.0 - smoothstep(w * 0.6, w * 1.9 + 0.05, d);
  float flicker = 0.82 + 0.18 * sin(uTime * 17.0 + vViewPos.x * 5.0 + vViewPos.y * 7.0);
  float flash = clamp(vFlash, 0.0, 1.0);
  #ifdef WIRE_ONLY
    float a = edge * (0.5 + 0.4 * flash);
    if (a < 0.02) discard;
    vec3 col = mix(uEdge, uHot, flash * 0.5) * a * flicker;
    gl_FragColor = vec4(col, 1.0);
  #else
    float inner = 1.0 - smoothstep(0.0, 0.42, d);
    vec3 body = mix(uBodyA, uBodyB, ndv) * (0.55 + 0.6 * ndv);
    vec3 col = body;
    col += uEdge * inner * (0.16 + vWound * 0.55) * flicker;
    col += mix(uEdge, uHot, edge * 0.35) * edge * 0.95 * flicker;
    col += uEdge * pow(1.0 - ndv, 2.2) * 0.22;
    col = mix(col, vec3(1.0, 0.96, 0.90), flash);
    // Broken armour: the band goes dark.
    col *= 1.0 - 0.72 * vDim;
    gl_FragColor = vec4(col, 1.0);
  #endif
}`;

/**
 * Non-indexed copy with a barycentric attribute for the wire edges. Edges
 * clearly longer than the triangle's shortest one are the diagonals a quad or
 * pentagon was triangulated with: they are hidden, so a cube shows a cube.
 * @param everyEdge keep them all (a stretched solid whose faces are true triangles)
 */
function baryGeometry(source: THREE.BufferGeometry, everyEdge = false): THREE.BufferGeometry {
  const geo = source.index ? source.toNonIndexed() : source;
  const pos = geo.attributes.position;
  const count = pos.count;
  const bary = new Float32Array(count * 3);
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  for (let i = 0; i + 2 < count; i += 3) {
    a.fromBufferAttribute(pos, i);
    b.fromBufferAttribute(pos, i + 1);
    c.fromBufferAttribute(pos, i + 2);
    // len[k] = length of the edge opposite vertex k.
    const len = [b.distanceTo(c), c.distanceTo(a), a.distanceTo(b)];
    const shortest = Math.min(len[0], len[1], len[2]);
    for (let k = 0; k < 3; k++) {
      const hidden = !everyEdge && len[k] > shortest * 1.25;
      for (let v = 0; v < 3; v++) {
        // Component k is 0 along the edge opposite vertex k; pinning it to 1 erases that edge.
        bary[(i + v) * 3 + k] = hidden || v === k ? 1 : 0;
      }
    }
  }
  geo.setAttribute('aBary', new THREE.BufferAttribute(bary, 3));
  return geo;
}

function shapeGeometry(shape: EnemyShape): THREE.BufferGeometry {
  switch (shape) {
    case 'tetra':
      return new THREE.TetrahedronGeometry(1, 0);
    case 'cube':
      return new THREE.BoxGeometry(1.5, 1.5, 1.5);
    case 'dodeca':
      return new THREE.DodecahedronGeometry(1, 0);
    case 'icosa':
      return new THREE.IcosahedronGeometry(1, 0);
    case 'prism':
      return new THREE.CylinderGeometry(1, 1, 1.7, 3);
    case 'shard':
      // A needle: an octahedron drawn out along its axis.
      return new THREE.OctahedronGeometry(1, 0).scale(0.46, 1.7, 0.46);
    case 'gem':
      return new THREE.OctahedronGeometry(1, 0).scale(1.25, 0.5, 1.25);
    case 'spire':
      // A four-sided tower.
      return new THREE.ConeGeometry(0.62, 2.3, 4);
    case 'hourglass':
      return hourglassGeometry();
    default:
      return new THREE.OctahedronGeometry(1, 0);
  }
}

/** Two five-sided cones meeting at their tips. */
function hourglassGeometry(): THREE.BufferGeometry {
  const lower = new THREE.ConeGeometry(0.85, 1.05, 5).translate(0, -0.525, 0).toNonIndexed();
  const upper = new THREE.ConeGeometry(0.85, 1.05, 5).rotateX(Math.PI).translate(0, 0.525, 0).toNonIndexed();
  const a = lower.attributes.position.array;
  const b = upper.attributes.position.array;
  const pos = new Float32Array(a.length + b.length);
  pos.set(a, 0);
  pos.set(b, a.length);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  lower.dispose();
  upper.dispose();
  return geo;
}

/** Solids that stand on their axis instead of tumbling: their outline is what tells them apart. */
function upright(shape: EnemyShape): boolean {
  return shape === 'shard' || shape === 'gem' || shape === 'spire' || shape === 'hourglass';
}

interface Batch {
  mesh: THREE.InstancedMesh;
  flash: THREE.InstancedBufferAttribute;
  wound: THREE.InstancedBufferAttribute;
  dim: THREE.InstancedBufferAttribute;
  count: number;
}

/**
 * The noise: pooled enemy state plus one InstancedMesh per kind (and one each
 * for the armour ring and the boss cage). Every enemy closes on the heart
 * wherever it currently is; rules about damage live in Game.
 */
export class EnemyField {
  readonly group = new THREE.Group();
  /** Dense list of currently live enemies (length === activeCount). Zero wasted pool scans. */
  readonly active: Enemy[] = [];
  activeCount = 0;
  /** Live counts by tactical role, for O(1) early-outs in per-frame / bar-line passes. */
  siphonCount = 0;
  jammerCount = 0;
  shooterCount = 0;
  striderCount = 0;

  private readonly free: Enemy[] = [];

  /** One body batch per kind. */
  private readonly batches: Batch[] = [];
  private readonly armorRing: Batch;
  private readonly bossCage: Batch;
  private readonly allBatches: Batch[] = [];
  private readonly materials: THREE.ShaderMaterial[] = [];
  private readonly time = { value: 0 };
  private nextUid = 1;
  /** Where the heart is: what everything converges on. */
  private cx = 0;
  private cz = 0;

  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly q2 = new THREE.Quaternion();
  private readonly s = new THREE.Vector3();

  constructor() {
    this.group.name = 'enemies';

    for (const spec of ENEMY_SPECS) {
      const material = this.makeMaterial(spec.edge, spec.hot, spec.bodyA, spec.bodyB, false);
      const capacity = spec.boss ? 4 : MAX_ENEMIES;
      this.batches.push(this.makeBatch(baryGeometry(shapeGeometry(spec.shape), upright(spec.shape)), material, capacity));
    }
    // A violet band around everything armoured: "this one resists".
    this.armorRing = this.makeBatch(
      baryGeometry(new THREE.TorusGeometry(1.42, 0.09, 4, 8)),
      this.makeMaterial(COLORS.armor, COLORS.whiteWarm, 0x1a0a3a, 0x0a0420, false),
      MAX_ENEMIES,
    );
    // The boss's counter-rotating cage.
    this.bossCage = this.makeBatch(
      baryGeometry(new THREE.IcosahedronGeometry(1.42, 1)),
      this.makeMaterial(COLORS.armor, COLORS.whiteWarm, 0, 0, true),
      4,
    );

    for (let i = 0; i < MAX_ENEMIES; i++) {
      this.free.push({
        active: false,
        activeIdx: -1,
        uid: 0,
        kind: 0,
        r: 0,
        theta: 0,
        y0: 0,
        hp: 0,
        maxHp: 1,
        speed: 0,
        drift: 0,
        scatter: 0,
        knock: 0,
        knockStress: 0,
        shotLeft: 0,
        shotTold: false,
        slow: 0,
        armor: 0,
        lent: 0,
        breakSec: 0,
        breakFactor: 1,
        holdR: 0,
        holdLeft: 0,
        flash: 0,
        age: 0,
        sparkAge: -1,
        spin: 0,
        spinSpeed: 0,
        bobPhase: 0,
        axis: new THREE.Vector3(0, 1, 0),
        pos: new THREE.Vector3(),
      });
    }
  }

  private makeMaterial(edge: number, hot: number, bodyA: number, bodyB: number, wireOnly: boolean): THREE.ShaderMaterial {
    const material = new THREE.ShaderMaterial({
      uniforms: {
        uEdge: { value: new THREE.Color(edge) },
        uHot: { value: new THREE.Color(hot) },
        uBodyA: { value: new THREE.Color(bodyA) },
        uBodyB: { value: new THREE.Color(bodyB) },
        uTime: this.time,
      },
      defines: wireOnly ? { WIRE_ONLY: '' } : {},
      vertexShader: VERT,
      fragmentShader: FRAG,
      side: wireOnly ? THREE.DoubleSide : THREE.FrontSide,
    });
    this.materials.push(material);
    return material;
  }

  private makeBatch(geo: THREE.BufferGeometry, material: THREE.ShaderMaterial, capacity: number): Batch {
    const flash = new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1);
    const wound = new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1);
    const dim = new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1);
    flash.setUsage(THREE.DynamicDrawUsage);
    wound.setUsage(THREE.DynamicDrawUsage);
    dim.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aFlash', flash);
    geo.setAttribute('aWound', wound);
    geo.setAttribute('aDim', dim);
    const mesh = new THREE.InstancedMesh(geo, material, capacity);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.count = 0;
    mesh.frustumCulled = false;
    this.group.add(mesh);
    const batch: Batch = { mesh, flash, wound, dim, count: 0 };
    this.allBatches.push(batch);
    return batch;
  }

  /** The heart moved: enemies steer for the new position from the next step on. */
  setCenter(x: number, z: number): void {
    this.cx = x;
    this.cz = z;
  }

  /**
   * @param x world position on the floor plane
   * @param hpMult multiplies the kind's base HP (the caller decides whether the wave multiplier applies)
   */
  spawn(kind: EnemyKind, x: number, z: number, hpMult: number, speedMult: number): Enemy | null {
    const e = this.free.pop();
    if (!e) return null;
    const spec = ENEMY_SPECS[kind];
    const steady = spec.boss || spec.shape === 'tetra';
    e.active = true;
    e.activeIdx = this.active.length;
    this.active.push(e);
    e.uid = this.nextUid++;
    e.kind = kind;
    e.pos.set(x, 0, z);
    this.polar(e);
    e.y0 = spec.boss ? 0.35 : (Math.random() - 0.5) * (spec.shape === 'tetra' ? 0.3 : 0.9);
    e.maxHp = Math.max(1, Math.round(spec.hp * hpMult));
    e.hp = e.maxHp;
    e.speed = spec.speed * speedMult * (1 - spec.speedJitter + Math.random() * spec.speedJitter * 2);
    e.drift = steady ? 0 : (Math.random() - 0.5) * (spec.size < 0.25 ? 0.2 : 0.09);
    e.scatter = 0;
    e.knock = 0;
    e.knockStress = 0;
    e.shotLeft = spec.shoot;
    e.shotTold = false;
    e.slow = 0;
    e.armor = spec.armor;
    e.lent = 0;
    e.breakSec = 0;
    e.breakFactor = 1;
    e.holdR = spec.hold > 0 ? spec.holdMin + Math.random() * (spec.holdMax - spec.holdMin) : 0;
    e.holdLeft = spec.hold;
    e.flash = 0;
    e.sparkAge = -1;
    e.age = 0;
    e.spin = Math.random() * Math.PI * 2;
    e.spinSpeed = spec.spin * (0.7 + Math.random() * 0.6) * (Math.random() < 0.5 ? -1 : 1);
    e.bobPhase = Math.random() * Math.PI * 2;
    if (upright(spec.shape)) e.axis.copy(UP);
    else e.axis.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
    this.place(e);
    this.activeCount = this.active.length;
    if (spec.aura > 0) this.siphonCount++;
    if (spec.jam > 0) this.jammerCount++;
    if (spec.shoot > 0) this.shooterCount++;
    if (spec.stride > 0) this.striderCount++;
    return e;
  }

  release(e: Enemy): void {
    if (!e.active) return;
    const idx = e.activeIdx;
    const lastIdx = this.active.length - 1;
    if (idx >= 0 && idx <= lastIdx) {
      if (idx !== lastIdx) {
        const moved = this.active[lastIdx];
        this.active[idx] = moved;
        moved.activeIdx = idx;
      }
      this.active.length = lastIdx;
    }
    e.active = false;
    e.activeIdx = -1;
    this.free.push(e);
    this.activeCount = this.active.length;
    const spec = ENEMY_SPECS[e.kind];
    if (spec.aura > 0) this.siphonCount--;
    if (spec.jam > 0) this.jammerCount--;
    if (spec.shoot > 0) this.shooterCount--;
    if (spec.stride > 0) this.striderCount--;
  }

  clear(): void {
    for (let i = 0; i < this.active.length; i++) {
      const e = this.active[i];
      e.active = false;
      e.activeIdx = -1;
      this.free.push(e);
    }
    this.active.length = 0;
    this.activeCount = 0;
    this.siphonCount = 0;
    this.jammerCount = 0;
    this.shooterCount = 0;
    this.striderCount = 0;
  }

  /** Refresh r / theta from the world position and where the heart is now. */
  private polar(e: Enemy): void {
    const dx = e.pos.x - this.cx;
    const dz = e.pos.z - this.cz;
    e.r = Math.hypot(dx, dz);
    e.theta = Math.atan2(dx, -dz);
  }

  private place(e: Enemy): void {
    const lift = Math.min(1, Math.max(0, (e.r - 0.9) / 5.1));
    e.pos.set(
      this.cx + Math.sin(e.theta) * e.r,
      e.y0 * lift + Math.sin(e.age * 1.7 + e.bobPhase) * 0.07,
      this.cz - Math.cos(e.theta) * e.r,
    );
  }

  /** Speed factor of a slowed enemy (orbit C's splash; its card deepens it). */
  slowFactor: number = BALANCE.slowFactor;

  /** Advance every enemy toward the heart; `onReach` fires for those that touch it. */
  step(dt: number, onReach: (e: Enemy) => void): void {
    const active = this.active;
    if (active.length === 0) return;
    const knockDecay = Math.exp(-dt * 4.2);
    const scatterDecay = Math.exp(-dt * 2.6);
    const stressLeft = decayKnockStress(1, dt);
    const rim = BALANCE.spawnRadius + 0.7;
    const rim2 = rim * rim;
    const rushFrom = ARENA.radius - 3.6;
    for (let i = active.length - 1; i >= 0; i--) {
      if (i >= active.length) {
        i = active.length;
        continue;
      }
      const e = active[i];
      const spec = ENEMY_SPECS[e.kind];
      e.age += dt;
      this.polar(e);
      let pace = 1;
      if (e.slow > 0) {
        e.slow -= dt;
        pace = this.slowFactor;
      }
      if (e.lent > 0) e.lent -= dt;
      if (e.breakSec > 0) e.breakSec -= dt;
      // Rush in across the open floor, then settle to cruising speed near the orbits.
      const rush = Math.min(1, Math.max(0, (e.r - rushFrom) / 3.6));
      let approach = e.speed * (1 + 1.3 * rush * rush) * pace;
      // A kind that holds its distance stands there until its time is up, then comes on like the rest.
      if (e.holdLeft > 0 && holdsHere(e.r, e.holdR, Math.hypot(e.pos.x, e.pos.z))) {
        e.holdLeft -= dt;
        approach = 0;
      }
      e.r = Math.max(0, e.r - (approach - e.knock) * dt);
      e.knock *= knockDecay;
      e.knockStress *= stressLeft;
      e.theta += (e.drift * pace + e.scatter) * dt;
      e.scatter *= scatterDecay;
      e.spin += e.spinSpeed * pace * dt;
      this.place(e);
      // Knockback never throws anything out of the arena.
      const wr2 = e.pos.x * e.pos.x + e.pos.z * e.pos.z;
      if (wr2 > rim2) {
        const k = rim / Math.sqrt(wr2);
        e.pos.x *= k;
        e.pos.z *= k;
        this.polar(e);
      }
      // A boss still recoiling from its last strike cannot strike again.
      if (e.r <= BALANCE.coreRadius + (spec.boss ? spec.size * 0.5 : 0) && !(spec.boss && e.knock > 1)) onReach(e);
    }
  }

  private write(b: Batch, e: Enemy, scale: number, wound: number, dim = 0): void {
    if (b.count >= b.mesh.instanceMatrix.count) return;
    const i = b.count++;
    this.s.setScalar(scale);
    this.m.compose(e.pos, this.q, this.s);
    b.mesh.setMatrixAt(i, this.m);
    (b.flash.array as Float32Array)[i] = e.flash;
    (b.wound.array as Float32Array)[i] = wound;
    (b.dim.array as Float32Array)[i] = dim;
  }

  /** Decay hit flashes and write the instance buffers. */
  sync(dt: number, animTime: number): void {
    this.time.value = animTime;
    for (let i = 0; i < this.allBatches.length; i++) this.allBatches[i].count = 0;
    const active = this.active;
    if (active.length > 0) {
      const flashDecay = Math.exp(-dt * 9);
      for (let i = 0; i < active.length; i++) {
        const e = active[i];
        const spec = ENEMY_SPECS[e.kind];
        e.flash *= flashDecay;
        const grow = Math.min(1, e.age / 0.45);
        const inv = 1 - grow;
        const scale = spec.size * (1 - inv * inv * inv) * (1 + e.flash * 0.28);
        const wound = 1 - e.hp / e.maxHp;
        this.q.setFromAxisAngle(e.axis, e.spin);
        this.write(this.batches[e.kind], e, scale, wound);

        if (e.armor > 0 || e.lent > 0) {
          // The band turns on its own axis, slower, so it reads as a separate shell.
          this.q2.setFromAxisAngle(UP, e.spin * 0.6);
          this.q.multiply(this.q2);
          // Cut by Cadence Break it shrinks and goes dark for as long as the cut lasts; a lent band sits a little tighter than a kind's own.
          const cut = e.breakSec > 0 ? 1 - e.breakFactor : 0;
          this.write(this.armorRing, e, scale * (e.armor > 0 ? 1 : 0.86) * (1 - 0.3 * cut), wound, cut);
        }
        if (spec.cage) {
          this.q.setFromAxisAngle(e.axis, -e.spin * 1.7);
          this.write(this.bossCage, e, scale * (1 + 0.04 * Math.sin(animTime * 3.1)), wound);
        }
      }
    }

    for (let i = 0; i < this.allBatches.length; i++) {
      const b = this.allBatches[i];
      b.mesh.count = b.count;
      if (b.count > 0) {
        b.mesh.instanceMatrix.needsUpdate = true;
        b.flash.needsUpdate = true;
        b.wound.needsUpdate = true;
        b.dim.needsUpdate = true;
      }
    }
  }

  dispose(): void {
    for (const b of this.allBatches) {
      b.mesh.geometry.dispose();
      b.mesh.dispose();
    }
    for (const m of this.materials) m.dispose();
  }
}
