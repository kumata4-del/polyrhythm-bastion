import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';

// Legacy (r128-style) colour pipeline: raw colour values, no output transform.
THREE.ColorManagement.enabled = false;

// Bloom is an accent on the brightest lines only. A low threshold with a strong
// pass turned every stack of additive effects into a white sheet.
const BLOOM = { strength: 0.38, radius: 0.4, threshold: 0.62 };
const FOV = 46;
/** Below this aspect ratio the camera pulls back so the outer orbit still fits. */
const FIT_ASPECT = 1.5;

export interface CameraPose {
  pos: [number, number, number];
  target: [number, number, number];
}

/** Low hero angle behind the title. */
export const TITLE_POSE: CameraPose = { pos: [0, 5.8, 12.4], target: [0, 0.1, 0] };
/** How far (fraction of screen height) the view slides up while the upgrade cards fill the bottom. */
export const CARD_VIEW_LIFT = 0.13;
/** Elevated tactical angle: the whole approach field is readable. */
export const GAME_POSE: CameraPose = { pos: [0, 15.6, 13.4], target: [0, 0, 2.1] };

function easeInOutCubic(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

export class Stage {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  readonly canvas: HTMLCanvasElement;
  pixelRatio: number;
  /** Downward camera pitch in radians (0 = level). */
  pitch = 0;

  private readonly container: HTMLElement;
  private readonly composer: EffectComposer;
  private readonly bloom: UnrealBloomPass;
  private readonly resizeObserver: ResizeObserver;
  private width = 1;
  private height = 1;

  private readonly basePos = new THREE.Vector3();
  private readonly baseTarget = new THREE.Vector3();
  private readonly fromPos = new THREE.Vector3();
  private readonly fromTarget = new THREE.Vector3();
  private readonly toPos = new THREE.Vector3();
  private readonly toTarget = new THREE.Vector3();
  private readonly scratch = new THREE.Vector3();
  private poseT = 1;
  private poseDur = 1;

  /** Floor point the camera drifts toward (the heart, scaled by ARENA.cameraFollow). */
  private readonly focus = new THREE.Vector3();
  private readonly focusTarget = new THREE.Vector3();
  private focusRate = 2.4;
  /** World point whose screen position is published as --core-x / --core-y. */
  private readonly anchor = new THREE.Vector3(0, 1.25, 0);
  private anchorX = -1;
  private anchorY = -1;

  private shake = 0;
  private lift = 0;
  private liftTarget = 0;
  private frameAcc = 0;
  private frameCount = 0;
  private settleFrames = 120;

  constructor(container: HTMLElement) {
    this.container = container;
    this.pixelRatio = Math.min(window.devicePixelRatio || 1, 2);

    this.scene.background = new THREE.Color(0x070b1e);
    this.camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 250);

    this.renderer = new THREE.WebGLRenderer({ antialias: false, alpha: false, powerPreference: 'high-performance' });
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.setPixelRatio(this.pixelRatio);
    this.canvas = this.renderer.domElement;
    this.canvas.style.display = 'block';
    this.canvas.style.width = '100%';
    this.canvas.style.height = '100%';
    this.canvas.style.outline = 'none';
    this.canvas.style.touchAction = 'none';
    container.appendChild(this.canvas);

    // 8-bit target on purpose: an HDR target lets stacked additive sprites run
    // past 1.0 and the bloom whites out. MSAA only where the DPR is low.
    const target = new THREE.WebGLRenderTarget(2, 2, {
      type: THREE.UnsignedByteType,
      samples: this.pixelRatio >= 2 ? 0 : 4,
    });
    this.composer = new EffectComposer(this.renderer, target);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(2, 2), BLOOM.strength, BLOOM.radius, BLOOM.threshold);
    this.composer.addPass(this.bloom);

    this.setPose(TITLE_POSE, 0);
    this.resize();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
  }

  resize(): void {
    const w = Math.max(1, Math.floor(this.container.clientWidth || window.innerWidth));
    const h = Math.max(1, Math.floor(this.container.clientHeight || window.innerHeight));
    this.width = w;
    this.height = h;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.lift !== 0) this.applyLift();
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(w, h, false);
    this.composer.setPixelRatio(this.pixelRatio);
    this.composer.setSize(w, h);
  }

  setPose(pose: CameraPose, durationSec: number): void {
    this.toPos.fromArray(pose.pos);
    this.toTarget.fromArray(pose.target);
    if (durationSec <= 0) {
      this.basePos.copy(this.toPos);
      this.baseTarget.copy(this.toTarget);
      this.poseT = 1;
    } else {
      this.fromPos.copy(this.basePos);
      this.fromTarget.copy(this.baseTarget);
      this.poseT = 0;
      this.poseDur = durationSec;
    }
  }

  /**
   * Slide the whole view up by a fraction of the screen height (the upgrade
   * cards occupy the bottom of the screen). Pure screen-space: no re-framing.
   */
  setLift(fraction: number, instant = false): void {
    this.liftTarget = fraction;
    if (instant) this.lift = fraction;
  }

  /**
   * Let the camera trail a point on the floor. It eases toward it and never
   * snaps, so moving the heart slides the view instead of jolting it.
   */
  setFocus(x: number, z: number, rate: number, instant = false): void {
    this.focusTarget.set(x, 0, z);
    this.focusRate = rate;
    if (instant) this.focus.copy(this.focusTarget);
  }

  /** The heart's world position on the floor: HUD callouts are pinned above it. */
  setAnchor(x: number, z: number): void {
    this.anchor.set(x, 1.25, z);
  }

  addShake(amount: number): void {
    this.shake = Math.min(0.6, this.shake + amount);
  }

  /** Advance the camera and draw. `frameMs` feeds the adaptive resolution. */
  render(dt: number, frameMs: number, reducedMotion: boolean): void {
    if (this.poseT < 1) {
      this.poseT = Math.min(1, this.poseT + dt / this.poseDur);
      const e = easeInOutCubic(this.poseT);
      this.basePos.lerpVectors(this.fromPos, this.toPos, e);
      this.baseTarget.lerpVectors(this.fromTarget, this.toTarget, e);
      }

    if (this.lift !== this.liftTarget) {
      this.lift += (this.liftTarget - this.lift) * (1 - Math.exp(-dt * 6));
      if (Math.abs(this.liftTarget - this.lift) < 0.0005) this.lift = this.liftTarget;
      this.applyLift();
    }

    this.focus.lerp(this.focusTarget, 1 - Math.exp(-dt * this.focusRate));

    const fit = Math.min(2.4, Math.max(1, FIT_ASPECT / this.camera.aspect));
    this.scratch.copy(this.basePos).sub(this.baseTarget).multiplyScalar(fit).add(this.baseTarget).add(this.focus);
    this.camera.position.copy(this.scratch);
    this.scratch.copy(this.baseTarget).add(this.focus);
    this.camera.lookAt(this.scratch);
    this.pitch = Math.atan2(this.basePos.y - this.baseTarget.y, Math.hypot(this.basePos.x - this.baseTarget.x, this.basePos.z - this.baseTarget.z));

    // Where the heart sits on screen. Written only when it moves a whole pixel.
    this.camera.updateMatrixWorld();
    this.scratch.copy(this.anchor).project(this.camera);
    const ax = Math.round((this.scratch.x * 0.5 + 0.5) * this.width);
    const ay = Math.round((-this.scratch.y * 0.5 + 0.5) * this.height);
    if (ax !== this.anchorX || ay !== this.anchorY) {
      this.anchorX = ax;
      this.anchorY = ay;
      const style = document.documentElement.style;
      style.setProperty('--core-x', `${ax}px`);
      style.setProperty('--core-y', `${ay}px`);
    }

    if (this.shake > 0.001) {
      if (!reducedMotion) {
        const s = this.shake;
        this.camera.position.x += (Math.random() * 2 - 1) * s;
        this.camera.position.y += (Math.random() * 2 - 1) * s * 0.6;
        this.camera.position.z += (Math.random() * 2 - 1) * s * 0.4;
      }
      this.shake *= Math.exp(-dt * 9);
    } else {
      this.shake = 0;
    }

    this.composer.render(dt);
    this.adapt(frameMs);
  }

  private applyLift(): void {
    if (this.lift === 0) this.camera.clearViewOffset();
    else this.camera.setViewOffset(this.width, this.height, 0, this.lift * this.height, this.width, this.height);
  }

  /** Step the render resolution down if the GPU cannot hold ~60fps. */
  private adapt(frameMs: number): void {
    if (this.settleFrames > 0) {
      this.settleFrames--;
      return;
    }
    if (frameMs > 100) return; // tab switch / stall, not a GPU signal
    this.frameAcc += frameMs;
    if (++this.frameCount < 90) return;
    const avg = this.frameAcc / this.frameCount;
    this.frameAcc = 0;
    this.frameCount = 0;
    if (avg > 21 && this.pixelRatio > 1) {
      this.pixelRatio = Math.max(1, this.pixelRatio - 0.25);
      this.settleFrames = 60;
      this.resize();
    }
  }

  dispose(): void {
    this.resizeObserver.disconnect();
    this.composer.dispose();
    this.bloom.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    if (this.canvas.parentNode) this.canvas.parentNode.removeChild(this.canvas);
  }
}
