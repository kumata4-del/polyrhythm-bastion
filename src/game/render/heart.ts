import * as THREE from 'three';
import { COLORS } from '../config';
import { withLegacyACES } from './legacyTonemap';

const HEART_VERT = /* glsl */ `
varying vec3 vNormalView;
varying vec3 vViewDir;
varying vec3 vLocalPos;
void main() {
  vLocalPos = normalize(position);
  vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
  vNormalView = normalize(normalMatrix * normal);
  vViewDir = normalize(-mvPos.xyz);
  gl_Position = projectionMatrix * mvPos;
}`;

function heartUniforms(accent: THREE.Color) {
  return {
    uTime: { value: 0 },
    uPulse: { value: 0 },
    uCoincidence: { value: 0 },
    uSurge: { value: 0 },
    uHurt: { value: 0 },
    uHealth: { value: 1 },
    uResonance: { value: 0 },
    uMend: { value: 0 },
    uAccentColor: { value: accent.clone() },
  };
}

/**
 * "Heart of the Beat": sculpted indigo-gold core, fresnel shell, halo and two
 * gyroscope rings. It is also the thing the player defends, so it carries the
 * core's health (dimming) and hurt (crimson flash) state.
 */
export class Heart {
  readonly group = new THREE.Group();

  pulse = 0;
  coincidence = 0;
  /** Long celebratory swell (wave clear, card pick). */
  surge = 0;
  skyEnergy = 0;
  hurt = 0;
  health = 1;
  /** Manual pulse readiness, 0 (just fired) .. 1 (ready). */
  charge = 1;
  /** Resonance level as 0..1: the core burns brighter the longer the player stays on the beat. */
  resonance = 0;
  /** Card preview: 1 while the Restore card is hovered. The core pulses toward `healthPreview`. */
  mend = 0;
  healthPreview = 1;
  readonly targetAccent = new THREE.Color(COLORS.goldWarm);

  private readonly accent = new THREE.Color(COLORS.goldWarm);
  private readonly coreU = heartUniforms(this.accent);
  private readonly shellU = heartUniforms(this.accent);
  private readonly coreMesh: THREE.Mesh;
  private readonly shellMesh: THREE.Mesh;
  private readonly halo: THREE.Sprite;
  private readonly ring1: THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>;
  private readonly ring2: THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>;
  private readonly light: THREE.PointLight;
  private healthShown = 1;
  private resShown = 0;
  private readonly mendColor = new THREE.Color(COLORS.coincidence);

  constructor(glowTexture: THREE.Texture, light: THREE.PointLight) {
    this.light = light;
    this.group.name = 'heart';

    this.coreMesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.44, 40, 40),
      new THREE.ShaderMaterial({
        uniforms: this.coreU,
        vertexShader: HEART_VERT,
        fragmentShader: /* glsl */ `
          uniform float uTime;
          uniform float uPulse;
          uniform float uCoincidence;
          uniform float uSurge;
          uniform float uHurt;
          uniform float uHealth;
          uniform float uResonance;
          uniform float uMend;
          uniform vec3 uAccentColor;
          varying vec3 vNormalView;
          varying vec3 vViewDir;
          varying vec3 vLocalPos;
          void main() {
            float ndv = clamp(dot(normalize(vNormalView), normalize(vViewDir)), 0.0, 1.0);
            float swirlA = sin(vLocalPos.y * 8.0 + vLocalPos.x * 5.0 + uTime * 2.0) * 0.5 + 0.5;
            float swirlB = cos(vLocalPos.z * 7.0 - vLocalPos.y * 6.0 - uTime * 1.5) * 0.5 + 0.5;
            float vein = pow(swirlA * swirlB, 1.35);
            vec3 deepEdge = vec3(0.14, 0.22, 0.56);
            vec3 midTone = mix(vec3(0.45, 0.58, 0.95), uAccentColor, 0.62);
            vec3 hotCore = mix(vec3(1.0, 0.8, 0.5), vec3(1.0, 0.86, 0.6), clamp(uPulse * 0.5 + uCoincidence * 0.5, 0.0, 1.0));
            vec3 col = mix(deepEdge, midTone, smoothstep(0.05, 0.65, ndv));
            col = mix(col, hotCore, pow(ndv, 1.65) * (0.72 + uPulse * 0.28) * (0.35 + 0.65 * uHealth));
            col += uAccentColor * vein * (0.28 + uPulse * 0.35 + uSurge * 0.45 + uResonance * 0.24);
            float rimSpark = pow(1.0 - ndv, 2.8) * (0.45 + uCoincidence * 0.65);
            col += mix(uAccentColor, vec3(1.0, 0.92, 0.78), 0.3) * rimSpark;
            // Capped: pulse, coincidence and surge often land on the same frame.
            float boost = min(1.3, 0.7 + uPulse * 0.28 + uCoincidence * 0.3 + uSurge * 0.32 + uResonance * 0.16 + uMend * 0.3);
            col *= boost * (0.62 + 0.38 * uHealth);
            // Wounded: crimson fractures crawl through the veins.
            float crack = pow(vein, 2.2) * (1.0 - uHealth);
            col = mix(col, vec3(1.0, 0.16, 0.24), clamp(crack * 0.85 + uHurt * 0.75, 0.0, 1.0));
            // Mending: the core's own warm gold washes back through it.
            col = mix(col, vec3(1.0, 0.93, 0.74), uMend * 0.5);
            // Soft shoulder on the brightest channel only (hue is kept): however many flashes
            // stack, the heart tops out as a warm, coloured light under white — the additive
            // shell, halo and bloom still sit on top of it.
            float peak = max(max(col.r, max(col.g, col.b)), 1e-4);
            col *= 0.7 * (1.0 - exp(-peak * 1.6)) / peak;
            gl_FragColor = vec4(col, 1.0);
          }`,
      }),
    );
    this.group.add(this.coreMesh);

    this.shellMesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.74, 36, 36),
      new THREE.ShaderMaterial({
        uniforms: this.shellU,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        vertexShader: HEART_VERT,
        fragmentShader: /* glsl */ `
          uniform float uTime;
          uniform float uPulse;
          uniform float uCoincidence;
          uniform float uSurge;
          uniform float uHurt;
          uniform float uHealth;
          uniform float uResonance;
          uniform float uMend;
          uniform vec3 uAccentColor;
          varying vec3 vNormalView;
          varying vec3 vViewDir;
          varying vec3 vLocalPos;
          void main() {
            float ndv = clamp(dot(normalize(vNormalView), normalize(vViewDir)), 0.0, 1.0);
            float fresnel = pow(1.0 - ndv, 2.5);
            float latBand = sin(vLocalPos.y * 14.0 - uTime * 2.2) * 0.5 + 0.5;
            vec3 baseRim = mix(vec3(0.40, 0.68, 1.0), uAccentColor, 0.58 + uCoincidence * 0.35);
            vec3 surgeTint = vec3(0.82 + 0.18 * sin(uTime * 5.0), 0.90, 1.0);
            vec3 col = mix(baseRim, surgeTint, clamp(uSurge, 0.0, 1.0));
            col = mix(col, vec3(1.0, 0.88, 0.62), uCoincidence * 0.3);
            col = mix(col, vec3(1.0, 0.18, 0.26), clamp(uHurt + (1.0 - uHealth) * 0.35, 0.0, 1.0));
            col = mix(col, vec3(1.0, 0.93, 0.74), uMend * 0.6);
            float alpha = fresnel * (0.34 + uPulse * 0.22 + uCoincidence * 0.26 + uSurge * 0.28 + uHurt * 0.5 + uResonance * 0.12 + uMend * 0.42) + latBand * fresnel * 0.12;
            gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.5));
          }`,
      }),
    );
    this.group.add(this.shellMesh);

    this.halo = new THREE.Sprite(
      withLegacyACES(
        new THREE.SpriteMaterial({
          map: glowTexture,
          color: COLORS.goldWarm,
          transparent: true,
          opacity: 0.22,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      ),
    );
    this.halo.scale.set(2.15, 2.15, 1);
    this.group.add(this.halo);

    this.ring1 = new THREE.Mesh(
      new THREE.TorusGeometry(0.94, 0.0085, 10, 96),
      withLegacyACES(
        new THREE.MeshBasicMaterial({
          color: 0xd8e6ff,
          transparent: true,
          opacity: 0.38,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      ),
    );
    this.ring1.rotation.set(0.55, 0.25, 0.35);
    this.group.add(this.ring1);

    this.ring2 = new THREE.Mesh(
      new THREE.TorusGeometry(1.1, 0.0068, 10, 96),
      withLegacyACES(
        new THREE.MeshBasicMaterial({
          color: 0x8cd6ff,
          transparent: true,
          opacity: 0.26,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      ),
    );
    this.ring2.rotation.set(-0.68, 0.15, -0.42);
    this.group.add(this.ring2);
  }

  update(dt: number, animTime: number): void {
    this.pulse *= Math.exp(-dt * 5.0);
    this.coincidence *= Math.exp(-dt * 3.2);
    this.surge *= Math.exp(-dt * 1.4);
    this.skyEnergy *= Math.exp(-dt * 2.4);
    this.hurt *= Math.exp(-dt * 3.6);
    if (this.pulse < 0.002) this.pulse = 0;
    if (this.coincidence < 0.002) this.coincidence = 0;
    if (this.surge < 0.002) this.surge = 0;
    if (this.skyEnergy < 0.002) this.skyEnergy = 0;
    if (this.hurt < 0.002) this.hurt = 0;

    this.healthShown += (this.health - this.healthShown) * Math.min(1, dt * 5);
    this.accent.lerp(this.targetAccent, Math.min(1, dt * 6.5));
    this.resShown += (this.resonance - this.resShown) * Math.min(1, dt * 7);
    const res = this.resShown;
    // Not eased: the preview must vanish the instant the cursor leaves the card.
    const mend = this.mend > 0 ? 0.5 + 0.5 * Math.sin(animTime * 5.4) : 0;
    const health = this.healthShown + (this.healthPreview - this.healthShown) * mend;

    const idleBreath = Math.sin(animTime * 1.8) * 0.025;
    const coreScale = 1.0 + idleBreath + Math.min(0.26, this.pulse * 0.16 + this.coincidence * 0.08 + this.surge * 0.12) - this.hurt * 0.1;
    const shellScale = 1.0 + idleBreath * 1.3 + Math.min(0.3, this.pulse * 0.18 + this.coincidence * 0.1 + this.surge * 0.14);
    this.coreMesh.scale.setScalar(coreScale);
    this.shellMesh.scale.setScalar(shellScale);

    for (const u of [this.coreU, this.shellU]) {
      u.uTime.value = animTime;
      u.uPulse.value = this.pulse;
      u.uCoincidence.value = this.coincidence;
      u.uSurge.value = this.surge;
      u.uHurt.value = this.hurt;
      u.uHealth.value = health;
      u.uResonance.value = res;
      u.uMend.value = mend;
      u.uAccentColor.value.copy(this.accent);
    }

    const hScale = Math.min(2.9, 2.15 + this.pulse * 0.4 + this.coincidence * 0.4 + this.surge * 0.5 + res * 0.2 + mend * 0.75);
    this.halo.scale.set(hScale, hScale, 1);
    this.halo.material.opacity =
      Math.min(0.22, 0.16 + this.pulse * 0.05 + this.coincidence * 0.06 + this.surge * 0.08 + res * 0.04 + mend * 0.2) * (0.45 + 0.55 * health);
    this.halo.material.color.copy(this.accent).lerp(this.mendColor, mend);

    const ringSpeed = 1.0 + this.coincidence * 2.2 + this.surge * 3.0 + res * 0.9;
    this.ring1.rotation.y += dt * 0.32 * ringSpeed;
    this.ring1.rotation.z += dt * 0.14 * ringSpeed;
    const ready = (this.charge >= 1 ? 1 : 0.18 + 0.4 * this.charge) * (1 + 0.35 * res);
    this.ring1.material.opacity = Math.min(0.62, (0.36 + this.pulse * 0.16 + this.coincidence * 0.16) * ready);
    this.ring2.rotation.y -= dt * 0.24 * ringSpeed;
    this.ring2.rotation.x += dt * 0.12 * ringSpeed;
    this.ring2.material.opacity = Math.min(0.46, (0.24 + this.pulse * 0.14 + this.coincidence * 0.14) * ready);

    this.light.intensity = Math.min(1.7, 1.1 + this.pulse * 0.35 + this.coincidence * 0.35 + this.surge * 0.4) * 7.2 * (0.5 + 0.5 * health) * (1 + 0.2 * res + 0.35 * mend);
  }

  reset(): void {
    this.pulse = 0;
    this.coincidence = 0;
    this.surge = 0;
    this.hurt = 0;
    this.health = 1;
    this.charge = 1;
    this.resonance = 0;
    this.resShown = 0;
    this.mend = 0;
    this.targetAccent.setHex(COLORS.goldWarm);
  }
}
