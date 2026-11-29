// =============================================================================
//  primitives.ts — Generadores de mallas 3D: icosfera, disco de acreción y cilindro.
// =============================================================================
//  ¿Por qué una icosfera y no una esfera UV (latitud/longitud)?
//    La esfera UV concentra triángulos diminutos en los polos y triángulos
//    grandes en el ecuador. La icosfera parte de un icosaedro (20 triángulos
//    equiláteros) y subdivide cada triángulo en 4, proyectando los vértices
//    nuevos sobre la esfera. Resultado: triángulos casi del mismo tamaño en
//    toda la superficie, lo que da un BVH equilibrado y un sombreado uniforme.
//
//    Triángulos según subdivisiones:  20 · 4^s
//        s = 2 →   320     s = 3 → 1 280     s = 4 → 5 120     s = 5 → 20 480
//
//    El proyecto usa s = 4 por defecto (5 120 triángulos por planeta): suficiente
//    para que recorrer el BVH sea MUCHO más barato que probar todos los
//    triángulos, que es justo lo que queremos medir.
//
//  Estructura del proyecto que implementa: "Mallas", 4.2 (malla compartida por
//  todos los planetas mediante instanciación).
// =============================================================================
import { Mesh } from './mesh';

/**
 * Crea una icosfera de radio 1 centrada en el origen.
 * Al ser de radio 1, la normal de cada vértice es igual a su posición.
 *
 * @param subdivisions número de veces que se subdivide cada triángulo (0..7).
 */
export function createIcosphere(subdivisions: number, name = `icosphere-${subdivisions}`): Mesh {
  if (!Number.isInteger(subdivisions) || subdivisions < 0 || subdivisions > 7) {
    throw new Error('createIcosphere: subdivisions debe ser un entero entre 0 y 7.');
  }

  // ---- Icosaedro base -------------------------------------------------------
  // Sus 12 vértices son las permutaciones cíclicas de (0, ±1, ±φ), con φ la
  // razón áurea. Luego se normalizan para quedar sobre la esfera unitaria.
  const phi = (1 + Math.sqrt(5)) / 2;
  const positions: number[] = [];
  const addVertex = (x: number, y: number, z: number): number => {
    const len = Math.hypot(x, y, z);
    positions.push(x / len, y / len, z / len);
    return positions.length / 3 - 1;
  };
  for (const [x, y, z] of [
    [-1, phi, 0], [1, phi, 0], [-1, -phi, 0], [1, -phi, 0],
    [0, -1, phi], [0, 1, phi], [0, -1, -phi], [0, 1, -phi],
    [phi, 0, -1], [phi, 0, 1], [-phi, 0, -1], [-phi, 0, 1],
  ]) {
    addVertex(x, y, z);
  }

  // 20 caras con orientación antihoraria vista desde fuera (normal hacia fuera).
  let faces: number[] = [
    0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11,
    1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8,
    3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9,
    4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1,
  ];

  // ---- Subdivisión -----------------------------------------------------------
  // Cada triángulo (a, b, c) se parte en 4 usando los puntos medios de sus
  // aristas. La caché evita crear dos veces el punto medio de una arista
  // compartida por dos triángulos (si no, la malla tendría grietas).
  for (let s = 0; s < subdivisions; s++) {
    const midCache = new Map<number, number>();
    const midpoint = (a: number, b: number): number => {
      const key = a < b ? a * 1_000_003 + b : b * 1_000_003 + a;
      const cached = midCache.get(key);
      if (cached !== undefined) return cached;
      const id = addVertex(
        (positions[a * 3] + positions[b * 3]) / 2,
        (positions[a * 3 + 1] + positions[b * 3 + 1]) / 2,
        (positions[a * 3 + 2] + positions[b * 3 + 2]) / 2,
      );
      midCache.set(key, id);
      return id;
    };
    const next: number[] = [];
    for (let f = 0; f < faces.length; f += 3) {
      const a = faces[f], b = faces[f + 1], c = faces[f + 2];
      const ab = midpoint(a, b), bc = midpoint(b, c), ca = midpoint(c, a);
      next.push(a, ab, ca, b, bc, ab, c, ca, bc, ab, bc, ca);
    }
    faces = next;
  }

  // En la esfera unitaria la normal es la propia posición.
  return Mesh.fromArrays(name, positions, positions, faces);
}

/**
 * Crea una malla de disco de acreción (anillo / corona circular) en el plano XZ
 * centrada en el origen con un grosor mínimo para ser un volumen 3D cerrado.
 *
 * @param innerRadius Radio interior del disco (fuera del horizonte y la esfera de fotones).
 * @param outerRadius Radio exterior del disco.
 * @param rings Divisiones radiales (concéntricas).
 * @param sectors Divisiones angulares alrededor del eje Y.
 * @param halfThickness Semigrosor en el eje Y.
 */
export function createAccretionDiskMesh(
  innerRadius = 2.2,
  outerRadius = 8.5,
  rings = 16,
  sectors = 64,
  halfThickness = 0.03,
  name = 'accretion-disk',
): Mesh {
  if (innerRadius <= 0 || outerRadius <= innerRadius) {
    throw new Error('createAccretionDiskMesh: radios inválidos (innerRadius debe ser > 0 y < outerRadius).');
  }

  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  // 1. Vértices de la cara superior (y = +halfThickness, normal = [0, 1, 0])
  for (let r = 0; r <= rings; r++) {
    const u = r / rings;
    const rad = innerRadius + u * (outerRadius - innerRadius);
    for (let s = 0; s < sectors; s++) {
      const phi = (2 * Math.PI * s) / sectors;
      const x = rad * Math.cos(phi);
      const z = rad * Math.sin(phi);
      positions.push(x, halfThickness, z);
      normals.push(0, 1, 0);
    }
  }

  // 2. Vértices de la cara inferior (y = -halfThickness, normal = [0, -1, 0])
  const topVertexCount = (rings + 1) * sectors;
  for (let r = 0; r <= rings; r++) {
    const u = r / rings;
    const rad = innerRadius + u * (outerRadius - innerRadius);
    for (let s = 0; s < sectors; s++) {
      const phi = (2 * Math.PI * s) / sectors;
      const x = rad * Math.cos(phi);
      const z = rad * Math.sin(phi);
      positions.push(x, -halfThickness, z);
      normals.push(0, -1, 0);
    }
  }

  // 3. Triángulos de la cara superior (normal hacia +Y)
  for (let r = 0; r < rings; r++) {
    const row0 = r * sectors;
    const row1 = (r + 1) * sectors;
    for (let s = 0; s < sectors; s++) {
      const sNext = (s + 1) % sectors;
      const v00 = row0 + s;
      const v01 = row0 + sNext;
      const v10 = row1 + s;
      const v11 = row1 + sNext;
      indices.push(v00, v01, v11);
      indices.push(v00, v11, v10);
    }
  }

  // 4. Triángulos de la cara inferior (normal hacia -Y)
  for (let r = 0; r < rings; r++) {
    const row0 = topVertexCount + r * sectors;
    const row1 = topVertexCount + (r + 1) * sectors;
    for (let s = 0; s < sectors; s++) {
      const sNext = (s + 1) % sectors;
      const v00 = row0 + s;
      const v01 = row0 + sNext;
      const v10 = row1 + s;
      const v11 = row1 + sNext;
      indices.push(v00, v11, v01);
      indices.push(v00, v10, v11);
    }
  }

  // 5. Borde interior (r = innerRadius, normal hacia el centro)
  for (let s = 0; s < sectors; s++) {
    const sNext = (s + 1) % sectors;
    const t0 = s;
    const t1 = sNext;
    const b0 = topVertexCount + s;
    const b1 = topVertexCount + sNext;
    indices.push(t0, b0, b1);
    indices.push(t0, b1, t1);
  }

  // 6. Borde exterior (r = outerRadius, normal hacia fuera)
  const outerTopRow = rings * sectors;
  const outerBottomRow = topVertexCount + rings * sectors;
  for (let s = 0; s < sectors; s++) {
    const sNext = (s + 1) % sectors;
    const t0 = outerTopRow + s;
    const t1 = outerTopRow + sNext;
    const b0 = outerBottomRow + s;
    const b1 = outerBottomRow + sNext;
    indices.push(t0, t1, b1);
    indices.push(t0, b1, b0);
  }

  return Mesh.fromArrays(name, positions, normals, indices);
}

/**
 * Crea una malla de cilindro cerrado orientado a lo largo del eje Z local
 * (de `z = -length/2` a `z = +length/2`), ideal para proyectores spotlight
 * que apuntan hacia el origen.
 */
export function createCylinderMesh(
  radius = 0.85,
  length = 2.6,
  sectors = 24,
  name = 'cylinder',
): Mesh {
  if (radius <= 0 || length <= 0 || sectors < 3) {
    throw new Error('createCylinderMesh: dimensiones o sectores inválidos.');
  }

  const halfL = length * 0.5;
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  // 1. Pared lateral (anillo trasero z = -halfL y anillo delantero z = +halfL)
  for (let ring = 0; ring < 2; ring++) {
    const z = ring === 0 ? -halfL : halfL;
    for (let s = 0; s < sectors; s++) {
      const phi = (2 * Math.PI * s) / sectors;
      const nx = Math.cos(phi);
      const ny = Math.sin(phi);
      positions.push(radius * nx, radius * ny, z);
      normals.push(nx, ny, 0);
    }
  }

  for (let s = 0; s < sectors; s++) {
    const sNext = (s + 1) % sectors;
    const a0 = s;
    const a1 = sNext;
    const b0 = sectors + s;
    const b1 = sectors + sNext;
    indices.push(a0, a1, b1);
    indices.push(a0, b1, b0);
  }

  // 2. Tapa delantera (lente en z = +halfL, normal = [0, 0, 1])
  const frontCenter = positions.length / 3;
  positions.push(0, 0, halfL);
  normals.push(0, 0, 1);
  const frontRimStart = positions.length / 3;
  for (let s = 0; s < sectors; s++) {
    const phi = (2 * Math.PI * s) / sectors;
    positions.push(radius * Math.cos(phi), radius * Math.sin(phi), halfL);
    normals.push(0, 0, 1);
  }
  for (let s = 0; s < sectors; s++) {
    const sNext = (s + 1) % sectors;
    indices.push(frontCenter, frontRimStart + s, frontRimStart + sNext);
  }

  // 3. Tapa trasera (en z = -halfL, normal = [0, 0, -1])
  const backCenter = positions.length / 3;
  positions.push(0, 0, -halfL);
  normals.push(0, 0, -1);
  const backRimStart = positions.length / 3;
  for (let s = 0; s < sectors; s++) {
    const phi = (2 * Math.PI * s) / sectors;
    positions.push(radius * Math.cos(phi), radius * Math.sin(phi), -halfL);
    normals.push(0, 0, -1);
  }
  for (let s = 0; s < sectors; s++) {
    const sNext = (s + 1) % sectors;
    indices.push(backCenter, backRimStart + sNext, backRimStart + s);
  }

  return Mesh.fromArrays(name, positions, normals, indices);
}

