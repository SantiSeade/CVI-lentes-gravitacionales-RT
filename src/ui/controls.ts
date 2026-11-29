// =============================================================================
//  controls.ts — Controles de cámara orbital, botones, sliders y atajos de teclado.
// =============================================================================
//  Implementa todos los controles requeridos mediante botones interactivos y
//  sliders en el panel derecho (y mantiene los atajos de teclado sincronizados):
//
//    Control UI / Tecla    Acción
//    --------------------------------------------------------------------------
//    Arrastrar ratón       Orbitar la cámara alrededor del agujero negro
//    Rueda del ratón       Acercar / alejar la cámara
//    Botón Gravedad (G)    Gravedad ON / OFF (luz curva vs luz recta)
//    Botón Tiempo (Esp.)   Pausar / reanudar el tiempo de la escena
//    Botón 2.º BH (2)      Activar / desactivar el 2.º agujero negro en órbita
//    Botón Fondo (F)       Mostrar / ocultar rejilla y estrellas de fondo
//    Botón Disco (D)       Activar / desactivar disco de acreción
//    Botón Texturas (T)    Mostrar / ocultar texturas de los planetas
//    Botón Stats (P)       Mostrar / ocultar estadísticas de rendimiento
//    Pestañas R / G / B    Seleccionar una de las 3 fuentes spotlight (RGB)
//      └─ Estado (L)       Encender / apagar la fuente seleccionada
//      └─ Emisión          Alternar entre Cono y Rayos paralelos
//      └─ Cantidad de luz  Intensidad emitida por esa fuente (0.0 .. 4.0)
//      └─ Ángulo del cono  Apertura del cono (5° .. 65°)
//      └─ Ángulo plano     Elevación respecto al plano XZ (-85° .. 85°)
//      └─ Rotación BH      Ángulo alrededor del agujero negro (0° .. 360°)
//    Botones Vista (H)     Normal / Mapa de calor RK4 / Mapa de calor BVH
//    Slider Factor K       Ajustar factor K del paso adaptativo (0.015 .. 0.250)
//    Slider Máx. pasos     Ajustar MAX_STEPS del integrador (100 .. 900)
// =============================================================================
import type { Vec3 } from '../geometry/mesh';
import { VIEW_HEAT_BVH, VIEW_HEAT_STEPS, VIEW_NORMAL } from '../gpu/layouts';
import type { OrbitCamera } from '../scene/camera';

export type PresetId = 'default' | 'einstein' | 'rgb' | 'binary';

export interface SpotlightChannelState {
  readonly label: string;
  readonly color: Vec3;
  enabled: boolean;
  parallel: boolean;
  intensity: number;
  angleDeg: number;
  elevationDeg: number;
  azimuthDeg: number;
}

export interface SimulationState {
  gravityEnabled: boolean;
  paused: boolean;
  bvhEnabled: boolean;
  mortonEnabled: boolean;
  backgroundEnabled: boolean;
  accretionDiskEnabled: boolean;
  planetTexturesEnabled: boolean;
  secondaryBlackHoleEnabled: boolean;
  activePreset: PresetId | null;
  activeSpotlightIndex: number;
  spotlights: [SpotlightChannelState, SpotlightChannelState, SpotlightChannelState];
  viewMode: number;
  /** Factor `K` del paso adaptativo `dt = clamp(K*(d - rs) + dt_min, ...)`. */
  stepK: number;
  dtMin: number;
  dtMaxRel: number;
  dtMaxAbs: number;
  maxSteps: number;
}

export function createDefaultSimState(): SimulationState {
  return {
    gravityEnabled: true,
    paused: false,
    bvhEnabled: true,
    mortonEnabled: true,
    backgroundEnabled: true,
    accretionDiskEnabled: true,
    planetTexturesEnabled: true,
    secondaryBlackHoleEnabled: false,
    activePreset: 'default',
    activeSpotlightIndex: 0,
    spotlights: [
      {
        label: 'R',
        color: [1.0, 0.0, 0.0],
        enabled: false,
        parallel: false,
        intensity: 1.8,
        angleDeg: 28,
        elevationDeg: 31,
        azimuthDeg: 21,
      },
      {
        label: 'G',
        color: [0.0, 1.0, 0.0],
        enabled: false,
        parallel: false,
        intensity: 1.8,
        angleDeg: 28,
        elevationDeg: 31,
        azimuthDeg: 141,
      },
      {
        label: 'B',
        color: [0.0, 0.0, 1.0],
        enabled: false,
        parallel: false,
        intensity: 1.8,
        angleDeg: 28,
        elevationDeg: 31,
        azimuthDeg: 261,
      },
    ],
    viewMode: VIEW_NORMAL,
    stepK: 0.08,
    dtMin: 0.015,
    dtMaxRel: 0.16,
    dtMaxAbs: 5.0,
    maxSteps: 450,
  };
}

export function viewModeLabel(mode: number): string {
  switch (mode) {
    case VIEW_HEAT_STEPS:
      return 'Calor: pasos RK4';
    case VIEW_HEAT_BVH:
      return 'Calor: nodos BVH';
    default:
      return 'Normal (color)';
  }
}

/** Aplica una configuración predeterminada de escena, cámara y luces. */
export function applyPreset(
  preset: PresetId,
  camera: OrbitCamera,
  state: SimulationState,
  onToggleSecondaryBh?: (enabled: boolean) => void,
  onToggleAccretionDisk?: (enabled: boolean) => void,
  getSecondaryBlackHolePos?: () => Vec3,
  isDirBlocked?: (dir: Vec3, maxDist: number) => boolean,
): void {
  const defaults = createDefaultSimState();
  state.spotlights.forEach((sp, idx) => {
    const def = defaults.spotlights[idx];
    sp.enabled = def.enabled;
    sp.parallel = def.parallel;
    sp.intensity = def.intensity;
    sp.angleDeg = def.angleDeg;
    sp.elevationDeg = def.elevationDeg;
    sp.azimuthDeg = def.azimuthDeg;
  });

  camera.target = [0, 0, 0];
  state.paused = false;
  state.gravityEnabled = true;
  state.activePreset = preset;

  if (preset === 'default') {
    camera.azimuth = 0.25;
    camera.elevation = 0.22;
    camera.distance = 85;
    state.backgroundEnabled = true;
    state.accretionDiskEnabled = true;
    state.planetTexturesEnabled = true;
    state.secondaryBlackHoleEnabled = false;
  } else if (preset === 'einstein') {
    camera.azimuth = 0;
    camera.elevation = 0;
    camera.distance = 60;
    state.backgroundEnabled = false;
    state.accretionDiskEnabled = false;
    state.planetTexturesEnabled = true;
    state.secondaryBlackHoleEnabled = false;
    state.activeSpotlightIndex = 0;
    Object.assign(state.spotlights[0], {
      enabled: true,
      parallel: false,
      intensity: 3.2,
      angleDeg: 35,
      elevationDeg: 0,
      azimuthDeg: 180,
    });
  } else if (preset === 'rgb') {
    camera.azimuth = 0.35;
    camera.elevation = 0.22;
    camera.distance = 75;
    state.backgroundEnabled = false;
    state.accretionDiskEnabled = false;
    state.planetTexturesEnabled = false;
    state.secondaryBlackHoleEnabled = false;
    Object.assign(state.spotlights[0], {
      enabled: true,
      parallel: false,
      intensity: 2.6,
      angleDeg: 35,
      elevationDeg: -14,
      azimuthDeg: 195,
    });
    Object.assign(state.spotlights[1], {
      enabled: true,
      parallel: false,
      intensity: 2.6,
      angleDeg: 35,
      elevationDeg: -10,
      azimuthDeg: 205,
    });
    Object.assign(state.spotlights[2], {
      enabled: true,
      parallel: false,
      intensity: 2.6,
      angleDeg: 35,
      elevationDeg: -18,
      azimuthDeg: 185,
    });
  } else if (preset === 'binary') {
    state.backgroundEnabled = true;
    state.accretionDiskEnabled = true;
    state.planetTexturesEnabled = true;
    state.secondaryBlackHoleEnabled = true;
    state.paused = true;
    camera.distance = 25;
  }

  onToggleSecondaryBh?.(state.secondaryBlackHoleEnabled);
  onToggleAccretionDisk?.(state.accretionDiskEnabled);

  if (preset === 'binary') {
    const bh2Pos = getSecondaryBlackHolePos?.() ?? [
      12 * Math.cos(Math.PI * 0.75),
      0,
      12 * Math.sin(Math.PI * 0.75),
    ];
    const len = Math.hypot(bh2Pos[0], bh2Pos[1], bh2Pos[2]) || 1;
    let ux = bh2Pos[0] / len;
    let uy = bh2Pos[1] / len;
    let uz = bh2Pos[2] / len;
    if (isDirBlocked?.([ux, uy, uz], camera.distance)) {
      ux = -ux;
      uy = -uy;
      uz = -uz;
    }
    camera.elevation = Math.asin(Math.max(-1, Math.min(1, uy)));
    camera.azimuth = Math.atan2(ux, -uz);
  }
}

export function attachControls(
  canvas: HTMLCanvasElement,
  panelEl: HTMLElement,
  camera: OrbitCamera,
  state: SimulationState,
  onToggleSecondaryBh?: (enabled: boolean) => void,
  onToggleAccretionDisk?: (enabled: boolean) => void,
  getSecondaryBlackHolePos?: () => Vec3,
  isDirBlocked?: (dir: Vec3, maxDist: number) => boolean,
): { renderPanel: () => void } {
  // ---- 1. Ratón en el canvas: arrastrar para orbitar y rueda para zoom ------
  let dragging = false;
  let lastX = 0;
  let lastY = 0;

  canvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    canvas.classList.add('dragging');
    canvas.setPointerCapture(e.pointerId);
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    camera.orbit(-dx * 0.0055, dy * 0.0055);
  });

  const stopDrag = (e: PointerEvent): void => {
    if (!dragging) return;
    dragging = false;
    canvas.classList.remove('dragging');
    if (canvas.hasPointerCapture(e.pointerId)) {
      canvas.releasePointerCapture(e.pointerId);
    }
  };
  canvas.addEventListener('pointerup', stopDrag);
  canvas.addEventListener('pointercancel', stopDrag);

  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const factor = Math.exp(e.deltaY * 0.0012);
      camera.zoom(factor);
    },
    { passive: false },
  );

  // ---- 2. Construcción de botones y sliders en el panel ---------------------
  panelEl.innerHTML = `
    <h3>Controles y depuración</h3>
    <div class="ctrl-hint">Cámara: arrastrar ratón para orbitar · rueda para zoom</div>

    <div class="ctrl-slider-block" style="margin-top: 6px; margin-bottom: 8px;">
      <div class="ctrl-slider-head">
        <span class="ctrl-label">Escenas rápidas (Presets)</span>
      </div>
      <div class="ctrl-seg" style="display: grid; grid-template-columns: 1fr 1fr; gap: 4px; margin-bottom: 0;">
        <button id="btn-preset-default" type="button">Estándar</button>
        <button id="btn-preset-einstein" type="button">Anillo Einstein</button>
        <button id="btn-preset-rgb" type="button">Arcos RGB</button>
        <button id="btn-preset-binary" type="button">Binario + Disco</button>
      </div>
    </div>

    <div class="ctrl-row">
      <span class="ctrl-label">Gravedad</span>
      <button id="btn-gravity" class="ctrl-btn" type="button"></button>
    </div>

    <div class="ctrl-row">
      <span class="ctrl-label">Tiempo escena</span>
      <button id="btn-pause" class="ctrl-btn" type="button"></button>
    </div>

    <div class="ctrl-row">
      <span class="ctrl-label">2.º Agujero negro</span>
      <button id="btn-bh2" class="ctrl-btn" type="button"></button>
    </div>

    <div class="ctrl-row">
      <span class="ctrl-label">Fondo estelar</span>
      <button id="btn-bg" class="ctrl-btn" type="button"></button>
    </div>

    <div class="ctrl-row">
      <span class="ctrl-label">Disco acreción</span>
      <button id="btn-accretion" class="ctrl-btn" type="button"></button>
    </div>

    <div class="ctrl-row">
      <span class="ctrl-label">Texturas planetas</span>
      <button id="btn-textures" class="ctrl-btn" type="button"></button>
    </div>

    <div class="ctrl-row">
      <span class="ctrl-label">Estadísticas</span>
      <button id="btn-stats" class="ctrl-btn" type="button"></button>
    </div>

    <details id="spot-details" class="ctrl-slider-block">
      <summary class="ctrl-slider-head" style="cursor: pointer; user-select: none;">
        <span class="ctrl-label">Fuentes Spotlight (RGB)</span>
        <span id="spot-arrow" class="ctrl-hint" style="margin: 0; font-size: 13px;">▸</span>
      </summary>
      <div class="ctrl-seg">
        <button id="btn-spot-tab-0" type="button"></button>
        <button id="btn-spot-tab-1" type="button"></button>
        <button id="btn-spot-tab-2" type="button"></button>
      </div>
      <div class="ctrl-row">
        <span id="lbl-spot-state" class="ctrl-label">Fuente</span>
        <button id="btn-spot" class="ctrl-btn" type="button"></button>
      </div>
      <div class="ctrl-row">
        <span class="ctrl-label">Emisión</span>
        <button id="btn-spot-mode" class="ctrl-btn" type="button"></button>
      </div>
      <div class="ctrl-slider-head" style="margin-top:4px;">
        <span class="ctrl-label">Cantidad de luz</span>
        <span id="val-spot-int" class="ctrl-slider-val"></span>
      </div>
      <input id="slider-spot-int" class="ctrl-slider" type="range" min="0" max="4" step="0.1" />
      <div id="spot-angle-wrap" class="ctrl-slider-head" style="margin-top:4px;">
        <span class="ctrl-label">Ángulo del cono</span>
        <span id="val-spot-angle" class="ctrl-slider-val"></span>
      </div>
      <input id="slider-spot-angle" class="ctrl-slider" type="range" min="5" max="65" step="1" />
      <div class="ctrl-slider-head" style="margin-top:4px;">
        <span class="ctrl-label">Ángulo sobre el plano</span>
        <span id="val-spot-elev" class="ctrl-slider-val"></span>
      </div>
      <input id="slider-spot-elev" class="ctrl-slider" type="range" min="-85" max="85" step="1" />
      <div class="ctrl-slider-head" style="margin-top:4px;">
        <span class="ctrl-label">Rotación alrededor del BH</span>
        <span id="val-spot-azim" class="ctrl-slider-val"></span>
      </div>
      <input id="slider-spot-azim" class="ctrl-slider" type="range" min="0" max="360" step="1" />
    </details>
  `;

  const btnGravity = panelEl.querySelector('#btn-gravity') as HTMLButtonElement;
  const btnPause = panelEl.querySelector('#btn-pause') as HTMLButtonElement;
  const btnBh2 = panelEl.querySelector('#btn-bh2') as HTMLButtonElement;
  const btnBg = panelEl.querySelector('#btn-bg') as HTMLButtonElement;
  const btnAccretion = panelEl.querySelector('#btn-accretion') as HTMLButtonElement;
  const btnTextures = panelEl.querySelector('#btn-textures') as HTMLButtonElement;
  const btnStats = panelEl.querySelector('#btn-stats') as HTMLButtonElement;
  const statsEl = document.getElementById('stats');
  const spotDetails = panelEl.querySelector('#spot-details') as HTMLDetailsElement;
  const spotArrow = panelEl.querySelector('#spot-arrow') as HTMLElement;

  const presetButtons: { id: PresetId; btn: HTMLButtonElement }[] = [
    { id: 'default', btn: panelEl.querySelector('#btn-preset-default') as HTMLButtonElement },
    { id: 'einstein', btn: panelEl.querySelector('#btn-preset-einstein') as HTMLButtonElement },
    { id: 'rgb', btn: panelEl.querySelector('#btn-preset-rgb') as HTMLButtonElement },
    { id: 'binary', btn: panelEl.querySelector('#btn-preset-binary') as HTMLButtonElement },
  ];

  spotDetails.addEventListener('toggle', () => {
    spotArrow.textContent = spotDetails.open ? '▴' : '▸';
  });

  const spotTabs = [
    panelEl.querySelector('#btn-spot-tab-0') as HTMLButtonElement,
    panelEl.querySelector('#btn-spot-tab-1') as HTMLButtonElement,
    panelEl.querySelector('#btn-spot-tab-2') as HTMLButtonElement,
  ];
  const lblSpotState = panelEl.querySelector('#lbl-spot-state') as HTMLElement;
  const btnSpot = panelEl.querySelector('#btn-spot') as HTMLButtonElement;
  const btnSpotMode = panelEl.querySelector('#btn-spot-mode') as HTMLButtonElement;
  const sliderSpotInt = panelEl.querySelector('#slider-spot-int') as HTMLInputElement;
  const valSpotInt = panelEl.querySelector('#val-spot-int') as HTMLElement;
  const sliderSpotAngle = panelEl.querySelector('#slider-spot-angle') as HTMLInputElement;
  const valSpotAngle = panelEl.querySelector('#val-spot-angle') as HTMLElement;
  const spotAngleWrap = panelEl.querySelector('#spot-angle-wrap') as HTMLElement;
  const sliderSpotElev = panelEl.querySelector('#slider-spot-elev') as HTMLInputElement;
  const valSpotElev = panelEl.querySelector('#val-spot-elev') as HTMLElement;
  const sliderSpotAzim = panelEl.querySelector('#slider-spot-azim') as HTMLInputElement;
  const valSpotAzim = panelEl.querySelector('#val-spot-azim') as HTMLElement;

  const setToggleStyle = (btn: HTMLButtonElement, active: boolean, textOn: string, textOff: string): void => {
    btn.textContent = active ? textOn : textOff;
    btn.classList.toggle('active', active);
    btn.classList.toggle('inactive', !active);
  };

  const activeSpot = (): SpotlightChannelState => state.spotlights[state.activeSpotlightIndex];

  const isStatsVisible = (): boolean => {
    if (!statsEl) return false;
    return window.getComputedStyle(statsEl).display !== 'none';
  };

  const renderPanel = (): void => {
    presetButtons.forEach(({ id, btn }) => {
      btn.classList.toggle('selected', state.activePreset === id);
    });
    setToggleStyle(btnGravity, state.gravityEnabled, 'ON (espacio curvo)', 'OFF (luz recta)');
    setToggleStyle(btnPause, !state.paused, 'Corriendo', 'Pausado');
    setToggleStyle(btnBh2, state.secondaryBlackHoleEnabled, 'ON (activo)', 'OFF (inactivo)');
    setToggleStyle(btnBg, state.backgroundEnabled, 'ON (rejilla/estrellas)', 'OFF (negro)');
    setToggleStyle(btnAccretion, state.accretionDiskEnabled, 'ON (activo)', 'OFF (inactivo)');
    setToggleStyle(btnTextures, state.planetTexturesEnabled, 'ON (activo)', 'OFF (blancos)');
    const statsVisible = isStatsVisible();
    setToggleStyle(btnStats, statsVisible, 'Visible', 'Oculto');

    const tabColors = ['#ff5c5c', '#5cff7a', '#5ca8ff'];
    spotTabs.forEach((tab, idx) => {
      const ch = state.spotlights[idx];
      tab.classList.toggle('selected', state.activeSpotlightIndex === idx);
      tab.innerHTML = `<span style="color:${tabColors[idx]}">●</span> ${ch.label} ${ch.enabled ? 'ON' : 'OFF'}`;
    });

    const sp = activeSpot();
    lblSpotState.textContent = `Fuente ${sp.label}`;
    setToggleStyle(btnSpot, sp.enabled, 'ON (activo)', 'OFF (apagado)');

    btnSpotMode.textContent = sp.parallel ? 'Rayos paralelos' : 'Cono';
    btnSpotMode.classList.remove('active', 'inactive');

    sliderSpotInt.value = String(sp.intensity);
    valSpotInt.textContent = sp.intensity.toFixed(1);

    sliderSpotAngle.value = String(sp.angleDeg);
    sliderSpotAngle.disabled = sp.parallel;
    spotAngleWrap.style.opacity = sp.parallel ? '0.45' : '1';
    valSpotAngle.textContent = sp.parallel ? 'N/A' : `${sp.angleDeg}°`;

    sliderSpotElev.value = String(sp.elevationDeg);
    valSpotElev.textContent = `${sp.elevationDeg}°`;

    sliderSpotAzim.value = String(sp.azimuthDeg);
    valSpotAzim.textContent = `${sp.azimuthDeg}°`;
  };

  // ---- 3. Eventos de clic en botones y cambio en sliders --------------------
  presetButtons.forEach(({ id, btn }) => {
    btn.addEventListener('click', () => {
      applyPreset(id, camera, state, onToggleSecondaryBh, onToggleAccretionDisk, getSecondaryBlackHolePos, isDirBlocked);
      renderPanel();
    });
  });

  btnGravity.addEventListener('click', () => {
    state.gravityEnabled = !state.gravityEnabled;
    renderPanel();
  });

  btnPause.addEventListener('click', () => {
    state.paused = !state.paused;
    renderPanel();
  });

  btnBh2.addEventListener('click', () => {
    state.secondaryBlackHoleEnabled = !state.secondaryBlackHoleEnabled;
    onToggleSecondaryBh?.(state.secondaryBlackHoleEnabled);
    renderPanel();
  });

  btnBg.addEventListener('click', () => {
    state.backgroundEnabled = !state.backgroundEnabled;
    renderPanel();
  });

  btnAccretion.addEventListener('click', () => {
    state.accretionDiskEnabled = !state.accretionDiskEnabled;
    onToggleAccretionDisk?.(state.accretionDiskEnabled);
    renderPanel();
  });

  btnTextures.addEventListener('click', () => {
    state.planetTexturesEnabled = !state.planetTexturesEnabled;
    renderPanel();
  });

  const toggleStats = (): void => {
    if (statsEl) {
      const isVisible = isStatsVisible();
      statsEl.style.display = isVisible ? 'none' : 'block';
      renderPanel();
    }
  };

  btnStats?.addEventListener('click', () => {
    toggleStats();
  });

  spotTabs.forEach((tab, idx) => {
    tab.addEventListener('click', () => {
      state.activeSpotlightIndex = idx;
      renderPanel();
    });
  });

  btnSpot.addEventListener('click', () => {
    const sp = activeSpot();
    sp.enabled = !sp.enabled;
    renderPanel();
  });

  btnSpotMode.addEventListener('click', () => {
    const sp = activeSpot();
    sp.parallel = !sp.parallel;
    renderPanel();
  });

  sliderSpotInt.addEventListener('input', () => {
    const sp = activeSpot();
    sp.intensity = parseFloat(sliderSpotInt.value);
    valSpotInt.textContent = sp.intensity.toFixed(1);
  });

  sliderSpotAngle.addEventListener('input', () => {
    const sp = activeSpot();
    sp.angleDeg = parseInt(sliderSpotAngle.value, 10);
    valSpotAngle.textContent = `${sp.angleDeg}°`;
  });

  sliderSpotElev.addEventListener('input', () => {
    const sp = activeSpot();
    sp.elevationDeg = parseInt(sliderSpotElev.value, 10);
    valSpotElev.textContent = `${sp.elevationDeg}°`;
  });

  sliderSpotAzim.addEventListener('input', () => {
    const sp = activeSpot();
    sp.azimuthDeg = parseInt(sliderSpotAzim.value, 10);
    valSpotAzim.textContent = `${sp.azimuthDeg}°`;
  });

  // ---- 4. Atajos de teclado sincronizados con los botones y sliders ---------
  window.addEventListener('keydown', (e) => {
    const key = e.key.toLowerCase();
    if (key === 'g') {
      state.gravityEnabled = !state.gravityEnabled;
    } else if (e.code === 'Space') {
      e.preventDefault();
      state.paused = !state.paused;
    } else if (key === 'b') {
      state.bvhEnabled = !state.bvhEnabled;
    } else if (key === 'm') {
      state.mortonEnabled = !state.mortonEnabled;
    } else if (key === 'h') {
      state.viewMode = (state.viewMode + 1) % 3;
    } else if (e.key === '[') {
      state.stepK = Math.max(0.015, +(state.stepK - 0.005).toFixed(3));
    } else if (e.key === ']') {
      state.stepK = Math.min(0.25, +(state.stepK + 0.005).toFixed(3));
    } else if (e.key === '2') {
      state.secondaryBlackHoleEnabled = !state.secondaryBlackHoleEnabled;
      onToggleSecondaryBh?.(state.secondaryBlackHoleEnabled);
    } else if (key === 'f') {
      state.backgroundEnabled = !state.backgroundEnabled;
    } else if (key === 'd') {
      state.accretionDiskEnabled = !state.accretionDiskEnabled;
      onToggleAccretionDisk?.(state.accretionDiskEnabled);
    } else if (key === 't') {
      state.planetTexturesEnabled = !state.planetTexturesEnabled;
    } else if (key === 'l') {
      const sp = activeSpot();
      sp.enabled = !sp.enabled;
    } else if (key === 'p') {
      toggleStats();
      return;
    } else {
      return;
    }
    renderPanel();
  });

  renderPanel();
  return { renderPanel };
}
