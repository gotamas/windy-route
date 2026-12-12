/**
 * Application controller for Windy Route — Sailing Path Planner in a Vector Field.
 */

import { SHIP_PRESETS, renderPolarDiagram } from './polar.js';
import { WindField } from './windField.js';
import { IslandMap } from './islands.js';
import { SailingPathfinder } from './pathfinder.js';
import { SeaRenderer } from './renderer.js';

const WORLD_WIDTH = 120; // nautical miles
const WORLD_HEIGHT = 80; // nautical miles

function formatDuration(hours) {
  if (!Number.isFinite(hours)) return 'Unreachable';
  const totalMin = Math.round(hours * 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m}m`;
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

function windCompassFrom(wx, wy) {
  // Direction wind is coming FROM: (-wx, -wy) in screen coords (+x East, +y South)
  const rad = Math.atan2(-wy, -wx);
  // Convert to nautical bearing (0 = N, 90 = E, 180 = S, 270 = W)
  const deg = ((rad * 180) / Math.PI + 90 + 360) % 360;
  const dirs = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  const idx = Math.round(deg / 22.5) % 16;
  return dirs[idx];
}

function densityLabel(v) {
  if (v === 0) return 'Open Sea';
  if (v <= 3) return 'Sparse';
  if (v <= 6) return 'Medium';
  if (v <= 8) return 'Dense';
  return 'Archipelago';
}

function chaosLabel(v) {
  if (v <= 3) return 'Steady';
  if (v <= 6) return 'Moderate';
  if (v <= 8) return 'Dynamic';
  return 'Stormy';
}

// DOM References
const seaCanvas = document.getElementById('sea-canvas');
const polarCanvas = document.getElementById('polar-canvas');
const btnRandomize = document.getElementById('btn-randomize');
const btnAnimate = document.getElementById('btn-animate');
const animateIcon = document.getElementById('animate-icon');
const animateLabel = document.getElementById('animate-label');
const modeButtons = Array.from(document.querySelectorAll('.seg-btn'));
const presetSelect = document.getElementById('preset-select');
const statusBanner = document.getElementById('status-banner');

// Stat outputs
const statTime = document.getElementById('stat-time');
const statVsDirect = document.getElementById('stat-vs-direct');
const statDistance = document.getElementById('stat-distance');
const statAvgSpeed = document.getElementById('stat-avg-speed');
const statTacks = document.getElementById('stat-tacks');
const statCompute = document.getElementById('stat-compute');
const liveShipCard = document.getElementById('live-ship-card');
const statLiveSpeed = document.getElementById('stat-live-speed');
const statLivePos = document.getElementById('stat-live-pos');
const inspWind = document.getElementById('insp-wind');
const inspEta = document.getElementById('insp-eta');
const polarWindLabel = document.getElementById('polar-wind-label');

// Parameter sliders
const sliders = {
  maxSpeed: document.getElementById('param-max-speed'),
  noGoAngle: document.getElementById('param-no-go'),
  upwindEff: document.getElementById('param-upwind'),
  reachEff: document.getElementById('param-reach'),
  downwindEff: document.getElementById('param-downwind'),
  tackPenaltyMin: document.getElementById('param-tack-penalty'),
  windRef: document.getElementById('param-wind-ref'),
  islandDensity: document.getElementById('param-islands'),
  windChaos: document.getElementById('param-wind-chaos'),
};

const outputs = {
  maxSpeed: document.getElementById('val-max-speed'),
  noGoAngle: document.getElementById('val-no-go'),
  upwindEff: document.getElementById('val-upwind'),
  reachEff: document.getElementById('val-reach'),
  downwindEff: document.getElementById('val-downwind'),
  tackPenaltyMin: document.getElementById('val-tack-penalty'),
  windRef: document.getElementById('val-wind-ref'),
  islandDensity: document.getElementById('val-islands'),
  windChaos: document.getElementById('val-wind-chaos'),
};

const toggles = {
  showStreamlines: document.getElementById('opt-streamlines'),
  showArrows: document.getElementById('opt-arrows'),
  showIsochrones: document.getElementById('opt-isochrones'),
  showDirect: document.getElementById('opt-direct'),
};

// Application State
const state = {
  seed: 20261212,
  params: { ...SHIP_PRESETS.sloop },
  islandDensity: 5,
  windChaos: 5,
  options: {
    showStreamlines: true,
    showArrows: true,
    showIsochrones: true,
    showDirect: true,
  },
  mode: 'drag', // 'drag' | 'start' | 'end'
  startPt: { x: 14, y: 40 },
  endPt: { x: 106, y: 40 },
  windField: null,
  islandMap: null,
  route: null,
  hoverTarget: null, // 'start' | 'end' | null
  dragTarget: null,  // 'start' | 'end' | null
  animating: false,
  animTimeHours: 0,
  shipState: null,
};

const pathfinder = new SailingPathfinder(WORLD_WIDTH, WORLD_HEIGHT, 84, 56);
const renderer = new SeaRenderer(seaCanvas, WORLD_WIDTH, WORLD_HEIGHT);

let statusTimer = null;
function showBanner(msg, durationMs = 2600) {
  statusBanner.textContent = msg;
  statusBanner.hidden = false;
  if (statusTimer) clearTimeout(statusTimer);
  if (durationMs > 0) {
    statusTimer = setTimeout(() => {
      statusBanner.hidden = true;
    }, durationMs);
  }
}

function hideBanner() {
  if (statusTimer) clearTimeout(statusTimer);
  statusBanner.hidden = true;
}

function syncOutputs() {
  outputs.maxSpeed.textContent = `${state.params.maxSpeed.toFixed(1)} kn`;
  outputs.noGoAngle.textContent = `${Math.round(state.params.noGoAngle)}°`;
  outputs.upwindEff.textContent = `${state.params.upwindEff.toFixed(2)}×`;
  outputs.reachEff.textContent = `${state.params.reachEff.toFixed(2)}×`;
  outputs.downwindEff.textContent = `${state.params.downwindEff.toFixed(2)}×`;
  outputs.tackPenaltyMin.textContent = `${Math.round(state.params.tackPenaltyMin)} min`;
  outputs.windRef.textContent = `${Math.round(state.params.windRef)} kn`;
  outputs.islandDensity.textContent = densityLabel(state.islandDensity);
  outputs.windChaos.textContent = chaosLabel(state.windChaos);

  const refWind = Math.round(state.params.windRef);
  polarWindLabel.textContent = `Ref: ${refWind} kn Wind`;
  renderPolarDiagram(polarCanvas, state.params, refWind);
}

function applyPreset(key) {
  const preset = SHIP_PRESETS[key];
  if (!preset) return;
  state.params = { ...preset };
  sliders.maxSpeed.value = preset.maxSpeed;
  sliders.noGoAngle.value = preset.noGoAngle;
  sliders.upwindEff.value = preset.upwindEff;
  sliders.reachEff.value = preset.reachEff;
  sliders.downwindEff.value = preset.downwindEff;
  sliders.tackPenaltyMin.value = preset.tackPenaltyMin;
  sliders.windRef.value = preset.windRef;
  syncOutputs();
  replan(true);
}

function generateWorld(seed) {
  state.seed = seed;
  state.windField = new WindField(WORLD_WIDTH, WORLD_HEIGHT, seed, state.windChaos);
  state.islandMap = new IslandMap(WORLD_WIDTH, WORLD_HEIGHT, seed, state.islandDensity);
  pathfinder.bindWorld(state.windField, state.islandMap);

  // Place Start and End in interesting open-water positions
  const randY1 = 14 + ((seed % 520) / 520) * (WORLD_HEIGHT - 28);
  const randY2 = 14 + (((seed * 7) % 520) / 520) * (WORLD_HEIGHT - 28);
  state.startPt = state.islandMap.findNearestWater(13, randY1, -0.07);
  state.endPt = state.islandMap.findNearestWater(WORLD_WIDTH - 13, randY2, -0.07);

  renderer.invalidateTerrain();
  stopAnimation();
  replan(true);

  // If endpoints happen to be separated by a landmass, relocate cleanly
  if (!state.route.found) {
    state.startPt = state.islandMap.findNearestWater(10, 12, -0.06);
    state.endPt = state.islandMap.findNearestWater(WORLD_WIDTH - 10, WORLD_HEIGHT - 12, -0.06);
    replan(true);
  }
}

function replan(fullIsochrones = true) {
  const useFull = fullIsochrones && state.options.showIsochrones;
  state.route = pathfinder.planRoute(state.startPt, state.endPt, state.params, {
    fullIsochrones: useFull,
  });
  renderer.invalidateIsochrones();
  updateStatsUI();

  if (!state.route.found) {
    showBanner('No navigable sailing route found between Start and End — try moving a point or reducing island density.', 0);
    stopAnimation();
  } else {
    hideBanner();
    // Keep ship parked at start when not animating
    if (!state.animating) {
      state.animTimeHours = 0;
      state.shipState = sampleShipAtTime(0);
    }
  }
}

function updateStatsUI() {
  const r = state.route;
  if (!r || !r.found) {
    statTime.textContent = '--';
    statVsDirect.textContent = 'No route found';
    statDistance.textContent = '--';
    statAvgSpeed.textContent = 'avg -- kn';
    statTacks.textContent = '--';
    statCompute.textContent = r ? `solved in ${r.computeMs.toFixed(0)} ms` : '--';
    return;
  }

  statTime.textContent = formatDuration(r.totalTimeHours);
  statDistance.textContent = `${r.totalDistNm.toFixed(1)} nm`;
  statAvgSpeed.textContent = `avg ${r.avgSpeedKnots.toFixed(1)} kn`;

  const totalManeuvers = r.tacks + r.gybes;
  statTacks.textContent = `${totalManeuvers} (${r.tacks}T / ${r.gybes}G)`;
  statCompute.textContent = `solved in ${r.computeMs.toFixed(0)} ms`;

  if (r.direct && r.direct.found) {
    if (r.direct.blockedByHeadwind) {
      statVsDirect.textContent = `direct (${r.direct.distNm.toFixed(0)} nm) hits No-Go Zone`;
    } else if (Number.isFinite(r.direct.timeHours) && r.direct.timeHours > r.totalTimeHours + 0.02) {
      const savedPct = Math.round(((r.direct.timeHours - r.totalTimeHours) / r.direct.timeHours) * 100);
      statVsDirect.textContent = `${savedPct}% faster than direct (${formatDuration(r.direct.timeHours)})`;
    } else {
      statVsDirect.textContent = `direct dist ${r.direct.distNm.toFixed(1)} nm`;
    }
  } else {
    statVsDirect.textContent = 'optimal sailing route';
  }
}

/**
 * Interpolate ship position, heading, speed, and sail trim along the planned route at time tHours.
 */
function sampleShipAtTime(tHours) {
  const r = state.route;
  if (!r || !r.found || r.waypoints.length < 2) return null;
  const pts = r.waypoints;
  const totalT = r.totalTimeHours;

  if (tHours <= 0) {
    const p0 = pts[0];
    return {
      x: p0.x,
      y: p0.y,
      headingRad: p0.headingRad,
      boatSpeed: p0.boatSpeed,
      twaDeg: p0.twaDeg,
      tack: p0.tack,
      pointOfSail: p0.pointOfSail,
      elapsedHours: 0,
    };
  }
  if (tHours >= totalT) {
    const last = pts[pts.length - 1];
    return {
      x: last.x,
      y: last.y,
      headingRad: last.headingRad,
      boatSpeed: last.boatSpeed,
      twaDeg: last.twaDeg,
      tack: last.tack,
      pointOfSail: 'Arrived',
      elapsedHours: totalT,
    };
  }

  // Binary / linear scan for current segment
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    if (tHours <= b.timeHours) {
      const span = Math.max(1e-5, b.timeHours - a.timeHours);
      const frac = Math.max(0, Math.min(1, (tHours - a.timeHours) / span));
      return {
        x: a.x + (b.x - a.x) * frac,
        y: a.y + (b.y - a.y) * frac,
        headingRad: b.headingRad,
        boatSpeed: b.boatSpeed,
        twaDeg: b.twaDeg,
        tack: b.tack,
        pointOfSail: b.pointOfSail,
        elapsedHours: tHours,
      };
    }
  }
  return null;
}

function startAnimation() {
  if (!state.route || !state.route.found) return;
  if (state.animTimeHours >= state.route.totalTimeHours) {
    state.animTimeHours = 0;
  }
  state.animating = true;
  btnAnimate.classList.add('playing');
  animateIcon.textContent = '⏸';
  animateLabel.textContent = 'Pause';
  liveShipCard.hidden = false;
}

function stopAnimation() {
  state.animating = false;
  btnAnimate.classList.remove('playing');
  animateIcon.textContent = '▶';
  animateLabel.textContent = 'Sail Route';
  liveShipCard.hidden = true;
}

// Interaction Mode
function setMode(mode) {
  state.mode = mode;
  for (const btn of modeButtons) {
    btn.classList.toggle('active', btn.dataset.mode === mode);
  }
  seaCanvas.classList.toggle('mode-pick', mode !== 'drag');
}

modeButtons.forEach((btn) => {
  btn.addEventListener('click', () => setMode(btn.dataset.mode));
});

btnRandomize.addEventListener('click', () => {
  const newSeed = Math.floor(Math.random() * 0xffffffff);
  generateWorld(newSeed);
});

btnAnimate.addEventListener('click', () => {
  if (state.animating) {
    stopAnimation();
  } else {
    startAnimation();
  }
});

presetSelect.addEventListener('change', () => {
  if (presetSelect.value !== 'custom') {
    applyPreset(presetSelect.value);
  }
});

// Debounced full-isochrone solver when scrubbing ship sliders
let sliderIsoTimer = null;
function scheduleFullIsoReplan() {
  if (sliderIsoTimer) clearTimeout(sliderIsoTimer);
  sliderIsoTimer = setTimeout(() => {
    replan(true);
  }, 110);
}

function bindShipSlider(key, parseFn = parseFloat) {
  sliders[key].addEventListener('input', () => {
    state.params[key] = parseFn(sliders[key].value);
    presetSelect.value = 'custom';
    syncOutputs();
    replan(false); // Fast instant A* feedback while sliding
    scheduleFullIsoReplan();
  });
}

bindShipSlider('maxSpeed');
bindShipSlider('noGoAngle');
bindShipSlider('upwindEff');
bindShipSlider('reachEff');
bindShipSlider('downwindEff');
bindShipSlider('tackPenaltyMin');
bindShipSlider('windRef');

sliders.islandDensity.addEventListener('input', () => {
  state.islandDensity = parseInt(sliders.islandDensity.value, 10);
  syncOutputs();
  generateWorld(state.seed);
});

sliders.windChaos.addEventListener('input', () => {
  state.windChaos = parseInt(sliders.windChaos.value, 10);
  syncOutputs();
  state.windField = new WindField(WORLD_WIDTH, WORLD_HEIGHT, state.seed, state.windChaos);
  pathfinder.bindWorld(state.windField, state.islandMap);
  replan(true);
});

// Visualization toggles
Object.keys(toggles).forEach((key) => {
  toggles[key].addEventListener('change', () => {
    state.options[key] = toggles[key].checked;
    if (key === 'showIsochrones' && state.options.showIsochrones) {
      replan(true);
    }
  });
});

// Pointer Interaction on the Sea Canvas
function getCanvasCoords(ev) {
  const rect = seaCanvas.getBoundingClientRect();
  const sx = ev.clientX - rect.left;
  const sy = ev.clientY - rect.top;
  const w = renderer.screenToWorld(sx, sy);
  return { sx, sy, wx: w.x, wy: w.y };
}

function hitTestBeacon(sx, sy) {
  const sPos = renderer.worldToScreen(state.startPt.x, state.startPt.y);
  const ePos = renderer.worldToScreen(state.endPt.x, state.endPt.y);
  const dStart = Math.hypot(sx - sPos.x, sy - sPos.y);
  const dEnd = Math.hypot(sx - ePos.x, sy - ePos.y);
  const hitRadius = 18;
  if (dStart < hitRadius && dStart <= dEnd) return 'start';
  if (dEnd < hitRadius) return 'end';
  return null;
}

function placePoint(which, wx, wy, fullIso) {
  const clampedX = Math.max(1.5, Math.min(WORLD_WIDTH - 1.5, wx));
  const clampedY = Math.max(1.5, Math.min(WORLD_HEIGHT - 1.5, wy));
  let target = { x: clampedX, y: clampedY };
  if (state.islandMap.isLand(clampedX, clampedY, -0.025)) {
    target = state.islandMap.findNearestWater(clampedX, clampedY, -0.05);
  }
  if (which === 'start') {
    state.startPt = target;
  } else {
    state.endPt = target;
  }
  stopAnimation();
  replan(fullIso);
}

seaCanvas.addEventListener('pointerdown', (ev) => {
  if (ev.button !== 0) return;
  const { sx, sy, wx, wy } = getCanvasCoords(ev);
  if (wx < 0 || wx > WORLD_WIDTH || wy < 0 || wy > WORLD_HEIGHT) return;

  if (state.mode === 'start') {
    placePoint('start', wx, wy, true);
    return;
  }
  if (state.mode === 'end') {
    placePoint('end', wx, wy, true);
    return;
  }

  // Drag mode: grab Start or End beacon
  const hit = hitTestBeacon(sx, sy);
  if (hit) {
    state.dragTarget = hit;
    seaCanvas.classList.add('is-dragging');
    seaCanvas.setPointerCapture(ev.pointerId);
  }
});

seaCanvas.addEventListener('pointermove', (ev) => {
  const { sx, sy, wx, wy } = getCanvasCoords(ev);

  // Update cursor inspector (Wind + ETA from Start)
  if (wx >= 0 && wx <= WORLD_WIDTH && wy >= 0 && wy <= WORLD_HEIGHT && state.windField) {
    const w = state.windField.sample(wx, wy);
    const dir = windCompassFrom(w.wx, w.wy);
    inspWind.textContent = `${w.speed.toFixed(1)} kn from ${dir}`;

    if (state.islandMap.isLand(wx, wy, -0.015)) {
      inspEta.textContent = 'Land';
    } else if (state.route && state.route.timeGrid) {
      const cell = pathfinder.worldToGrid(wx, wy);
      const eta = state.route.timeGrid[cell.idx];
      inspEta.textContent = Number.isFinite(eta) ? formatDuration(eta) : '--';
    } else {
      inspEta.textContent = '--';
    }
  }

  if (state.dragTarget) {
    placePoint(state.dragTarget, wx, wy, false);
    return;
  }

  if (state.mode === 'drag') {
    state.hoverTarget = hitTestBeacon(sx, sy);
    seaCanvas.style.cursor = state.hoverTarget ? 'grab' : 'default';
  } else {
    state.hoverTarget = null;
    seaCanvas.style.cursor = 'crosshair';
  }
});

function endDrag(ev) {
  if (!state.dragTarget) return;
  state.dragTarget = null;
  seaCanvas.classList.remove('is-dragging');
  if (ev && seaCanvas.hasPointerCapture(ev.pointerId)) {
    seaCanvas.releasePointerCapture(ev.pointerId);
  }
  // Bake full-ocean isochrones once drag finishes
  replan(true);
}

seaCanvas.addEventListener('pointerup', endDrag);
seaCanvas.addEventListener('pointercancel', endDrag);

// Resize handling
window.addEventListener('resize', () => {
  renderer.resize();
});

// Main 60fps Animation Loop
let lastFrameMs = performance.now();
function tick(nowMs) {
  const dtSec = Math.min(0.06, Math.max(0.001, (nowMs - lastFrameMs) / 1000));
  lastFrameMs = nowMs;

  if (state.windField) {
    if (state.options.showStreamlines) {
      renderer.stepParticles(state.windField, dtSec);
    }

    if (state.animating && state.route && state.route.found) {
      // Scale playback speed so any route plays cleanly over ~10 seconds
      const simHoursPerSec = Math.max(0.6, state.route.totalTimeHours / 10.5);
      state.animTimeHours += dtSec * simHoursPerSec;
      if (state.animTimeHours >= state.route.totalTimeHours) {
        state.animTimeHours = state.route.totalTimeHours;
        state.shipState = sampleShipAtTime(state.animTimeHours);
        stopAnimation();
      } else {
        state.shipState = sampleShipAtTime(state.animTimeHours);
        if (state.shipState) {
          const tackLabel = state.shipState.tack === 1 ? 'Stbd' : 'Port';
          statLiveSpeed.textContent = `${state.shipState.boatSpeed.toFixed(1)} kn`;
          statLivePos.textContent = `${state.shipState.pointOfSail} • ${tackLabel} (${Math.round(state.shipState.twaDeg)}° TWA)`;
        }
      }
    }

    renderer.render(state, nowMs);
  }

  requestAnimationFrame(tick);
}

// Bootstrap
renderer.resize();
syncOutputs();
generateWorld(state.seed);
requestAnimationFrame(tick);
