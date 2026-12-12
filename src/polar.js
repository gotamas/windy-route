/**
 * Sailing ship polar velocity model and presets.
 *
 * Conventions:
 * - World coordinates: +x East, +y South (matching Canvas 2D).
 * - Wind vector (wx, wy): direction wind blows TOWARDS, magnitude in knots.
 * - True Wind Angle (TWA): angle in [0, PI] between boat heading and
 *   the direction the wind is coming FROM (0 = dead headwind, PI = dead run).
 */

export const SHIP_PRESETS = {
  sloop: {
    name: 'Cruising Sloop',
    maxSpeed: 12.0,
    noGoAngle: 42,
    upwindEff: 0.68,
    reachEff: 1.00,
    downwindEff: 0.62,
    tackPenaltyMin: 8,
    windRef: 18,
  },
  racer: {
    name: 'Ocean Racing Yacht',
    maxSpeed: 18.0,
    noGoAngle: 35,
    upwindEff: 0.78,
    reachEff: 1.12,
    downwindEff: 0.58,
    tackPenaltyMin: 5,
    windRef: 16,
  },
  catamaran: {
    name: 'Foiling Catamaran',
    maxSpeed: 24.0,
    noGoAngle: 38,
    upwindEff: 0.72,
    reachEff: 1.25,
    downwindEff: 0.45,
    tackPenaltyMin: 6,
    windRef: 14,
  },
  galleon: {
    name: 'Square-Rigged Tall Ship',
    maxSpeed: 9.5,
    noGoAngle: 64,
    upwindEff: 0.42,
    reachEff: 0.92,
    downwindEff: 1.02,
    tackPenaltyMin: 20,
    windRef: 20,
  },
};

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

/**
 * Evaluate dimensionless polar shape factor for a given TWA in degrees.
 * Returns 0 inside the no-go zone.
 */
export function getPolarShapeFactor(twaDeg, params) {
  const noGo = params.noGoAngle;
  if (twaDeg < noGo) {
    return 0;
  }

  const closeHauledAngle = Math.min(noGo + 12, 82);
  const beamAngle = 92;
  const broadAngle = 132;

  const pClose = params.upwindEff;
  const pBeam = params.reachEff * 0.92;
  const pBroad = params.reachEff;
  const pRun = params.downwindEff;

  if (twaDeg < closeHauledAngle) {
    const t = smoothstep(noGo, closeHauledAngle, twaDeg);
    return lerp(pClose * 0.58, pClose, t);
  }
  if (twaDeg < beamAngle) {
    const t = smoothstep(closeHauledAngle, beamAngle, twaDeg);
    return lerp(pClose, pBeam, t);
  }
  if (twaDeg < broadAngle) {
    const t = smoothstep(beamAngle, broadAngle, twaDeg);
    return lerp(pBeam, pBroad, t);
  }
  const t = smoothstep(broadAngle, 180, twaDeg);
  return lerp(pBroad, pRun, t);
}

/**
 * Compute wind speed scaling multiplier.
 */
export function getWindSpeedFactor(windSpeedKnots, params) {
  if (windSpeedKnots <= 0.1) return 0.05;
  const ratio = windSpeedKnots / Math.max(4, params.windRef);
  // Smooth sublinear response with gentle high-wind saturation
  return Math.min(1.18, Math.pow(ratio, 0.72));
}

/**
 * Compute ship speed in knots for a given True Wind Angle (radians) and wind speed (knots).
 * Returns 0 if heading is inside the No-Go Zone.
 */
export function getBoatSpeed(twaRad, windSpeedKnots, params) {
  const twaDeg = (twaRad * 180) / Math.PI;
  const shape = getPolarShapeFactor(twaDeg, params);
  if (shape <= 0) return 0;

  const windFactor = getWindSpeedFactor(windSpeedKnots, params);
  // Tiny minimum drift in near-dead calm so doldrums are slow rather than NaN
  const speed = params.maxSpeed * shape * windFactor;
  return Math.max(0.35, Math.min(params.maxSpeed * 1.35, speed));
}

/**
 * Compute True Wind Angle (radians in [0, PI]) and tack (0 = Port, 1 = Starboard)
 * given unit heading (hx, hy) and wind vector (wx, wy) blowing TOWARDS.
 */
export function computeWindRelation(hx, hy, wx, wy) {
  const windSpeed = Math.hypot(wx, wy);
  if (windSpeed < 1e-6) {
    return { twaRad: Math.PI / 2, windSpeed: 0, tack: 0 };
  }
  // Wind comes FROM (-wx, -wy)
  const cosTwa = Math.max(-1, Math.min(1, (-wx * hx - wy * hy) / windSpeed));
  const twaRad = Math.acos(cosTwa);
  // Cross product in screen coords (+x East, +y South):
  // cross < 0 => wind from starboard (right of bow); cross >= 0 => port (left of bow)
  const cross = wy * hx - wx * hy;
  const tack = cross < 0 ? 1 : 0;
  return { twaRad, windSpeed, tack };
}

/**
 * Admissible upper bound on boat speed across the entire wind field (for A* heuristic).
 */
export function getMaxPossibleSpeed(maxFieldWindKnots, params) {
  const maxShape = Math.max(params.upwindEff, params.reachEff, params.downwindEff, 0.1);
  const maxWindFactor = getWindSpeedFactor(Math.max(maxFieldWindKnots, params.windRef), params);
  return Math.max(0.5, Math.min(params.maxSpeed * 1.35, params.maxSpeed * maxShape * maxWindFactor));
}

/**
 * Human-readable point of sail name for telemetry HUD.
 */
export function getPointOfSail(twaDeg, noGoAngle) {
  if (twaDeg < noGoAngle) return 'In Irons';
  if (twaDeg < 62) return 'Close-Hauled';
  if (twaDeg < 80) return 'Close Reach';
  if (twaDeg < 105) return 'Beam Reach';
  if (twaDeg < 150) return 'Broad Reach';
  return 'Running';
}

/**
 * Draw the live polar velocity diagram onto a small sidebar canvas.
 */
export function renderPolarDiagram(canvas, params, refWindKnots = 15) {
  const dpr = window.devicePixelRatio || 1;
  const cssW = 260;
  const cssH = 216;
  if (canvas.width !== cssW * dpr || canvas.height !== cssH * dpr) {
    canvas.width = cssW * dpr;
    canvas.height = cssH * dpr;
  }
  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, cssW, cssH);

  const cx = cssW * 0.5;
  const cy = cssH * 0.52;
  const maxR = 84;

  // Determine radial scale
  const maxRefSpeed = Math.max(
    8,
    Math.ceil((params.maxSpeed * Math.max(params.reachEff, params.downwindEff, 1.0) * 1.15) / 4) * 4
  );

  // Draw concentric speed rings
  const ringCount = 4;
  ctx.font = '10px "JetBrains Mono", monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  for (let i = 1; i <= ringCount; i++) {
    const r = (maxR * i) / ringCount;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = i === ringCount ? 'rgba(148, 163, 184, 0.25)' : 'rgba(148, 163, 184, 0.12)';
    ctx.lineWidth = 1;
    ctx.stroke();

    if (i === 2 || i === 4) {
      const spd = Math.round((maxRefSpeed * i) / ringCount);
      ctx.fillStyle = 'rgba(148, 163, 184, 0.65)';
      ctx.fillText(`${spd}kn`, cx + r + 1, cy - 8);
    }
  }

  // Draw radial spokes every 45 deg
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
  for (let deg = 0; deg < 360; deg += 45) {
    const rad = ((deg - 90) * Math.PI) / 180;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(rad) * maxR, cy + Math.sin(rad) * maxR);
    ctx.stroke();
  }

  // Draw No-Go Zone wedge at the top (0 deg = wind from top)
  const noGoRad = (params.noGoAngle * Math.PI) / 180;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.arc(cx, cy, maxR, -Math.PI / 2 - noGoRad, -Math.PI / 2 + noGoRad);
  ctx.closePath();
  ctx.fillStyle = 'rgba(251, 113, 133, 0.18)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(251, 113, 133, 0.55)';
  ctx.setLineDash([3, 3]);
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.setLineDash([]);

  // Draw polar curves for two wind speeds: dim (8kn) and primary (refWindKnots)
  const drawCurve = (windKn, stroke, fill, lineWidth) => {
    ctx.beginPath();
    let started = false;
    // Right half (0 -> 180) then left half (180 -> 0)
    const steps = 120;
    for (let s = 0; s <= steps; s++) {
      const twaDeg = (s / steps) * 180;
      const spd = getBoatSpeed((twaDeg * Math.PI) / 180, windKn, params);
      const r = (spd / maxRefSpeed) * maxR;
      const angle = -Math.PI / 2 + (twaDeg * Math.PI) / 180;
      const px = cx + Math.cos(angle) * r;
      const py = cy + Math.sin(angle) * r;
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
      } else {
        ctx.lineTo(px, py);
      }
    }
    for (let s = steps; s >= 0; s--) {
      const twaDeg = (s / steps) * 180;
      const spd = getBoatSpeed((twaDeg * Math.PI) / 180, windKn, params);
      const r = (spd / maxRefSpeed) * maxR;
      const angle = -Math.PI / 2 - (twaDeg * Math.PI) / 180;
      const px = cx + Math.cos(angle) * r;
      const py = cy + Math.sin(angle) * r;
      ctx.lineTo(px, py);
    }
    ctx.closePath();
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lineWidth;
    ctx.stroke();
  };

  drawCurve(refWindKnots * 0.55, 'rgba(56, 189, 248, 0.35)', 'rgba(56, 189, 248, 0.06)', 1.2);
  drawCurve(refWindKnots, '#38bdf8', 'rgba(56, 189, 248, 0.22)', 2.2);

  // Wind direction arrow at top
  ctx.fillStyle = '#e0f2fe';
  ctx.font = '600 10px Inter, sans-serif';
  ctx.fillText('WIND FROM 0°', cx, 11);
  ctx.fillStyle = 'rgba(148, 163, 184, 0.75)';
  ctx.fillText('180° RUN', cx, cssH - 8);
  ctx.fillText('90°', cx + maxR + 18, cy);
  ctx.fillText('90°', cx - maxR - 18, cy);

  // Center boat dot
  ctx.beginPath();
  ctx.arc(cx, cy, 3, 0, Math.PI * 2);
  ctx.fillStyle = '#fbbf24';
  ctx.fill();

  ctx.restore();
}
