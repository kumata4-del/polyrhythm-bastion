import * as THREE from 'three';

/**
 * The reference was authored on three r128, where ACES tone mapping ran inside
 * every built-in material (even when rendering into a composer target) while
 * custom ShaderMaterials bypassed it. Modern three skips tone mapping for
 * render targets, so we inject the same ACES fit into the built-in materials
 * ourselves. Hand-written ShaderMaterials stay untouched, as in the original.
 */
// A touch under the reference's 1.05: with the heart, three orbits and their
// weapons all lit at once the highlights were clipping.
const EXPOSURE = 0.92;

const ACES_GLSL = /* glsl */ `
vec3 legacyRRTAndODTFit( vec3 v ) {
  vec3 a = v * ( v + 0.0245786 ) - 0.000090537;
  vec3 b = v * ( 0.983729 * v + 0.4329510 ) + 0.238081;
  return a / b;
}
vec3 legacyACES( vec3 color ) {
  const mat3 inputMat = mat3(
    vec3( 0.59719, 0.07600, 0.02840 ),
    vec3( 0.35458, 0.90834, 0.13383 ),
    vec3( 0.04823, 0.01566, 0.83777 )
  );
  const mat3 outputMat = mat3(
    vec3(  1.60475, -0.10208, -0.00327 ),
    vec3( -0.53108,  1.10813, -0.07276 ),
    vec3( -0.07367, -0.00605,  1.07602 )
  );
  color *= ${EXPOSURE.toFixed(3)} / 0.6;
  color = inputMat * color;
  color = legacyRRTAndODTFit( color );
  color = outputMat * color;
  return clamp( color, 0.0, 1.0 );
}
`;

const COMMON = '#include <common>';
const TONEMAP = '#include <tonemapping_fragment>';

export function withLegacyACES<T extends THREE.Material>(material: T): T {
  material.onBeforeCompile = (shader) => {
    const src = shader.fragmentShader;
    if (!src.includes(COMMON) || !src.includes(TONEMAP)) return;
    shader.fragmentShader = src
      .replace(COMMON, COMMON + '\n' + ACES_GLSL)
      .replace(TONEMAP, 'gl_FragColor.rgb = legacyACES( gl_FragColor.rgb );');
  };
  material.customProgramCacheKey = () => 'legacy-aces';
  return material;
}
