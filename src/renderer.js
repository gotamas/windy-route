/**
 * High-FPS HTML5 Canvas visualization for the Sailing Path Planner.
 *
 * Layers:
 * 1. Cached terrain + bathymetry + nautical chart graticule (offscreen canvas)
 * 2. Cached travel-time isochrone contours (offscreen canvas)
 * 3. Live animated wind streamlines & crisp wind vector arrows
 * 4. Geometric shortest path (reference) & optimal sailing route with tack markers
 * 5. Interactive Start / End beacons & animated sailboat with realistic sail trim
 */

function windSpeedColor(speedKn, alpha = 1) {
  // 2 kn -> soft slate blue, 12 kn -> sky cyan, 22+ kn -> bright aqua-mint
  const t = Math.max(0, Math.min(1, (speedKn - 2) / 22));
  const r = Math.round(70 + (56 - 70) * t + Math.max(0, t - 0.65) * 190);
  const g = Math.round(140 + (210 - 140) * t + Math.max(0, t - 0.65) * 35);
  const b = Math.round(205 + (248 - 205) * t);
  return `rgba(${Math.min(255, r)}, ${Math.min(255, g)}, ${Math.min(255, b)}, ${alpha})`;
}

export class SeaRenderer {
  constructor(canvas, worldWidth, worldHeight) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.worldWidth = worldWidth;
    this.worldHeight = worldHeight;

    this.dpr = window.devicePixelRatio || 1;
    this.cssWidth = 800;
    this.cssHeight = 600;

    // Viewport transform (fits world cleanly inside canvas with uniform aspect ratio)
    this.scale = 1;
    this.offsetX = 0;
    this.offsetY = 0;

    // Offscreen caches
    this.terrainCanvas = document.createElement('canvas');
    this.isoCanvas = document.createElement('canvas');
    this.hasTerrainCache = false;
    this.hasIsoCache = false;

    // Animated wind streamline particles
    this.particleCount = 520;
    this.particles = [];
    this._initParticles();
  }

  _initParticles() {
    this.particles = [];
    for (let i = 0; i < this.particleCount; i++) {
      this.particles.push(this._spawnParticle(true));
    }
  }

  _spawnParticle(randomAge = false) {
    const x = Math.random() * this.worldWidth;
    const y = Math.random() * this.worldHeight;
    const maxAge = 45 + Math.random() * 65;
    return {
      x,
      y,
      px: x,
      py: y,
      age: randomAge ? Math.random() * maxAge : 0,
      maxAge,
    };
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    this.cssWidth = Math.max(200, Math.floor(rect.width));
    this.cssHeight = Math.max(200, Math.floor(rect.height));
    this.dpr = window.devicePixelRatio || 1;

    this.canvas.width = Math.floor(this.cssWidth * this.dpr);
    this.canvas.height = Math.floor(this.cssHeight * this.dpr);

    // Fill viewport while preserving aspect ratio (cover-like or crisp fit)
    const sx = this.cssWidth / this.worldWidth;
    const sy = this.cssHeight / this.worldHeight;
    this.scale = Math.min(sx, sy);
    this.offsetX = (this.cssWidth - this.worldWidth * this.scale) * 0.5;
    this.offsetY = (this.cssHeight - this.worldHeight * this.scale) * 0.5;

    this.hasTerrainCache = false;
    this.hasIsoCache = false;
  }

  worldToScreen(wx, wy) {
    return {
      x: this.offsetX + wx * this.scale,
      y: this.offsetY + wy * this.scale,
    };
  }

  screenToWorld(sx, sy) {
    return {
      x: (sx - this.offsetX) / this.scale,
      y: (sy - this.offsetY) / this.scale,
    };
  }

  invalidateTerrain() {
    this.hasTerrainCache = false;
  }

  invalidateIsochrones() {
    this.hasIsoCache = false;
  }

  /**
   * Bake ocean bathymetry, coastlines, islands, and topographic contours onto an offscreen canvas.
   */
  _bakeTerrain(islandMap) {
    const w = Math.max(1, Math.round(this.worldWidth * this.scale));
    const h = Math.max(1, Math.round(this.worldHeight * this.scale));
    this.terrainCanvas.width = w;
    this.terrainCanvas.height = h;
    const ctx = this.terrainCanvas.getContext('2d');

    const img = ctx.createImageData(w, h);
    const data = img.data;

    for (let py = 0; py < h; py++) {
      const wy = ((py + 0.5) / h) * this.worldHeight;
      for (let px = 0; px < w; px++) {
        const wx = ((px + 0.5) / w) * this.worldWidth;
        const elev = islandMap.getElevation(wx, wy);
        const idx = (py * w + px) * 4;

        let r, g, b;
        if (elev <= 0) {
          // Ocean bathymetry shading (deep navy -> shelf -> turquoise shoals)
          const depth = -elev; // 0 at shore, ~0.42 in deep ocean
          if (depth < 0.045) {
            // Coastal surf / shallow shoal
            const t = depth / 0.045;
            r = 34 + (14 - 34) * t;
            g = 122 + (78 - 122) * t;
            b = 148 + (116 - 148) * t;
          } else if (depth < 0.14) {
            const t = (depth - 0.045) / 0.095;
            r = 14 + (10 - 14) * t;
            g = 78 + (45 - 78) * t;
            b = 116 + (79 - 116) * t;
          } else {
            const t = Math.min(1, (depth - 0.14) / 0.30);
            r = 10 + (7 - 10) * t;
            g = 45 + (23 - 45) * t;
            b = 79 + (44 - 79) * t;
          }

          // Subtle bathymetry contour rings at -0.05 and -0.14
          const c1 = Math.abs(depth - 0.045);
          const c2 = Math.abs(depth - 0.14);
          if (c1 < 0.0045 || c2 < 0.004) {
            r += 14;
            g += 26;
            b += 34;
          }
        } else {
          // Island terrain with sandy rim, lush highland, rocky peaks & topographic contours
          if (elev < 0.032) {
            // Warm sand shoreline
            r = 176;
            g = 158;
            b = 120;
          } else if (elev < 0.18) {
            const t = (elev - 0.032) / 0.148;
            r = 46 + (34 - 46) * t;
            g = 96 + (78 - 96) * t;
            b = 64 + (54 - 64) * t;
          } else if (elev < 0.42) {
            const t = (elev - 0.18) / 0.24;
            r = 34 + (68 - 34) * t;
            g = 78 + (92 - 78) * t;
            b = 54 + (64 - 54) * t;
          } else {
            const t = Math.min(1, (elev - 0.42) / 0.35);
            r = 68 + (135 - 68) * t;
            g = 92 + (132 - 92) * t;
            b = 64 + (116 - 64) * t;
          }

          // Crisp topographic contour lines on land every 0.12 elevation units
          const band = (elev * 8.5) % 1;
          if (elev > 0.04 && (band < 0.055 || band > 0.945)) {
            r *= 0.84;
            g *= 0.86;
            b *= 0.84;
          }
        }

        data[idx] = Math.max(0, Math.min(255, r));
        data[idx + 1] = Math.max(0, Math.min(255, g));
        data[idx + 2] = Math.max(0, Math.min(255, b));
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(img, 0, 0);

    // Subtle nautical chart coordinate grid
    ctx.strokeStyle = 'rgba(125, 179, 224, 0.07)';
    ctx.lineWidth = 1;
    const stepNm = 10;
    for (let x = stepNm; x < this.worldWidth; x += stepNm) {
      const sx = x * this.scale;
      ctx.beginPath();
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, h);
      ctx.stroke();
    }
    for (let y = stepNm; y < this.worldHeight; y += stepNm) {
      const sy = y * this.scale;
      ctx.beginPath();
      ctx.moveTo(0, sy);
      ctx.lineTo(w, sy);
      ctx.stroke();
    }

    this.hasTerrainCache = true;
  }

  /**
   * Bake glowing travel-time isochrone contour lines onto an offscreen canvas.
   * Uses a capped internal resolution for instant drag-time updates and smooth GPU upscaling.
   */
  _bakeIsochrones(routeResult, islandMap) {
    const targetW = Math.max(1, Math.round(this.worldWidth * this.scale));
    const targetH = Math.max(1, Math.round(this.worldHeight * this.scale));
    const downscale = targetW > 520 ? 520 / targetW : 1;
    const w = Math.max(1, Math.round(targetW * downscale));
    const h = Math.max(1, Math.round(targetH * downscale));
    this.isoCanvas.width = w;
    this.isoCanvas.height = h;
    const ctx = this.isoCanvas.getContext('2d');
    ctx.clearRect(0, 0, w, h);

    if (!routeResult || !routeResult.timeGrid || routeResult.maxFiniteTime <= 0) {
      this.hasIsoCache = true;
      return;
    }

    const { timeGrid, cols, rows, totalTimeHours, maxFiniteTime } = routeResult;
    const refMax = Number.isFinite(totalTimeHours) && totalTimeHours > 0
      ? Math.max(totalTimeHours * 1.45, maxFiniteTime * 0.7)
      : maxFiniteTime;

    // Choose a clean contour interval in hours (e.g., 0.5h, 1h, 2h, 3h, 4h)
    const rawStep = refMax / 9;
    const niceSteps = [0.25, 0.5, 1, 1.5, 2, 3, 4, 6, 8, 12];
    let stepHours = niceSteps[niceSteps.length - 1];
    for (const s of niceSteps) {
      if (s >= rawStep) {
        stepHours = s;
        break;
      }
    }

    const img = ctx.createImageData(w, h);
    const data = img.data;

    // Sample bilinearly from timeGrid to draw crisp glowing isochrone bands
    for (let py = 0; py < h; py++) {
      const wy = ((py + 0.5) / h) * this.worldHeight;
      const gy = (py / h) * rows - 0.5;
      const y0 = Math.max(0, Math.min(rows - 1, Math.floor(gy)));
      const y1 = Math.min(rows - 1, y0 + 1);
      const ty = Math.max(0, Math.min(1, gy - y0));

      for (let px = 0; px < w; px++) {
        const wx = ((px + 0.5) / w) * this.worldWidth;
        if (islandMap.getElevation(wx, wy) > -0.005) continue;

        const gx = (px / w) * cols - 0.5;
        const x0 = Math.max(0, Math.min(cols - 1, Math.floor(gx)));
        const x1 = Math.min(cols - 1, x0 + 1);
        const tx = Math.max(0, Math.min(1, gx - x0));

        const v00 = timeGrid[y0 * cols + x0];
        const v10 = timeGrid[y0 * cols + x1];
        const v01 = timeGrid[y1 * cols + x0];
        const v11 = timeGrid[y1 * cols + x1];

        if (!Number.isFinite(v00) || !Number.isFinite(v10) || !Number.isFinite(v01) || !Number.isFinite(v11)) {
          continue;
        }

        const a = v00 + (v10 - v00) * tx;
        const b = v01 + (v11 - v01) * tx;
        const tVal = a + (b - a) * ty;
        if (tVal <= 0.02) continue;

        const norm = Math.min(1, tVal / refMax);
        const phase = (tVal / stepHours) % 1;
        const distToLine = Math.min(phase, 1 - phase);

        const idx = (py * w + px) * 4;
        if (distToLine < 0.042) {
          // Crisp isochrone line: emerald-teal near start -> cyan -> soft violet far out
          const intensity = 1 - distToLine / 0.042;
          data[idx] = Math.round(45 + 140 * norm);
          data[idx + 1] = Math.round(220 - 85 * norm);
          data[idx + 2] = Math.round(195 + 45 * norm);
          data[idx + 3] = Math.round(115 * intensity);
        } else {
          // Very subtle travel-time tint
          data[idx] = Math.round(32 + 95 * norm);
          data[idx + 1] = Math.round(185 - 80 * norm);
          data[idx + 2] = Math.round(180 + 40 * norm);
          data[idx + 3] = Math.round(16 * (1 - norm * 0.4));
        }
      }
    }

    ctx.putImageData(img, 0, 0);
    this.hasIsoCache = true;
  }

  /**
   * Update particle advection along the wind vector field.
   */
  stepParticles(windField, dtSec) {
    const speedScale = 0.24 * Math.min(0.05, dtSec);
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      p.px = p.x;
      p.py = p.y;

      const w = windField.sample(p.x, p.y);
      p.x += w.wx * speedScale;
      p.y += w.wy * speedScale;
      p.age += 1;

      if (
        p.age >= p.maxAge ||
        p.x < 0 ||
        p.x > this.worldWidth ||
        p.y < 0 ||
        p.y > this.worldHeight
      ) {
        const np = this._spawnParticle(false);
        p.x = np.x;
        p.y = np.y;
        p.px = np.x;
        p.py = np.y;
        p.age = 0;
        p.maxAge = np.maxAge;
      }
    }
  }

  /**
   * Draw a complete frame.
   */
  render(state, timeMs) {
    const {
      windField,
      islandMap,
      route,
      startPt,
      endPt,
      options,
      hoverTarget,
      dragTarget,
      shipState,
    } = state;

    if (!this.hasTerrainCache) {
      this._bakeTerrain(islandMap);
    }
    if (options.showIsochrones && !this.hasIsoCache) {
      this._bakeIsochrones(route, islandMap);
    }

    const ctx = this.ctx;
    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    // Clear full background
    ctx.fillStyle = '#06101c';
    ctx.fillRect(0, 0, this.cssWidth, this.cssHeight);

    // Clip to world ocean frame
    const worldPxW = this.worldWidth * this.scale;
    const worldPxH = this.worldHeight * this.scale;

    ctx.save();
    ctx.beginPath();
    ctx.rect(this.offsetX, this.offsetY, worldPxW, worldPxH);
    ctx.clip();

    // 1. Static bathymetry & islands
    ctx.drawImage(this.terrainCanvas, this.offsetX, this.offsetY, worldPxW, worldPxH);

    // 2. Travel-time isochrones
    if (options.showIsochrones && this.hasIsoCache) {
      ctx.drawImage(this.isoCanvas, this.offsetX, this.offsetY, worldPxW, worldPxH);
    }

    // 3. Wind streamlines
    if (options.showStreamlines) {
      this._drawStreamlines(ctx, windField, islandMap);
    }

    // 4. Crisp wind vector arrows
    if (options.showArrows) {
      this._drawWindArrows(ctx, windField, islandMap);
    }

    // 5. Shortest geometric path (wind-blind comparison)
    if (options.showDirect && route && route.direct && route.direct.found) {
      this._drawDirectPath(ctx, route.direct.points);
    }

    // 6. Optimal sailing route + maneuvers
    if (route && route.found && route.waypoints.length >= 2) {
      this._drawOptimalRoute(ctx, route, timeMs);
    }

    // 7. Start & Destination beacons
    this._drawBeacon(
      ctx,
      startPt,
      '#34d399',
      'START',
      timeMs,
      hoverTarget === 'start' || dragTarget === 'start'
    );
    this._drawBeacon(
      ctx,
      endPt,
      '#fb7185',
      'END',
      timeMs + 600,
      hoverTarget === 'end' || dragTarget === 'end'
    );

    // 8. Animated sailboat
    if (shipState) {
      this._drawSailboat(ctx, shipState, windField);
    }

    ctx.restore();

    // Subtle map frame border
    ctx.strokeStyle = 'rgba(125, 179, 224, 0.22)';
    ctx.lineWidth = 1;
    ctx.strokeRect(this.offsetX + 0.5, this.offsetY + 0.5, worldPxW - 1, worldPxH - 1);

    // Subtle nautical compass rose in lower-left/top-right clear space
    this._drawCompassRose(ctx, this.offsetX + worldPxW - 42, this.offsetY + 86);

    ctx.restore();
  }

  _drawCompassRose(ctx, cx, cy) {
    ctx.save();
    ctx.translate(cx, cy);
    const r = 18;

    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(6, 16, 28, 0.65)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(125, 179, 224, 0.32)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // North pointer (highlighted)
    ctx.beginPath();
    ctx.moveTo(0, -r + 3);
    ctx.lineTo(3.5, 0);
    ctx.lineTo(-3.5, 0);
    ctx.closePath();
    ctx.fillStyle = '#fb7185';
    ctx.fill();

    // South pointer
    ctx.beginPath();
    ctx.moveTo(0, r - 3);
    ctx.lineTo(3.5, 0);
    ctx.lineTo(-3.5, 0);
    ctx.closePath();
    ctx.fillStyle = 'rgba(148, 163, 184, 0.55)';
    ctx.fill();

    // E/W ticks
    ctx.beginPath();
    ctx.moveTo(-r + 4, 0);
    ctx.lineTo(-4, 0);
    ctx.moveTo(4, 0);
    ctx.lineTo(r - 4, 0);
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
    ctx.stroke();

    ctx.font = '700 9px "JetBrains Mono", monospace';
    ctx.fillStyle = '#e2e8f0';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', 0, -r - 7);

    ctx.restore();
  }

  _drawStreamlines(ctx, windField, islandMap) {
    ctx.lineCap = 'round';
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      const life = p.age / p.maxAge;
      const fade = Math.sin(life * Math.PI);
      if (fade <= 0.02) continue;

      const w = windField.sample(p.x, p.y);
      const overLand = islandMap.getElevation(p.x, p.y) > 0;
      const alpha = fade * (overLand ? 0.16 : 0.48);

      const s0 = this.worldToScreen(p.px, p.py);
      const s1 = this.worldToScreen(p.x, p.y);
      // Extend tail slightly along velocity so streamlines look silky
      const dx = s1.x - s0.x;
      const dy = s1.y - s0.y;
      const tailX = s1.x - dx * 3.4;
      const tailY = s1.y - dy * 3.4;

      ctx.strokeStyle = windSpeedColor(w.speed, alpha);
      ctx.lineWidth = 1.1 + Math.min(1.1, w.speed / 20);
      ctx.beginPath();
      ctx.moveTo(tailX, tailY);
      ctx.lineTo(s1.x, s1.y);
      ctx.stroke();
    }
  }

  _drawWindArrows(ctx, windField, islandMap) {
    const stepNm = 6;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let wy = stepNm * 0.5; wy < this.worldHeight; wy += stepNm) {
      for (let wx = stepNm * 0.5; wx < this.worldWidth; wx += stepNm) {
        const overLand = islandMap.getElevation(wx, wy) > 0.01;
        const w = windField.sample(wx, wy);
        const s = this.worldToScreen(wx, wy);
        const angle = Math.atan2(w.wy, w.wx);
        const len = Math.max(7, Math.min(22, (w.speed / 22) * 20)) * (this.scale / 8.5);
        const clampedLen = Math.max(6, Math.min(22, len));

        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const x0 = s.x - cos * clampedLen * 0.5;
        const y0 = s.y - sin * clampedLen * 0.5;
        const x1 = s.x + cos * clampedLen * 0.5;
        const y1 = s.y + sin * clampedLen * 0.5;

        ctx.strokeStyle = windSpeedColor(w.speed, overLand ? 0.14 : 0.52);
        ctx.lineWidth = overLand ? 1.0 : 1.35;

        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        // Arrowhead
        const headLen = Math.min(5.5, clampedLen * 0.36);
        const a1 = angle + 2.55;
        const a2 = angle - 2.55;
        ctx.moveTo(x1 + Math.cos(a1) * headLen, y1 + Math.sin(a1) * headLen);
        ctx.lineTo(x1, y1);
        ctx.lineTo(x1 + Math.cos(a2) * headLen, y1 + Math.sin(a2) * headLen);
        ctx.stroke();
      }
    }
  }

  _drawDirectPath(ctx, points) {
    if (points.length < 2) return;
    ctx.save();
    ctx.beginPath();
    const p0 = this.worldToScreen(points[0].x, points[0].y);
    ctx.moveTo(p0.x, p0.y);
    for (let i = 1; i < points.length; i++) {
      const p = this.worldToScreen(points[i].x, points[i].y);
      ctx.lineTo(p.x, p.y);
    }
    ctx.setLineDash([6, 6]);
    ctx.strokeStyle = 'rgba(203, 213, 225, 0.45)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  }

  _drawOptimalRoute(ctx, route, timeMs) {
    const pts = route.waypoints;
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    // Outer glow
    ctx.beginPath();
    const s0 = this.worldToScreen(pts[0].x, pts[0].y);
    ctx.moveTo(s0.x, s0.y);
    for (let i = 1; i < pts.length; i++) {
      const s = this.worldToScreen(pts[i].x, pts[i].y);
      ctx.lineTo(s.x, s.y);
    }
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.26)';
    ctx.lineWidth = 9;
    ctx.stroke();

    // Main luminous route stroke
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 3.2;
    ctx.stroke();

    // Subtle animated energy dashes flowing from start -> destination
    ctx.setLineDash([7, 16]);
    ctx.lineDashOffset = -(timeMs * 0.025);
    ctx.strokeStyle = 'rgba(255, 251, 235, 0.72)';
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.setLineDash([]);

    // Draw directional chevrons along the route
    let accum = 0;
    const chevronSpacing = 54;
    for (let i = 1; i < pts.length; i++) {
      const a = this.worldToScreen(pts[i - 1].x, pts[i - 1].y);
      const b = this.worldToScreen(pts[i].x, pts[i].y);
      const segLen = Math.hypot(b.x - a.x, b.y - a.y);
      accum += segLen;
      if (accum >= chevronSpacing) {
        accum = 0;
        const mx = 0.5 * (a.x + b.x);
        const my = 0.5 * (a.y + b.y);
        const ang = Math.atan2(b.y - a.y, b.x - a.x);
        ctx.save();
        ctx.translate(mx, my);
        ctx.rotate(ang);
        ctx.beginPath();
        ctx.moveTo(-4, -3.5);
        ctx.lineTo(2, 0);
        ctx.lineTo(-4, 3.5);
        ctx.strokeStyle = '#fef3c7';
        ctx.lineWidth = 1.8;
        ctx.stroke();
        ctx.restore();
      }
    }

    // Draw tack & gybe maneuver dots
    for (const m of route.maneuvers) {
      const p = this.worldToScreen(m.x, m.y);
      ctx.beginPath();
      ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = m.type === 'tack' ? '#ffffff' : '#fde047';
      ctx.fill();
      ctx.strokeStyle = m.type === 'tack' ? '#f59e0b' : '#0ea5e9';
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    ctx.restore();
  }

  _drawBeacon(ctx, worldPt, color, label, timeMs, active) {
    const p = this.worldToScreen(worldPt.x, worldPt.y);
    const pulse = (Math.sin(timeMs * 0.004) + 1) * 0.5;

    ctx.save();
    // Pulsing halo
    ctx.beginPath();
    ctx.arc(p.x, p.y, (active ? 16 : 12) + pulse * 6, 0, Math.PI * 2);
    ctx.strokeStyle = color;
    ctx.globalAlpha = active ? 0.55 : 0.28 * (1 - pulse * 0.4);
    ctx.lineWidth = active ? 2.2 : 1.5;
    ctx.stroke();
    ctx.globalAlpha = 1;

    // Beacon core
    ctx.beginPath();
    ctx.arc(p.x, p.y, active ? 8.5 : 7, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = '#06101c';
    ctx.lineWidth = 2.2;
    ctx.stroke();

    // Inner bright dot
    ctx.beginPath();
    ctx.arc(p.x, p.y, 2.5, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();

    // Label tag above beacon
    ctx.font = '700 10px "JetBrains Mono", monospace';
    const textW = ctx.measureText(label).width;
    const tagW = textW + 10;
    const tagH = 16;
    const tx = p.x - tagW * 0.5;
    const ty = p.y - 28;

    ctx.fillStyle = 'rgba(6, 16, 28, 0.88)';
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(tx, ty, tagW, tagH, 4);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, p.x, ty + tagH * 0.5 + 0.5);

    ctx.restore();
  }

  /**
   * Draw an animated top-down sailboat with realistic hull, wake, and wind-trimmed mainsail.
   */
  _drawSailboat(ctx, ship, windField) {
    const p = this.worldToScreen(ship.x, ship.y);
    const w = windField.sample(ship.x, ship.y);

    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(ship.headingRad);

    // Subtle V-wake behind stern
    if (ship.boatSpeed > 1) {
      const wakeLen = 14 + Math.min(20, ship.boatSpeed * 1.1);
      const grad = ctx.createLinearGradient(-8, 0, -8 - wakeLen, 0);
      grad.addColorStop(0, 'rgba(186, 230, 253, 0.55)');
      grad.addColorStop(1, 'rgba(186, 230, 253, 0)');
      ctx.strokeStyle = grad;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(-7, -2);
      ctx.lineTo(-8 - wakeLen, -6.5);
      ctx.moveTo(-7, 2);
      ctx.lineTo(-8 - wakeLen, 6.5);
      ctx.stroke();
    }

    // Hull shadow / glow
    ctx.shadowColor = 'rgba(56, 189, 248, 0.6)';
    ctx.shadowBlur = 10;

    // Sleek yacht hull pointing along +x
    ctx.beginPath();
    ctx.moveTo(13, 0); // Bow
    ctx.quadraticCurveTo(5, -5.2, -9, -4.2);
    ctx.lineTo(-10, 4.2);
    ctx.quadraticCurveTo(5, 5.2, 13, 0);
    ctx.closePath();
    ctx.fillStyle = '#f8fafc';
    ctx.fill();
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = '#0f172a';
    ctx.stroke();

    ctx.shadowBlur = 0;

    // Teak deck cockpit accent
    ctx.beginPath();
    ctx.roundRect(-7.5, -2.1, 7, 4.2, 1.5);
    ctx.fillStyle = '#cbd5e1';
    ctx.fill();

    // Physically trimmed mainsail: boom swings out to leeward side based on TWA & tack
    // tack === 1 (Starboard tack: wind from right/+y in local frame => boom goes left/-y)
    // tack === 0 (Port tack: wind from left/-y in local frame => boom goes right/+y)
    const leewardSign = ship.tack === 1 ? -1 : 1;
    const easeFactor = Math.max(0.15, Math.min(1, (ship.twaDeg - 30) / 145));
    const boomAngle = leewardSign * (0.22 + easeFactor * 1.15); // radians away from centerline

    const mastX = 2.5;
    const boomLen = 11.5;
    const bx = mastX - Math.cos(boomAngle) * boomLen;
    const by = Math.sin(boomAngle) * boomLen;
    const camberX = (mastX + bx) * 0.5 - Math.sin(boomAngle) * leewardSign * 2.4;
    const camberY = (by) * 0.5 + Math.cos(boomAngle) * leewardSign * 2.4;

    ctx.beginPath();
    ctx.moveTo(mastX, 0);
    ctx.quadraticCurveTo(camberX, camberY, bx, by);
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2.4;
    ctx.lineCap = 'round';
    ctx.stroke();

    // Mast pin
    ctx.beginPath();
    ctx.arc(mastX, 0, 1.7, 0, Math.PI * 2);
    ctx.fillStyle = '#0f172a';
    ctx.fill();

    ctx.restore();

    // Small apparent wind indicator floating slightly offset from ship
    if (w.speed > 0.5) {
      const wa = Math.atan2(w.wy, w.wx);
      ctx.save();
      ctx.translate(p.x, p.y - 22);
      ctx.rotate(wa);
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.75)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(-6, 0);
      ctx.lineTo(6, 0);
      ctx.lineTo(2.5, -3);
      ctx.moveTo(6, 0);
      ctx.lineTo(2.5, 3);
      ctx.stroke();
      ctx.restore();
    }
  }
}
