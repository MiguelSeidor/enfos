/**
 * Los monstruos con menos triángulos, para la calidad baja.
 *
 * Un cuerpo trae entre seis y dieciséis mil triángulos y en pantalla mide unos
 * ochenta puntos de alto: en una tarjeta integrada, una oleada entera se iba en
 * triángulos que no se ven. Comparten vértices, huesos y textura con el modelo
 * completo, así que cambiar de uno a otro es cambiar la lista de triángulos.
 *
 * El archivo lo escribe `tools/aligerar-cuerpos.mjs`. Sin él, o si un modelo ha
 * cambiado desde entonces, se dibuja el completo.
 */

import * as THREE from 'three';

interface Entry {
  modelo: string;
  vertices: number;
  indices: number;
  desde: number;
  cuantos: number;
}

let file: Promise<{ entries: Entry[]; triangles: Uint16Array } | null> | null = null;

async function load(): Promise<{ entries: Entry[]; triangles: Uint16Array } | null> {
  try {
    const res = await fetch('/models/ligeros.bin');
    if (!res.ok) return null;
    const data = await res.arrayBuffer();
    const size = new DataView(data).getUint32(0, true);
    const entries = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 4, size))) as Entry[];
    return { entries, triangles: new Uint16Array(data, 4 + size) };
  } catch {
    return null;
  }
}

/** Cada malla completa de ese modelo con su versión ligera, si la hay. */
export async function lightBodies(
  url: string,
  root: THREE.Object3D,
): Promise<ReadonlyMap<THREE.BufferGeometry, THREE.BufferGeometry>> {
  const out = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
  const found = await (file ??= load());
  if (!found) return out;
  const name = url.slice(url.lastIndexOf('/') + 1);
  root.traverse((o) => {
    const mesh = o as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh) return;
    const full = mesh.geometry;
    const count = full.getAttribute('position').count;
    const entry = found.entries.find(
      (e) => e.modelo === name && e.vertices === count && e.indices === full.index?.count,
    );
    // Con grupos, la lista no dice a qué material va cada triángulo.
    if (!entry || full.groups.length > 0 || out.has(full)) return;
    const light = new THREE.BufferGeometry();
    for (const key of Object.keys(full.attributes)) light.setAttribute(key, full.getAttribute(key));
    light.setIndex(
      new THREE.BufferAttribute(found.triangles.slice(entry.desde, entry.desde + entry.cuantos), 1),
    );
    light.boundingBox = full.boundingBox;
    light.boundingSphere = full.boundingSphere;
    out.set(full, light);
  });
  return out;
}
