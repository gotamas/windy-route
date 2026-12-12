/**
 * Procedural 2D Wind Vector Field generator.
 * Combines a synoptic prevailing wind, rotational pressure systems (cyclones/anticyclones),
 * and smooth 2D gradient noise so routes naturally exhibit tacking, wind-lane seeking,
 * and doldrum avoidance.
 */

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class ValueNoise2D {
  constructor(seed) {
    const rand = mulberry32(seed);
    this.perm = new Uint8Array(512);
    this.vals = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      this.vals[i] = rand() * 2 - 1;
      this.perm[i] = i;
    }
    for (let i = 255; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const tmp = this.perm[i];
      this.perm[i] = this.perm[j];
      this.perm[j] = tmp;
    }
    for (let i = 0; i < 256; i++) {
      this.perm[i + 256] = this.perm[i];
    }
  }

  sample(x, y) {
    const xi = Math.floor(x) & 255;
    const yi = Math.floor(y) & 255;
    const xf = x - Math.floor(x);
    const yf = y - Math.floor(y);
    const u = xf * xf * (3 - 2 * xf);
    const v = yf * yf * (3 - 2 * yf);

    const aa = this.perm[this.perm[xi] + yi];
    const ab = this.perm[this.perm[xi] + ((yi + 1) & 255)];
    const ba = this.perm[this.perm[(xi + 1) & 255] + yi];
    const bb = this.perm[this.perm[(xi + 1) & 255] + ((yi + 1) & 255)];

    const x1 = this.vals[aa] + (this.vals[ba] - this.vals[aa]) * u;
    const x2 = this.vals[ab] + (this.vals[bb] - this.vals[ab]) * u;
    return x1 + (x2 - x1) * v;
  }

  fbm(x, y, octaves = 3) {
    let total = 0;
    let amp = 1;
    let freq = 1;
    let norm = 0;
    for (let i = 0; i < octaves; i++) {
      total += this.sample(x * freq, y * freq) * amp;
      norm += amp;
      amp *= 0.5;
      freq *= 2.05;
    }
    return total / norm;
  }
}

export class WindField {
  constructor(worldWidth, worldHeight, seed = Date.now(), chaosLevel = 5) {
    this.width = worldWidth;
    this.height = worldHeight;
    this.seed = seed;
    this.chaosLevel = chaosLevel;

    const rand = mulberry32(seed);
    this.noiseU = new ValueNoise2D(seed ^ 0x9e3779b9);
    this.noiseV = new ValueNoise2D(seed ^ 0x85ebca6b);
    this.noiseSpeed = new ValueNoise2D(seed ^ 0xc2b2ae35);

    // Prevailing synoptic trade wind
    const baseAngle = rand() * Math.PI * 2;
    const baseSpeed = 8 + rand() * 8; // 8 - 16 kn
    this.baseWx = Math.cos(baseAngle) * baseSpeed;
    this.baseWy = Math.sin(baseAngle) * baseSpeed;

    // Pressure systems (cyclones / anticyclones)
    const vortexCount = Math.max(1, Math.round(1 + chaosLevel * 0.45));
    this.vortices = [];
    for (let i = 0; i < vortexCount; i++) {
      this.vortices.push({
        x: worldWidth * (0.12 + rand() * 0.76),
        y: worldHeight * (0.12 + rand() * 0.76),
        radius: Math.min(worldWidth, worldHeight) * (0.18 + rand() * 0.24),
        strength: (rand() < 0.5 ? -1 : 1) * (5 + rand() * 8) * (0.65 + chaosLevel * 0.08),
        inflow: (rand() - 0.5) * 0.22,
      });
    }

    // Doldrum / calm pockets or jet corridors
    this.noiseStrength = 2.5 + chaosLevel * 1.1;
    this.noiseScale = 0.022 + chaosLevel * 0.0022;

    // Precompute a fast lookup table for pathfinding & max wind speed estimation
    this.maxSpeed = 10;
    this.minSpeed = 10;
    this._scanStats();
  }

  _scanStats() {
    let maxS = 0;
    let minS = Infinity;
    const cols = 48;
    const rows = 32;
    for (let r = 0; r <= rows; r++) {
      const y = (r / rows) * this.height;
      for (let c = 0; c <= cols; c++) {
        const x = (c / cols) * this.width;
        const { speed } = this.sample(x, y);
        if (speed > maxS) maxS = speed;
        if (speed < minS) minS = speed;
      }
    }
    this.maxSpeed = Math.max(6, maxS);
    this.minSpeed = minS;
  }

  /**
   * Sample wind vector (wx, wy) in knots at world coordinate (x, y).
   * Vector points in the direction the wind is blowing TOWARDS.
   */
  sample(x, y) {
    let wx = this.baseWx;
    let wy = this.baseWy;

    // Add rotational pressure systems
    for (let i = 0; i < this.vortices.length; i++) {
      const v = this.vortices[i];
      const dx = x - v.x;
      const dy = y - v.y;
      const r2 = dx * dx + dy * dy;
      const rad2 = v.radius * v.radius;
      const dist = Math.sqrt(r2) + 1e-4;
      // Smooth Rankine-like profile: zero at eye, peaks near radius*0.7, decays smoothly
      const falloff = Math.exp(-r2 / (2 * rad2));
      const coreRamp = Math.min(1, dist / (v.radius * 0.45));
      const mag = v.strength * falloff * coreRamp;
      const tx = -dy / dist;
      const ty = dx / dist;
      const rx = dx / dist;
      const ry = dy / dist;
      wx += (tx + rx * v.inflow) * mag;
      wy += (ty + ry * v.inflow) * mag;
    }

    // Add multi-octave smooth turbulence
    const nx = x * this.noiseScale;
    const ny = y * this.noiseScale;
    wx += this.noiseU.fbm(nx, ny, 3) * this.noiseStrength;
    wy += this.noiseV.fbm(nx + 31.7, ny + 17.3, 3) * this.noiseStrength;

    // Modulate gently to create high-wind corridors & light-air patches
    const speedMod = 0.85 + 0.35 * this.noiseSpeed.fbm(nx * 0.8 + 5.2, ny * 0.8 - 9.4, 2);
    wx *= speedMod;
    wy *= speedMod;

    // Clamp extreme gusts for realism (1.5 kn .. 28 kn)
    let speed = Math.hypot(wx, wy);
    if (speed > 28) {
      const s = 28 / speed;
      wx *= s;
      wy *= s;
      speed = 28;
    } else if (speed < 1.2 && speed > 1e-5) {
      const s = 1.2 / speed;
      wx *= s;
      wy *= s;
      speed = 1.2;
    }

    return { wx, wy, speed };
  }
}
