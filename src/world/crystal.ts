/**
 * El cristal del Núcleo, con luz dentro.
 *
 * Venía pintado como una piedra azul. Ahora la mirada se dobla al entrar y busca
 * por dentro una brasa que late y unos hilos de energía; como están a hondura y
 * no en la superficie, se mueven al girar la cámara. El sol lo atraviesa y tiñe
 * de azul la cara de sombra.
 */

import * as THREE from 'three';
import { shadeTranslucent } from '@/art/bodyShading';
import { WATER_GLSL, waterUniforms } from '@/art/waterMap';
import { fx } from '@/render/fx';

/** Metros sobre el suelo: dónde acaba la peana y dónde está el centro. */
const FOOT = 3.72;
const HEART = 7.4;

export function lightCrystal(core: THREE.Object3D): void {
  const ground = core.position;
  core.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    const material = node.material as THREE.MeshStandardMaterial;
    material.onBeforeCompile = (shader) => {
      shadeTranslucent(shader);
      Object.assign(shader.uniforms, waterUniforms(fx), {
        uCoreAt: { value: ground },
        uCoreMarks: { value: new THREE.Vector2(FOOT, HEART) },
      });
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWorldPos;')
        .replace(
          '#include <project_vertex>',
          '#include <project_vertex>\nvWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;',
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>\n${WATER_GLSL}\nvarying vec3 vWorldPos;\nuniform vec3 uCoreAt;\nuniform vec2 uCoreMarks;`,
        )
        .replace(
          '#include <metalnessmap_fragment>',
          /* glsl */ `#include <metalnessmap_fragment>
          vec3 rel_ = vWorldPos - uCoreAt;
          float gem_ = smoothstep(uCoreMarks.x - 0.05, uCoreMarks.x + 0.05, rel_.y);
          roughnessFactor = mix(roughnessFactor, 0.16, gem_);
          metalnessFactor *= 1.0 - gem_;`,
        )
        .replace(
          '#include <emissivemap_fragment>',
          /* glsl */ `#include <emissivemap_fragment>
          if (gem_ > 0.0) {
            vec3 n_ = inverseTransformDirection(normal, viewMatrix);
            vec3 in_ = refract(normalize(vWorldPos - cameraPosition), n_, 0.62);
            // Lo mas cerca que pasa la mirada del eje del cristal.
            float t_ = max(-dot(rel_.xz, in_.xz) / max(dot(in_.xz, in_.xz), 1e-3), 0.0);
            vec3 near_ = rel_ + in_ * min(t_, 3.0);
            float up_ = (near_.y - uCoreMarks.y) / 2.3;
            float beat_ = 0.86 + 0.14 * sin(uTime * 1.7) + 0.06 * sin(uTime * 4.3);
            float ember_ = exp(-dot(near_.xz, near_.xz) * 4.5 - up_ * up_) * beat_;
            float veins_ = 0.0;
            if (uCaustics > 0.0) {
              vec3 deep_ = rel_ + in_ * 0.8;
              veins_ = causticAt(vec2(deep_.x + deep_.z * 0.7, deep_.y * 0.8 - uTime * 0.05) * 1.1);
            }
            totalEmissiveRadiance += gem_ * (
              vec3(0.010, 0.13, 0.32) * ember_ +
              vec3(0.012, 0.075, 0.13) * veins_ * (0.35 + ember_));
          }`,
        );
    };
    material.customProgramCacheKey = () => 'core.crystal.v1';
  });
}
