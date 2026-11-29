# Arquitectura del Simulador de Lentes Gravitacionales (WebGPU)

Este documento describe la arquitectura general del motor de trazado de rayos relativista en tiempo real, la separación de responsabilidades entre CPU y GPU y las decisiones de diseño tomadas en esta versión inicial.

---

## 1. Visión general del flujo CPU → GPU

```mermaid
flowchart TD
  subgraph CPU["Lado CPU (TypeScript)"]
    direction TB
    MeshGen["primitives.ts / mesh.ts<br/>Icosfera, disco de acreción y cilindro (IFS, vec4)"]
    BlasBuild["morton.ts + bvhBuilder.ts + bvhFlatten.ts<br/>Ordenamiento Morton 3D → BLAS estático"]
    SG["sceneGraph.ts + solarSystem.ts<br/>Árbol jerárquico + animadores Orbit/Spin"]
    Cam["camera.ts + controls.ts<br/>Cámara orbital y banderas de depuración"]
    TlasBuild["instances.ts + bvhBuilder.ts<br/>AABBs de mundo → TLAS dinámico por fotograma"]
  end

  subgraph GPU["Lado GPU (WebGPU / WGSL)"]
    direction TB
    StaticBuf["Buffers estáticos (subidos 1 sola vez)<br/>vertices · indices · blas_nodes · mesh_infos · materials"]
    DynBuf["Buffers dinámicos (actualizados cada frame)<br/>frame (uniform) · tlas_nodes · instances"]
    TracePass["Compute Pass: trace.wgsl<br/>1 hilo = 1 píxel (lineal o Morton 2D)<br/>RK4 geodésico + intersección TLAS/BLAS + sombreado"]
    ImgBuf["Storage Buffer: image (array&lt;vec4f&gt;)"]
    PresentPass["Render Pass: present.wgsl<br/>Triángulo de pantalla completa (image_ro → canvas)"]
  end

  MeshGen --> BlasBuild --> StaticBuf
  SG -->|"update(time) + collectInstances()"| TlasBuild
  Cam --> DynBuf
  TlasBuild --> DynBuf
  StaticBuf --> TracePass
  DynBuf --> TracePass
  TracePass --> ImgBuf --> PresentPass
```

---

## 2. Responsabilidad de cada módulo

| Carpeta / Archivo | Rol en la arquitectura |
|---|---|
| `src/main.ts` | Punto de entrada: inicializa WebGPU, crea la escena, sube la geometría estática una vez y ejecuta el bucle por fotograma (`update` → `updateDynamicBuffers` → compute pass → render pass). |
| `src/gpu/device.ts` | Solicita `GPUAdapter` y `GPUDevice`, verifica `maxStorageBuffersPerShaderStage` (≥ 7) y `maxStorageBufferBindingSize`, y configura el `GPUCanvasContext`. |
| `src/gpu/layouts.ts` | Fuente única de verdad con los tamaños y offsets en bytes de los 8 structs compartidos con WGSL (`SpotLight`, `FrameUniforms`, `PresentUniforms`, `Material`, `Vertex`, `BvhNode`, `Instance`, `MeshInfo`) y las banderas de simulación (`FLAG_*`, `SPOT_FLAG_*`). Validada automáticamente por `tests/bvh.test.ts`. |
| `src/gpu/buffers.ts` | Separa los buffers **estáticos** (mallas, BLAS, materiales) de los **dinámicos** (uniforms, instancias, TLAS), reutilizando buffers *scratch* en CPU (`frameScratch`, `presentScratch`) y calculando el conteo exacto de triángulos por instancia activa. |
| `src/gpu/pipelines.ts` | Compila los shaders concatenados, reporta mensajes de `getCompilationInfo()` con archivo y línea original y construye los pipelines de cómputo y presentación con `minBindingSize` explícito. |
| `src/geometry/mesh.ts` | Estructura **Indexed Face Set** (`Float32Array` de vértices rellenados a `vec4` y `Uint32Array` de índices contiguos). |
| `src/geometry/primitives.ts` | Generadores de mallas 3D: **icosfera** (`20 · 4^s` triángulos; `s = 3` → 1 280 triángulos en la app), **disco de acreción** cerrado (`8 × 40` → 1 440 triángulos) y **cilindro** cerrado (`16` sectores para los emisores spotlight RGB). |
| `src/geometry/objLoader.ts` | Stub documentado (`TODO(ext)`) para futura carga de mallas `.obj` (naves y asteroides). |
| `src/scene/sceneGraph.ts` | Grafo de escena jerárquico con soporte de instanciación (DAG de mallas) y animadores extensibles (`Orbit`, `Spin`). |
| `src/scene/instances.ts` | Empaquetado binario de instancias (`worldFromLocal`, `localFromWorld`, `meshId`, `materialId`), cálculo de AABBs de mundo por el método de Arvo y tabla de materiales (`PATTERN_NONE`, `PATTERN_BANDS`, `PATTERN_NOISE`, `PATTERN_SPOTLIGHT`, `PATTERN_ACCRETION_DISK`). |
| `src/scene/camera.ts` | Cámara orbital en coordenadas esféricas alrededor del origen (`distance ∈ [3, 260]`), con vectores temporales reutilizables sin asignaciones por fotograma. |
| `src/scene/solarSystem.ts` | Escena del sistema planetario (`escapeRadius = 280 rs`): 1 agujero negro principal (`rs = 1`), 1 agujero negro secundario opcional (`rs = 0.45`), disco de acreción luminoso opcional (`r ∈ [2.2, 8.5]`), 6 planetas y 3 lunas (9 instancias compartiendo la icosfera) y 3 emisores spotlight cilíndricos RGB. |
| `src/accel/morton.ts` | Codificación y decodificación de códigos de Morton (orden Z) en **2D** (16 bits por eje) y **3D** (10 bits por eje → 30 bits). |
| `src/accel/bvhBuilder.ts` | Construcción del **BLAS** (estático por malla) y del **TLAS** (dinámico por escena) ordenando primitivas por código de Morton 3D y particionando por el bit más significativo diferente (estilo LBVH). |
| `src/accel/bvhFlatten.ts` | Aplanado en pre-orden (depth-first) a nodos de 32 bytes y recorrido de referencia en CPU con pila explícita para pruebas unitarias. |
| `src/shaders/*.wgsl` | Módulos del shader de cómputo (`common`, `geodesic`, `intersect`, `shading`, `trace`) y de presentación (`present`), ensamblados en `src/shaders/index.ts`. |
| `src/ui/controls.ts` y `stats.ts` | Panel interactivo con presets de demostración (`Estándar`, `Anillo Einstein`, `Arcos RGB`, `Binario + Disco`), sección desplegable de Spotlights RGB, toggles de escena/texturas y panel de telemetría opcional oculto por defecto (`P`, sin actualizar el DOM mientras está oculto). |

---

## 3. Presupuesto de buffers en GPU (restricción de 8 storage buffers)

El estándar WebGPU garantiza un mínimo de **8 storage buffers por etapa de shader** (`maxStorageBuffersPerShaderStage = 8`). Para mantenernos dentro del límite garantizado en cualquier GPU:

- **Uniform buffers (2):**
  - `@binding(0) frame: FrameUniforms` (416 B): incluye cámara, luz, banderas (`FLAG_GRAVITY`, `FLAG_BVH`, `FLAG_MORTON`, `FLAG_BACKGROUND`, `FLAG_STAR_LIGHT`, `FLAG_ACCRETION_DISK`, `FLAG_PLANET_TEXTURES`), parámetros RK4, `black_holes: array<vec4f, 4>` y `spotlights: array<SpotLight, 3>`.
  - `@binding(1) materials: array<Material, 64>` (3 072 B): tabla de materiales en memoria uniforme.
- **Storage buffers en la etapa `COMPUTE` (7 ≤ 8):**
  - `@binding(2) image` (`read_write`, `array<vec4f>`)
  - `@binding(3) vertices` (`read`, `array<Vertex>`)
  - `@binding(4) indices` (`read`, `array<u32>`)
  - `@binding(5) blas_nodes` (`read`, `array<BvhNode>`)
  - `@binding(6) mesh_infos` (`read`, `array<MeshInfo>`)
  - `@binding(7) tlas_nodes` (`read`, `array<BvhNode>`)
  - `@binding(8) instances` (`read`, `array<Instance>`)
- **Storage buffers en la etapa `FRAGMENT` (1, solo lectura):**
  - `@binding(1) image_ro` (`read`, `array<vec4f>`)

---

## 4. Decisiones de diseño destacables

1. **Separación pivote / cuerpo en el grafo de escena:** cada planeta o luna se representa con un nodo *pivote* (que tiene el animador `Orbit`) y un nodo hijo *cuerpo* (que tiene la escala del radio, el `Spin` y el `meshId`). Las lunas cuelgan del *pivote* del planeta para heredar únicamente su traslación orbital y no su escala ni su rotación diaria.
2. **Invariancia afín del parámetro $t$ del micro-segmento:** al transformar el micro-segmento $P(t) = p_0 + t\cdot d$ ($t \in [0, 1]$) al espacio local de una instancia con `localFromWorld` **sin normalizar $d$**, el valor de $t$ en espacio local coincide exactamente con el de espacio de mundo. Esto evita transformar cada punto de impacto de vuelta para comparar distancias y permite reconstruir `world_pos = p0_world + t * d_world` sin multiplicar por `world_from_local`.
3. **Bloques 8×8 en orden Z para el modo Morton de imagen:** el compute shader se despacha en grupos 1D de 64 hilos (`@workgroup_size(64, 1, 1)`). Cuando `FLAG_MORTON` está activo, los 64 hilos de un workgroup recorren un bloque 8×8 de píxeles siguiendo `decode_morton_2d(0..63)` y escriben en índices Morton consecutivos del buffer `image`.
4. **Descarte temprano fuera del volumen global de la escena:** antes de calcular divisiones (`safe_inv_dir`) o asignar la pila del TLAS en `intersect.wgsl`, cada micro-segmento compara su caja mínima `[min(p0, p1), max(p0, p1)]` contra la AABB raíz `tlas_nodes[0]`. Si el segmento queda fuera, retorna de inmediato; si entra y la raíz es interna, empuja directamente sus dos hijos evitando re-evaluar la raíz.

