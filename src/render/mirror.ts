/**
 * Reflejo de verdad para una superficie plana y horizontal.
 *
 * Se vuelve a dibujar la escena desde debajo del agua, con la cámara puesta del
 * revés respecto a la superficie, y el agua lee esa imagen. Cuesta otra pasada,
 * así que sólo se hace cuando hay agua a la vista y sólo en las calidades altas.
 */

import * as THREE from 'three';
import { fx } from './fx';

export class PlanarMirror {
  private readonly target: THREE.WebGLRenderTarget;
  private readonly camera = new THREE.PerspectiveCamera();
  private readonly turn = new THREE.Matrix4();
  private readonly from = new THREE.Vector3();
  private readonly look = new THREE.Vector3();
  private readonly plane = new THREE.Plane();
  private readonly clip = new THREE.Vector4();
  private readonly corner = new THREE.Vector4();
  private readonly surface = new THREE.Vector3();
  private readonly size = new THREE.Vector2();
  private readonly clear = new THREE.Color();

  constructor() {
    this.target = new THREE.WebGLRenderTarget(16, 16, { type: THREE.HalfFloatType });
    this.target.texture.name = 'mirror';
    fx.mirror.value = this.target.texture;
  }

  render(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    main: THREE.PerspectiveCamera,
    height: number,
    scale: number,
    hide: readonly THREE.Object3D[],
  ): void {
    renderer.getDrawingBufferSize(this.size);
    const w = Math.max(16, Math.round(this.size.x * scale));
    const h = Math.max(16, Math.round(this.size.y * scale));
    if (this.target.width !== w || this.target.height !== h) this.target.setSize(w, h);

    const cam = this.camera;
    this.turn.extractRotation(main.matrixWorld);
    this.from.setFromMatrixPosition(main.matrixWorld);
    this.look.set(0, 0, -1).applyMatrix4(this.turn).add(this.from);
    cam.position.set(this.from.x, 2 * height - this.from.y, this.from.z);
    this.look.y = 2 * height - this.look.y;
    cam.up.set(0, 1, 0).applyMatrix4(this.turn);
    cam.up.y *= -1;
    cam.lookAt(this.look);
    cam.near = main.near;
    cam.far = main.far;
    cam.updateMatrixWorld();
    cam.projectionMatrix.copy(main.projectionMatrix);

    // Para leer la imagen desde un punto del agua, antes de recortar nada.
    fx.mirrorMatrix.value
      .set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1)
      .multiply(cam.projectionMatrix)
      .multiply(cam.matrixWorldInverse);

    // Lo que hay bajo el agua no se refleja: el plano de delante de la cámara se
    // inclina hasta quedar sobre la superficie (Lengyel, «Oblique View Frustum»).
    this.surface.set(0, height - 0.02, 0);
    this.plane.setFromNormalAndCoplanarPoint(cam.up.set(0, 1, 0), this.surface);
    this.plane.applyMatrix4(cam.matrixWorldInverse);
    const { normal, constant } = this.plane;
    const p = cam.projectionMatrix.elements;
    this.clip.set(normal.x, normal.y, normal.z, constant);
    this.corner.set(
      (Math.sign(this.clip.x) + p[8]!) / p[0]!,
      (Math.sign(this.clip.y) + p[9]!) / p[5]!,
      -1,
      (1 + p[10]!) / p[14]!,
    );
    this.clip.multiplyScalar(2 / this.clip.dot(this.corner));
    p[2] = this.clip.x;
    p[6] = this.clip.y;
    p[10] = this.clip.z + 1;
    p[14] = this.clip.w;
    cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();

    // Las sombras son las del fotograma anterior: rehacerlas para el reflejo
    // costaría lo mismo que la escena entera.
    const shadows = renderer.shadowMap.autoUpdate;
    const alpha = renderer.getClearAlpha();
    renderer.getClearColor(this.clear);
    renderer.shadowMap.autoUpdate = false;
    // Transparente donde no hay nada: ahí el agua pone su propio cielo. El de la
    // escena está hecho para iluminar, y reflejado sale blanco.
    renderer.setClearColor(0x000000, 0);
    for (const o of hide) o.visible = false;
    renderer.setRenderTarget(this.target);
    renderer.clear();
    renderer.render(scene, cam);
    renderer.setRenderTarget(null);
    for (const o of hide) o.visible = true;
    renderer.setClearColor(this.clear, alpha);
    renderer.shadowMap.autoUpdate = shadows;
  }

  dispose(): void {
    this.target.dispose();
  }
}
