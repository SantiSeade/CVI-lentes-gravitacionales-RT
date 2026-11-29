// =============================================================================
//  main.ts — Punto de entrada y bucle principal de simulación y renderizado.
// =============================================================================
//  Orquesta todas las piezas del proyecto:
//    1. Inicializa WebGPU y verifica los límites del dispositivo (`device.ts`).
//    2. Construye el sistema planetario alrededor del agujero negro: 6 planetas,
//       3 lunas, disco de acreción luminoso y 3 emisores spotlight cilíndricos
//       (`solarSystem.ts`).
//    3. Sube la geometría estática y su BLAS (ordenado por Morton) UNA sola vez
//       a la GPU (`buffers.ts`).
//    4. Compila los shaders WGSL concatenados y crea los pipelines de cómputo
//       (`trace`) y presentación (`vs`/`fs`) (`pipelines.ts`).
//    5. En cada fotograma:
//         a) Avanza el tiempo de la escena (si no está en pausa) y propaga las
//            matrices jerárquicas (`graph.update(simTime)`).
//         b) Recolecta las instancias, reconstruye el TLAS en CPU y sube solo
//            los buffers dinámicos (`updateDynamicBuffers`).
//         c) Ejecuta el compute pass (`trace`, 1 hilo = 1 rayo curvo con RK4)
//            y luego el render pass que presenta la imagen en el canvas.
// =============================================================================
import { quat, vec3 } from 'gl-matrix';
import { createSceneBuffers, updateDynamicBuffers } from './gpu/buffers';
import { GpuUnavailableError, initGpu } from './gpu/device';
import { WORKGROUP_SIZE } from './gpu/layouts';
import { createPipelines, TRACE_STORAGE_BUFFER_COUNT } from './gpu/pipelines';
import { OrbitCamera } from './scene/camera';
import { createSolarSystem } from './scene/solarSystem';
import { attachControls, createDefaultSimState } from './ui/controls';
import { StatsOverlay } from './ui/stats';

/** Escala de la resolución interna de trazado respecto al tamaño CSS de la ventana. */
const RENDER_SCALE = 0.65;
const MAX_RAY_WIDTH = 1280;
const MAX_RAY_HEIGHT = 720;

function computeRayResolution(): { imageWidth: number; imageHeight: number; canvasWidth: number; canvasHeight: number } {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cssW = Math.max(320, window.innerWidth);
  const cssH = Math.max(240, window.innerHeight);
  const canvasWidth = Math.floor(cssW * dpr);
  const canvasHeight = Math.floor(cssH * dpr);

  // Redondeamos a múltiplo de 8 para que los bloques 8×8 de Morton encajen limpios.
  const rawW = Math.min(MAX_RAY_WIDTH, Math.max(320, Math.floor(cssW * RENDER_SCALE)));
  const rawH = Math.min(MAX_RAY_HEIGHT, Math.max(200, Math.floor(cssH * RENDER_SCALE)));
  const imageWidth = Math.max(64, rawW & ~7);
  const imageHeight = Math.max(64, rawH & ~7);

  return { imageWidth, imageHeight, canvasWidth, canvasHeight };
}

function showError(message: string): void {
  const errorEl = document.getElementById('error');
  if (errorEl) {
    errorEl.style.display = 'block';
    errorEl.innerHTML = `<h3>No se pudo iniciar WebGPU</h3><p>${message}</p>`;
  }
}

async function main(): Promise<void> {
  const canvas = document.getElementById('canvas') as HTMLCanvasElement | null;
  const statsEl = document.getElementById('stats');
  const panelEl = document.getElementById('panel');
  if (!canvas || !statsEl || !panelEl) {
    throw new Error('Faltan elementos HTML requeridos (#canvas, #stats, #panel).');
  }

  const initialRes = computeRayResolution();
  canvas.width = initialRes.canvasWidth;
  canvas.height = initialRes.canvasHeight;

  const gpu = await initGpu(canvas, {
    storageBuffersPerStage: TRACE_STORAGE_BUFFER_COUNT,
    storageBufferBindingSize: MAX_RAY_WIDTH * MAX_RAY_HEIGHT * 16,
  });

  // ---- Escena inicial (icosfera subdividida + sistema planetario + disco) ----
  const solar = createSolarSystem({
    icosphereSubdivisions: 3,
    enableAccretionDisk: true,
    spotlightShape: 'cylinder',
  });
  const camera = new OrbitCamera();
  const simState = createDefaultSimState();

  const buffers = createSceneBuffers(
    gpu.device,
    solar.graph,
    initialRes.imageWidth,
    initialRes.imageHeight,
  );
  const pipelines = await createPipelines(gpu.device, gpu.format, buffers);

  let simTime = 0;

  attachControls(
    canvas,
    panelEl,
    camera,
    simState,
    (enabled) => {
      solar.secondaryBlackHoleNode.enabled = enabled;
      if (enabled) {
        solar.graph.update(simTime);
      }
    },
    (enabled) => {
      if (solar.accretionDiskNode) {
        solar.accretionDiskNode.enabled = enabled;
      }
    },
    () => solar.secondaryBlackHoleNode.worldPosition(),
    (dir, maxDist) => {
      for (const inst of solar.graph.collectInstances()) {
        if (inst.name === 'accretion-disk') continue;
        const px = inst.worldFromLocal[12];
        const py = inst.worldFromLocal[13];
        const pz = inst.worldFromLocal[14];
        const dist = Math.hypot(px, py, pz);
        if (dist > 0.1 && dist < maxDist) {
          const dot = (px * dir[0] + py * dir[1] + pz * dir[2]) / dist;
          if (dot > 0.92) return true;
        }
      }
      return false;
    },
  );
  const stats = new StatsOverlay(statsEl);

  window.addEventListener('resize', () => {
    const r = computeRayResolution();
    canvas.width = r.canvasWidth;
    canvas.height = r.canvasHeight;
  });

  // ---- Bucle de animación y renderizado -------------------------------------
  let lastWallTime = performance.now();
  const spotDist = 162.0;
  const forwardZ = vec3.fromValues(0, 0, 1);
  const spotDir = vec3.create();

  const frame = (now: number): void => {
    const dt = Math.min(0.1, (now - lastWallTime) / 1000);
    lastWallTime = now;
    if (!simState.paused) {
      simTime += dt;
    }

    // 1. Sincronizar visibilidad y orientación esférica de las 3 fuentes spotlight (R, G, B).
    const spotInputs = simState.spotlights.map((sp, idx) => {
      const node = solar.spotlightNodes[idx];
      node.enabled = sp.enabled;
      const elevRad = (sp.elevationDeg * Math.PI) / 180;
      const azimRad = (sp.azimuthDeg * Math.PI) / 180;
      const px = spotDist * Math.cos(elevRad) * Math.sin(azimRad);
      const py = spotDist * Math.sin(elevRad);
      const pz = -spotDist * Math.cos(elevRad) * Math.cos(azimRad);
      vec3.set(node.transform.position, px, py, pz);
      vec3.set(spotDir, -px, -py, -pz);
      vec3.normalize(spotDir, spotDir);
      quat.rotationTo(node.transform.rotation, forwardZ, spotDir);
      return {
        enabled: sp.enabled,
        parallel: sp.parallel,
        pos: [px, py, pz] as [number, number, number],
        dir: [-px, -py, -pz] as [number, number, number],
        color: sp.color,
        intensity: sp.intensity,
        angleDeg: sp.angleDeg,
      };
    });

    solar.graph.update(simTime);
    const instances = solar.graph.collectInstances();
    const blackHoles = solar.graph.collectBlackHoles();
    const camBasis = camera.computeBasis();

    // 2. Reconstruir TLAS y subir únicamente los buffers dinámicos.
    const dynStats = updateDynamicBuffers(gpu.device, buffers, instances, {
      camera: camBasis,
      imageWidth: buffers.imageWidth,
      imageHeight: buffers.imageHeight,
      canvasWidth: canvas.width,
      canvasHeight: canvas.height,
      time: simTime,
      escapeRadius: solar.escapeRadius,
      lightPos: [0, 0, 0],
      lightColor: [1.0, 0.95, 0.85],
      ambient: 0.14,
      gravityEnabled: simState.gravityEnabled,
      bvhEnabled: simState.bvhEnabled,
      mortonEnabled: simState.mortonEnabled,
      backgroundEnabled: simState.backgroundEnabled,
      starEnabled: false,
      accretionDiskEnabled: simState.accretionDiskEnabled,
      planetTexturesEnabled: simState.planetTexturesEnabled,
      spotlights: spotInputs,
      viewMode: simState.viewMode,
      stepK: simState.stepK,
      dtMin: simState.dtMin,
      dtMaxRel: simState.dtMaxRel,
      dtMaxAbs: simState.dtMaxAbs,
      maxSteps: simState.maxSteps,
      blackHoles,
    });

    // 3. Ejecutar compute pass (trazado geodésico) + render pass (presentación).
    const encoder = gpu.device.createCommandEncoder();

    const computePass = encoder.beginComputePass();
    computePass.setPipeline(pipelines.computePipeline);
    computePass.setBindGroup(0, pipelines.computeBindGroup);
    const workgroups = Math.ceil(dynStats.threadCount / WORKGROUP_SIZE);
    computePass.dispatchWorkgroups(workgroups, 1, 1);
    computePass.end();

    const renderPass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: gpu.context.getCurrentTexture().createView(),
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
        },
      ],
    });
    renderPass.setPipeline(pipelines.renderPipeline);
    renderPass.setBindGroup(0, pipelines.renderBindGroup);
    renderPass.draw(3);
    renderPass.end();

    gpu.device.queue.submit([encoder.finish()]);

    // 4. Actualizar estadísticas en pantalla.
    stats.update(
      now,
      {
        imageWidth: buffers.imageWidth,
        imageHeight: buffers.imageHeight,
        uniqueMeshes: buffers.staticStats.uniqueMeshes,
        trianglesPerMesh: buffers.staticStats.trianglesPerMesh,
        instanceCount: dynStats.instanceCount,
        totalTrianglesInScene: dynStats.totalTrianglesInScene,
        blasNodeCount: buffers.staticStats.blasNodeCount,
        tlasNodeCount: dynStats.tlasNodeCount,
        blackHoleCount: blackHoles.length,
      },
      simState,
    );

    requestAnimationFrame(frame);
  };

  requestAnimationFrame(frame);
}

main().catch((err: unknown) => {
  console.error(err);
  showError(err instanceof GpuUnavailableError || err instanceof Error ? err.message : String(err));
});
