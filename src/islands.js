/**
 * Procedural Archipelago / Island Heightfield generator.
 * Produces organic islands with bays, straits, bathymetry shoals, and elevation contours.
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

class TerrainNoise {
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

  fbm(x, y) {
    return (
      this.sample(x, y) * 0.58 +
      this.sample(x * 2.13 + 11.4, y * 2.13 - 7.1) * 0.28 +
      this.sample(x * 4.27 - 3.9, y * 4.27 + 19.2) * 0.14
    );
  }
}

export class IslandMap {
  /**
   * @param {number} worldWidth - width in nautical miles
   * @param {number} worldHeight - height in nautical miles
   * @param {number} seed - RNG seed
   * @param {number} density - 0 (open ocean) to 10 (dense archipelago)
   */
  constructor(worldWidth, worldHeight, seed = Date.now(), density = 5) {
    this.width = worldWidth;
    this.height = worldHeight;
    this.seed = seed;
    this.density = density;

    const rand = mulberry32(seed ^ 0x517cc1b7);
    this.noise = new TerrainNoise(seed ^ 0x27d4eb2d);

    // Create organic island clusters (elliptical Gaussian peaks deformed by noise)
    this.blobs = [];
    const islandCount = density === 0 ? 0 : Math.round(2 + density * 1.15);

    for (let i = 0; i < islandCount; i++) {
      // Keep borders mostly navigable so ships aren't trapped in tiny pockets
      const cx = worldWidth * (0.1 + rand() * 0.8);
      const cy = worldHeight * (0.1 + rand() * 0.8);
      const baseRadius = 3.8 + rand() * (4.5 + density * 0.32);
      const aspect = 0.55 + rand() * 0.9;
      const angle = rand() * Math.PI;
      const height = 0.72 + rand() * 0.55;

      this.blobs.push({
        cx,
        cy,
        rx: baseRadius * aspect,
        ry: baseRadius / aspect,
        cos: Math.cos(angle),
        sin: Math.sin(angle),
        height,
      });

      // Occasionally add a secondary satellite lobe to form curved peninsulas & coves
      if (rand() < 0.65) {
        const offsetAng = rand() * Math.PI * 2;
        const offsetDist = baseRadius * (0.55 + rand() * 0.65);
        this.blobs.push({
          cx: cx + Math.cos(offsetAng) * offsetDist,
          cy: cy + Math.sin(offsetAng) * offsetDist,
          rx: baseRadius * (0.45 + rand() * 0.35),
          ry: baseRadius * (0.45 + rand() * 0.35),
          cos: 1,
          sin: 0,
          height: height * (0.65 + rand() * 0.35),
        });
      }
    }

    // Bake a high-resolution elevation grid for fast collision checks and smooth rendering
    this.gridW = 240;
    this.gridH = 160;
    this.elevation = new Float32Array(this.gridW * this.gridH);
    this._bakeElevation();
  }

  _computeRawElevation(x, y) {
    if (this.blobs.length === 0) return -1.0;

    // Slight domain warp for natural ragged coastlines
    const warpX = this.noise.fbm(x * 0.085, y * 0.085) * 2.6;
    const warpY = this.noise.fbm(x * 0.085 + 23.1, y * 0.085 - 14.7) * 2.6;
    const wx = x + warpX;
    const wy = y + warpY;

    let maxPeak = 0;
    for (let i = 0; i < this.blobs.length; i++) {
      const b = this.blobs[i];
      const dx = wx - b.cx;
      const dy = wy - b.cy;
      const lx = dx * b.cos + dy * b.sin;
      const ly = -dx * b.sin + dy * b.cos;
      const d2 = (lx * lx) / (b.rx * b.rx) + (ly * ly) / (b.ry * b.ry);
      if (d2 < 6.0) {
        const val = b.height * Math.exp(-d2 * 1.15);
        // Smooth union so nearby lobes merge naturally into coves
        maxPeak = Math.max(maxPeak, val) + Math.min(maxPeak, val) * 0.35;
      }
    }

    // Fine coastal detail
    const detail = this.noise.fbm(x * 0.16 - 5.1, y * 0.16 + 9.8) * 0.14;
    // Sea level sits at 0.0 (peaks > 0 are land, < 0 are ocean bathymetry)
    return maxPeak + detail - 0.42;
  }

  _bakeElevation() {
    for (let iy = 0; iy < this.gridH; iy++) {
      const y = ((iy + 0.5) / this.gridH) * this.height;
      const rowOffset = iy * this.gridW;
      for (let ix = 0; ix < this.gridW; ix++) {
        const x = ((ix + 0.5) / this.gridW) * this.width;
        this.elevation[rowOffset + ix] = this._computeRawElevation(x, y);
      }
    }
  }

  /**
   * Bilinearly sample baked elevation at world coordinate (x, y).
   * > 0 is land; <= 0 is navigable water.
   */
  getElevation(x, y) {
    const gx = (x / this.width) * this.gridW - 0.5;
    const gy = (y / this.height) * this.gridH - 0.5;
    const x0 = Math.max(0, Math.min(this.gridW - 1, Math.floor(gx)));
    const y0 = Math.max(0, Math.min(this.gridH - 1, Math.floor(gy)));
    const x1 = Math.min(this.gridW - 1, x0 + 1);
    const y1 = Math.min(this.gridH - 1, y0 + 1);
    const tx = Math.max(0, Math.min(1, gx - x0));
    const ty = Math.max(0, Math.min(1, gy - y0));

    const v00 = this.elevation[y0 * this.gridW + x0];
    const v10 = this.elevation[y0 * this.gridW + x1];
    const v01 = this.elevation[y1 * this.gridW + x0];
    const v11 = this.elevation[y1 * this.gridW + x1];

    const a = v00 + (v10 - v00) * tx;
    const b = v01 + (v11 - v01) * tx;
    return a + (b - a) * ty;
  }

  /**
   * Returns true if world coordinate (x, y) is land (or within safety margin of shore).
   */
  isLand(x, y, margin = -0.015) {
    if (x < 0.5 || x > this.width - 0.5 || y < 0.5 || y > this.height - 0.5) {
      return true;
    }
    return this.getElevation(x, y) > margin;
  }

  /**
   * Check whether a straight segment from (x0, y0) to (x1, y1) stays in open water.
   */
  isSegmentClear(x0, y0, x1, y1, samples = 4) {
    for (let i = 1; i <= samples; i++) {
      const t = i / (samples + 1);
      if (this.isLand(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t)) {
        return false;
      }
    }
    return true;
  }

  /**
   * Find the nearest navigable open-water point to (x, y) via expanding spiral search.
   */
  findNearestWater(x, y, minDepth = -0.06) {
    const cx = Math.max(2, Math.min(this.width - 2, x));
    const cy = Math.max(2, Math.min(this.height - 2, y));
    if (this.getElevation(cx, cy) <= minDepth) {
      return { x: cx, y: cy };
    }
    for (let r = 1; r <= 40; r += 1) {
      const steps = Math.max(12, Math.round(r * 6));
      for (let i = 0; i < steps; i++) {
        const ang = (i / steps) * Math.PI * 2;
        const px = cx + Math.cos(ang) * r;
        const py = cy + Math.sin(ang) * r;
        if (px >= 2 && px <= this.width - 2 && py >= 2 && py <= this.height - 2) {
          if (this.getElevation(px, py) <= minDepth) {
            return { x: px, y: py };
          }
        }
      }
    }
    return { x: 4, y: 4 };
  }
}
