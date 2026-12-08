import * as THREE from 'three';
import { RING_SPECS, TWO_PI } from '../config';

/** Deterministic Park–Miller generator so the sky is identical every load. */
function lcg(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

/**
 * Atmospheric backdrop: indigo→violet sky dome, twinkling starfield, drifting
 * dust, the astrolabe floor and the scene lights.
 */
export class Environment {
  readonly group = new THREE.Group();
  private readonly floorPivot = new THREE.Group();
  private skyMesh: THREE.Mesh | null = null;
  private readonly sky = { uTime: { value: 0 }, uEnergy: { value: 0 }, uHurt: { value: 0 } };
  private readonly star = { uTime: { value: 0 }, uPixelRatio: { value: 1 } };
  private readonly dust = { uTime: { value: 0 }, uPixelRatio: { value: 1 } };
  private readonly floor = { uTime: { value: 0 }, uEnergy: { value: 0 }, uThreat: { value: 0 } };
  readonly heartLight: THREE.PointLight;

  constructor() {
    this.group.name = 'environment';
    this.buildSky();
    this.buildStars();
    this.buildDust();
    this.buildFloor();

    // Legacy light intensities × π (three dropped the non-physical light mode).
    this.group.add(new THREE.AmbientLight(0x9eb2ff, 0.45 * Math.PI));
    this.group.add(new THREE.HemisphereLight(0x8fb0ff, 0x1b1335, 0.35 * Math.PI));
    this.heartLight = new THREE.PointLight(0xffebd0, 9, 24, 1.0);
    this.group.add(this.heartLight);
    const rim = new THREE.DirectionalLight(0x88b4ff, 0.65 * Math.PI);
    rim.position.set(-7, 11, -9);
    this.group.add(rim);
    const key = new THREE.DirectionalLight(0xffe0b8, 0.34 * Math.PI);
    key.position.set(8, 7, 10);
    this.group.add(key);
  }

  private buildSky(): void {
    const mat = new THREE.ShaderMaterial({
      uniforms: this.sky,
      side: THREE.BackSide,
      depthWrite: false,
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uEnergy;
        uniform float uHurt;
        varying vec3 vDir;
        float hash12(vec2 p) {
          vec3 p3 = fract(vec3(p.xyx) * 0.1031);
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.x + p3.y) * p3.z);
        }
        void main() {
          vec3 d = normalize(vDir);
          float y = d.y;
          // Deep indigo-to-violet observatory palette, kept below the 0.38 bloom threshold.
          vec3 nadirCol   = vec3(0.044, 0.036, 0.142);
          vec3 lowerCol   = vec3(0.062, 0.058, 0.205);
          vec3 horizonCol = vec3(0.095, 0.112, 0.305);
          vec3 midSkyCol  = vec3(0.072, 0.064, 0.245);
          vec3 zenithCol  = vec3(0.052, 0.035, 0.175);
          vec3 col = mix(nadirCol, lowerCol, smoothstep(-0.85, -0.28, y));
          col = mix(col, horizonCol, smoothstep(-0.28, 0.05, y));
          col = mix(col, midSkyCol, smoothstep(0.05, 0.40, y));
          col = mix(col, zenithCol, smoothstep(0.40, 0.92, y));
          float az = atan(d.x, -d.z);
          float diag = sin(az * 1.6 + y * 3.4 + uTime * 0.055) * 0.5 + 0.5;
          float wave = cos(az * 2.6 - y * 2.6 - uTime * 0.040) * 0.5 + 0.5;
          float violetBand = exp(-pow((y - 0.10) * 2.0, 2.0));
          float ceruleanBand = exp(-pow((y + 0.12) * 2.2, 2.0));
          float violetMask = pow(diag * wave, 1.15) * violetBand;
          float tealMask = pow((1.0 - diag) * wave, 1.35) * ceruleanBand;
          col += vec3(0.185, 0.072, 0.320) * violetMask * (0.48 + uEnergy * 0.18);
          col += vec3(0.042, 0.140, 0.275) * tealMask * (0.38 + uEnergy * 0.14);
          float centerAura = exp(-pow(length(vec2(d.x * 0.85, (y + 0.02) * 1.3)), 2.0) * 1.45) * smoothstep(-0.3, 0.85, -d.z);
          col += vec3(0.055, 0.060, 0.180) * centerAura * (0.50 + uEnergy * 0.28);
          col += vec3(0.150, 0.010, 0.030) * uHurt;
          float dither = (hash12(gl_FragCoord.xy) - 0.5) / 255.0;
          col += vec3(dither);
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(125, 48, 32), mat);
    mesh.renderOrder = -10;
    this.skyMesh = mesh;
    this.group.add(mesh);
  }

  private buildStars(): void {
    const count = 1500;
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const sizes = new Float32Array(count);
    const phases = new Float32Array(count);
    const speeds = new Float32Array(count);
    const palette = [0xd2e4ff, 0xe2d8ff, 0xfff0cf, 0xb0efff, 0xa6c0ff].map((h) => new THREE.Color(h));
    const rand = lcg(1337);

    for (let i = 0; i < count; i++) {
      const theta = rand() * TWO_PI;
      const phi = Math.acos(2 * rand() - 1);
      const shellRoll = rand();
      let radius: number;
      let baseSize: number;
      if (shellRoll < 0.6) {
        radius = 58 + rand() * 38;
        baseSize = 1.3 + rand() * 1.3;
      } else if (shellRoll < 0.9) {
        radius = 34 + rand() * 26;
        baseSize = 1.9 + rand() * 2.0;
      } else {
        radius = 22 + rand() * 16;
        baseSize = 2.8 + rand() * 2.4;
      }
      const sinPhi = Math.sin(phi);
      positions[i * 3] = radius * sinPhi * Math.cos(theta);
      positions[i * 3 + 1] = radius * Math.cos(phi);
      positions[i * 3 + 2] = radius * sinPhi * Math.sin(theta);
      const col = palette[Math.floor(rand() * palette.length)];
      const bright = 0.65 + rand() * 0.35;
      colors[i * 3] = col.r * bright;
      colors[i * 3 + 1] = col.g * bright;
      colors[i * 3 + 2] = col.b * bright;
      sizes[i] = baseSize;
      phases[i] = rand() * TWO_PI;
      speeds[i] = 0.55 + rand() * 2.0;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    geo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
    geo.setAttribute('aSpeed', new THREE.BufferAttribute(speeds, 1));

    const mat = new THREE.ShaderMaterial({
      uniforms: this.star,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform float uPixelRatio;
        attribute vec3 aColor;
        attribute float aSize;
        attribute float aPhase;
        attribute float aSpeed;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vColor = aColor;
          vAlpha = 0.56 + 0.44 * sin(uTime * aSpeed + aPhase);
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          float dist = max(1.0, -mvPos.z);
          gl_PointSize = clamp(aSize * uPixelRatio * (96.0 / dist), 1.4, 11.5);
          gl_Position = projectionMatrix * mvPos;
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vec2 uv = gl_PointCoord - vec2(0.5);
          float r2 = dot(uv, uv);
          if (r2 > 0.25) discard;
          float core = exp(-r2 * 36.0);
          float halo = exp(-r2 * 10.5) * 0.42;
          float a = clamp(core + halo, 0.0, 1.0) * vAlpha * 0.90;
          gl_FragColor = vec4(vColor * (0.76 + 0.55 * core), a);
        }`,
    });
    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false;
    this.group.add(pts);
  }

  private buildDust(): void {
    const count = 220;
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const sizes = new Float32Array(count);
    const phases = new Float32Array(count);
    const palette = [0x9ab8ff, 0xd2b8ff, 0xffe1b0, 0x88e0ff].map((h) => new THREE.Color(h));
    const rand = lcg(4242);

    for (let i = 0; i < count; i++) {
      const angle = rand() * TWO_PI;
      const rad = 6.8 + rand() * 12.0;
      positions[i * 3] = Math.cos(angle) * rad;
      positions[i * 3 + 1] = (rand() - 0.5) * 9.0;
      positions[i * 3 + 2] = Math.sin(angle) * rad;
      const c = palette[Math.floor(rand() * palette.length)];
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
      sizes[i] = 1.6 + rand() * 2.2;
      phases[i] = rand() * TWO_PI;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    geo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));

    const mat = new THREE.ShaderMaterial({
      uniforms: this.dust,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform float uPixelRatio;
        attribute vec3 aColor;
        attribute float aSize;
        attribute float aPhase;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vColor = aColor;
          float drift = uTime * 0.032;
          float cs = cos(drift);
          float sn = sin(drift);
          vec3 p = position;
          vec3 rp = vec3(p.x * cs - p.z * sn, p.y + sin(uTime * 0.4 + aPhase) * 0.25, p.x * sn + p.z * cs);
          vAlpha = 0.16 + 0.16 * sin(uTime * 0.7 + aPhase);
          vec4 mvPos = modelViewMatrix * vec4(rp, 1.0);
          float dist = max(1.0, -mvPos.z);
          gl_PointSize = clamp(aSize * uPixelRatio * (52.0 / dist), 1.5, 9.0);
          gl_Position = projectionMatrix * mvPos;
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vec2 uv = gl_PointCoord - vec2(0.5);
          float r2 = dot(uv, uv);
          if (r2 > 0.25) discard;
          float g = exp(-r2 * 14.0);
          gl_FragColor = vec4(vColor, g * vAlpha);
        }`,
    });
    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false;
    this.group.add(pts);
  }

  /** Astrolabe base under the orbits. It travels with the heart; the arena's own boundary is drawn by Telegraph. */
  private buildFloor(): void {
    const half = 7.4;
    const mat = new THREE.ShaderMaterial({
      uniforms: this.floor,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        varying vec2 vLocal;
        void main() {
          vLocal = position.xy;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uEnergy;
        uniform float uThreat;
        varying vec2 vLocal;
        void main() {
          float r = length(vLocal);
          if (r > ${half.toFixed(2)}) discard;
          float fade = smoothstep(6.6, 1.2, r) * smoothstep(0.15, 0.95, r);
          float ringA = exp(-pow((r - ${RING_SPECS[0].r.toFixed(2)}) / 0.028, 2.0));
          float ringB = exp(-pow((r - ${RING_SPECS[1].r.toFixed(2)}) / 0.030, 2.0));
          float ringC = exp(-pow((r - ${RING_SPECS[2].r.toFixed(2)}) / 0.032, 2.0));
          float outer = exp(-pow((r - 5.90) / 0.022, 2.0)) * 0.55;
          float rings = (ringA + ringB + ringC) * 0.38 + outer;
          float axisLine = exp(-pow(vLocal.x / 0.028, 2.0)) * smoothstep(0.4, 1.2, vLocal.y) * smoothstep(6.1, 5.2, vLocal.y) * 0.62;
          float centerGlow = exp(-r * r * 0.22) * (0.22 + uEnergy * 0.22);
          float alpha = (rings * 0.14 + axisLine * 0.17 + centerGlow * 0.16) * fade;
          vec3 col = mix(vec3(0.32, 0.40, 0.84), vec3(0.84, 0.88, 1.0), clamp(axisLine + rings * 0.4, 0.0, 1.0));

          if (alpha < 0.002) discard;
          gl_FragColor = vec4(col, alpha);
        }`,
    });
    const disc = new THREE.Mesh(new THREE.PlaneGeometry(half * 2, half * 2), mat);
    disc.rotation.x = -Math.PI / 2;
    disc.position.y = -2.15;
    this.floorPivot.add(disc);
    this.group.add(this.floorPivot);
  }

  /**
   * The sky's colour lives in its horizon band. When the camera looks down
   * steeply, tip the dome so that band stays in frame instead of the dark nadir.
   */
  setCameraPitch(pitch: number): void {
    if (this.skyMesh) this.skyMesh.rotation.x = -Math.max(0, pitch - 0.5);
  }

  /** The floor's downbeat axis follows the orbit heading. */
  setYaw(yaw: number): void {
    this.floorPivot.rotation.y = yaw;
  }

  /** The astrolabe and the heart's light ride with the heart. */
  setCenter(x: number, z: number): void {
    this.floorPivot.position.set(x, 0, z);
    this.heartLight.position.set(x, 0, z);
  }

  update(animTime: number, energy: number, hurt: number, threat: number, pixelRatio: number): void {
    this.sky.uTime.value = animTime;
    this.sky.uEnergy.value = energy;
    this.sky.uHurt.value = hurt;
    this.star.uTime.value = animTime;
    this.star.uPixelRatio.value = pixelRatio;
    this.dust.uTime.value = animTime;
    this.dust.uPixelRatio.value = pixelRatio;
    this.floor.uTime.value = animTime;
    this.floor.uEnergy.value = energy;
    this.floor.uThreat.value = threat;
  }
}
