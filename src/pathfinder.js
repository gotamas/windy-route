/**
 * Minimum-Time Sailing Path Planner in a 2D Wind Vector Field with Obstacles.
 *
 * Uses a 32-direction angular stencil (coprime integer offsets up to radius 3)
 * and augments graph states with sailing tack (Port / Starboard) so tacking
 * and gybing penalties produce realistic macroscopic maneuvers without chatter.
 */

import {
  computeWindRelation,
  getBoatSpeed,
  getMaxPossibleSpeed,
  getPointOfSail,
} from './polar.js';

function gcd(a, b) {
  a = Math.abs(a);
  b = Math.abs(b);
  while (b !== 0) {
    const t = b;
    b = a % b;
    a = t;
  }
  return a;
}

/**
 * Build a 32-direction coprime neighbor stencil (radius <= 3).
 * Gives ~11.25 degree average angular resolution for smooth tacking & reaching.
 */
function buildDirections(maxRadius, cellW, cellH) {
  const dirs = [];
  for (let dy = -maxRadius; dy <= maxRadius; dy++) {
    for (let dx = -maxRadius; dx <= maxRadius; dx++) {
      if (dx === 0 && dy === 0) continue;
      if (gcd(dx, dy) !== 1) continue;
      const wx = dx * cellW;
      const wy = dy * cellH;
      const dist = Math.hypot(wx, wy);
      dirs.push({
        dx,
        dy,
        hx: wx / dist,
        hy: wy / dist,
        dist,
        steps: Math.max(Math.abs(dx), Math.abs(dy)),
      });
    }
  }
  return dirs;
}

/**
 * Compact typed-array binary min-heap for fast A* / Dijkstra.
 */
class MinHeap {
  constructor(capacity) {
    this.nodes = new Int32Array(capacity);
    this.priorities = new Float32Array(capacity);
    this.size = 0;
  }

  push(node, priority) {
    let i = this.size++;
    if (i >= this.nodes.length) {
      const nextCap = this.nodes.length * 2;
      const newNodes = new Int32Array(nextCap);
      const newPrio = new Float32Array(nextCap);
      newNodes.set(this.nodes);
      newPrio.set(this.priorities);
      this.nodes = newNodes;
      this.priorities = newPrio;
    }
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.priorities[parent] <= priority) break;
      this.nodes[i] = this.nodes[parent];
      this.priorities[i] = this.priorities[parent];
      i = parent;
    }
    this.nodes[i] = node;
    this.priorities[i] = priority;
  }

  pop() {
    const top = this.nodes[0];
    const lastIdx = --this.size;
    if (lastIdx > 0) {
      const lastNode = this.nodes[lastIdx];
      const lastPrio = this.priorities[lastIdx];
      let i = 0;
      const half = lastIdx >> 1;
      while (i < half) {
        let child = (i << 1) + 1;
        const right = child + 1;
        if (right < lastIdx && this.priorities[right] < this.priorities[child]) {
          child = right;
        }
        if (lastPrio <= this.priorities[child]) break;
        this.nodes[i] = this.nodes[child];
        this.priorities[i] = this.priorities[child];
        i = child;
      }
      this.nodes[i] = lastNode;
      this.priorities[i] = lastPrio;
    }
    return top;
  }
}

export class SailingPathfinder {
  constructor(worldWidth, worldHeight, cols = 84, rows = 56) {
    this.worldWidth = worldWidth;
    this.worldHeight = worldHeight;
    this.cols = cols;
    this.rows = rows;
    this.cellW = worldWidth / cols;
    this.cellH = worldHeight / rows;
    this.cellCount = cols * rows;

    this.sailDirs = buildDirections(3, this.cellW, this.cellH);
    this.geoDirs = buildDirections(2, this.cellW, this.cellH);

    // Precomputed grid caches for the active world
    this.water = new Uint8Array(this.cellCount);
    this.windX = new Float32Array(this.cellCount);
    this.windY = new Float32Array(this.cellCount);
    this.maxWindSpeed = 15;
    this.islandMap = null;
    this.windField = null;
  }

  /**
   * Cache terrain navigability and wind vectors onto the routing grid.
   */
  bindWorld(windField, islandMap) {
    this.windField = windField;
    this.islandMap = islandMap;
    this.maxWindSpeed = windField.maxSpeed;

    for (let iy = 0; iy < this.rows; iy++) {
      const wy = (iy + 0.5) * this.cellH;
      const rowOff = iy * this.cols;
      for (let ix = 0; ix < this.cols; ix++) {
        const wx = (ix + 0.5) * this.cellW;
        const idx = rowOff + ix;
        this.water[idx] = islandMap.isLand(wx, wy, -0.025) ? 0 : 1;
        const w = windField.sample(wx, wy);
        this.windX[idx] = w.wx;
        this.windY[idx] = w.wy;
      }
    }
  }

  worldToGrid(x, y) {
    const ix = Math.max(0, Math.min(this.cols - 1, Math.floor(x / this.cellW)));
    const iy = Math.max(0, Math.min(this.rows - 1, Math.floor(y / this.cellH)));
    return { ix, iy, idx: iy * this.cols + ix };
  }

  gridToWorld(ix, iy) {
    return {
      x: (ix + 0.5) * this.cellW,
      y: (iy + 0.5) * this.cellH,
    };
  }

  _findNearestWaterCell(x, y) {
    const start = this.worldToGrid(x, y);
    if (this.water[start.idx]) return start;
    for (let r = 1; r < 18; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
          const nx = start.ix + dx;
          const ny = start.iy + dy;
          if (nx >= 0 && nx < this.cols && ny >= 0 && ny < this.rows) {
            const idx = ny * this.cols + nx;
            if (this.water[idx]) return { ix: nx, iy: ny, idx };
          }
        }
      }
    }
    return start;
  }

  _isEdgeClear(ix0, iy0, ix1, iy1, steps) {
    if (steps <= 1) return true;
    const x0 = (ix0 + 0.5) * this.cellW;
    const y0 = (iy0 + 0.5) * this.cellH;
    const x1 = (ix1 + 0.5) * this.cellW;
    const y1 = (iy1 + 0.5) * this.cellH;
    const samples = steps === 2 ? 2 : 3;
    for (let s = 1; s <= samples; s++) {
      const t = s / (samples + 1);
      if (this.islandMap.isLand(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, -0.02)) {
        return false;
      }
    }
    return true;
  }

  /**
   * Solve the minimum-time sailing route from startPt to endPt.
   * @param {{x:number, y:number}} startPt
   * @param {{x:number, y:number}} endPt
   * @param {object} params - ship polar parameters
   * @param {{fullIsochrones?: boolean}} options
   */
  planRoute(startPt, endPt, params, options = {}) {
    const t0 = performance.now();
    const fullIsochrones = options.fullIsochrones !== false;

    const startCell = this._findNearestWaterCell(startPt.x, startPt.y);
    const goalCell = this._findNearestWaterCell(endPt.x, endPt.y);

    const stateCount = this.cellCount * 2;
    const gScore = new Float32Array(stateCount);
    gScore.fill(Infinity);
    const parent = new Int32Array(stateCount);
    parent.fill(-1);
    const closed = new Uint8Array(stateCount);

    const heap = new MinHeap(stateCount);
    const maxSpeed = getMaxPossibleSpeed(this.maxWindSpeed, params);
    const invMaxSpeed = 1 / maxSpeed;
    const tackPenaltyHours = params.tackPenaltyMin / 60;

    const goalWorldX = (goalCell.ix + 0.5) * this.cellW;
    const goalWorldY = (goalCell.iy + 0.5) * this.cellH;

    // Seed both Port (0) and Starboard (1) tack at start with zero initial penalty
    const s0 = startCell.idx << 1;
    const s1 = s0 | 1;
    const hStart = fullIsochrones
      ? 0
      : Math.hypot((startCell.ix + 0.5) * this.cellW - goalWorldX, (startCell.iy + 0.5) * this.cellH - goalWorldY) *
        invMaxSpeed;

    gScore[s0] = 0;
    gScore[s1] = 0;
    heap.push(s0, hStart);
    heap.push(s1, hStart);

    const cols = this.cols;
    const rows = this.rows;
    const dirs = this.sailDirs;
    const dirCount = dirs.length;
    const water = this.water;
    const windX = this.windX;
    const windY = this.windY;

    let bestGoalState = -1;
    let bestGoalTime = Infinity;

    while (heap.size > 0) {
      const state = heap.pop();
      if (closed[state]) continue;
      closed[state] = 1;

      const curG = gScore[state];
      const cellIdx = state >> 1;
      const curTack = state & 1;

      if (cellIdx === goalCell.idx) {
        if (curG < bestGoalTime) {
          bestGoalTime = curG;
          bestGoalState = state;
        }
        if (!fullIsochrones) {
          break;
        }
      }

      const ix = cellIdx % cols;
      const iy = (cellIdx / cols) | 0;
      const wx0 = windX[cellIdx];
      const wy0 = windY[cellIdx];
      const isStartCell = cellIdx === startCell.idx;

      for (let d = 0; d < dirCount; d++) {
        const dir = dirs[d];
        const nx = ix + dir.dx;
        const ny = iy + dir.dy;
        if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;

        const nIdx = ny * cols + nx;
        if (!water[nIdx]) continue;
        if (dir.steps > 1 && !this._isEdgeClear(ix, iy, nx, ny, dir.steps)) continue;

        // Average wind along edge segment
        const mwx = 0.5 * (wx0 + windX[nIdx]);
        const mwy = 0.5 * (wy0 + windY[nIdx]);

        const { twaRad, windSpeed, tack } = computeWindRelation(dir.hx, dir.hy, mwx, mwy);
        const boatSpeed = getBoatSpeed(twaRad, windSpeed, params);
        if (boatSpeed <= 0) continue; // Inside No-Go Zone

        let nextG = curG + dir.dist / boatSpeed;
        if (!isStartCell && tack !== curTack) {
          nextG += tackPenaltyHours;
        }

        const nextState = (nIdx << 1) | tack;
        if (nextG < gScore[nextState]) {
          gScore[nextState] = nextG;
          parent[nextState] = state;
          let f = nextG;
          if (!fullIsochrones) {
            const dxW = (nx + 0.5) * this.cellW - goalWorldX;
            const dyW = (ny + 0.5) * this.cellH - goalWorldY;
            f += Math.hypot(dxW, dyW) * invMaxSpeed;
          }
          heap.push(nextState, f);
        }
      }
    }

    // Build minimum travel-time scalar field across the sea (for isochrones & cursor ETA)
    const timeGrid = new Float32Array(this.cellCount);
    let maxFiniteTime = 0;
    for (let i = 0; i < this.cellCount; i++) {
      const t = Math.min(gScore[i << 1], gScore[(i << 1) | 1]);
      timeGrid[i] = t;
      if (Number.isFinite(t) && t > maxFiniteTime) {
        maxFiniteTime = t;
      }
    }

    // Also compute shortest geometric obstacle-avoiding path for comparison
    const directResult = this._planGeometricPath(startCell, goalCell, startPt, endPt, params);

    const computeMs = performance.now() - t0;

    if (bestGoalState === -1 || !Number.isFinite(bestGoalTime)) {
      return {
        found: false,
        waypoints: [],
        maneuvers: [],
        totalTimeHours: Infinity,
        totalDistNm: 0,
        avgSpeedKnots: 0,
        tacks: 0,
        gybes: 0,
        computeMs,
        timeGrid,
        maxFiniteTime,
        cols,
        rows,
        direct: directResult,
      };
    }

    // Reconstruct path states
    const rawStates = [];
    let cur = bestGoalState;
    while (cur !== -1) {
      rawStates.push(cur);
      cur = parent[cur];
    }
    rawStates.reverse();

    // Build rich waypoints with live sailing telemetry along each leg
    const waypoints = [];
    const maneuvers = [];
    let totalDistNm = 0;
    let totalTimeHours = 0;
    let tacks = 0;
    let gybes = 0;

    for (let i = 0; i < rawStates.length; i++) {
      const st = rawStates[i];
      const cellIdx = st >> 1;
      const tack = st & 1;
      const ix = cellIdx % cols;
      const iy = (cellIdx / cols) | 0;

      // Use exact user start/end coordinates on endpoints
      let x = (ix + 0.5) * this.cellW;
      let y = (iy + 0.5) * this.cellH;
      if (i === 0) {
        x = startPt.x;
        y = startPt.y;
      } else if (i === rawStates.length - 1) {
        x = endPt.x;
        y = endPt.y;
      }

      if (i === 0) {
        const w = this.windField.sample(x, y);
        waypoints.push({
          x,
          y,
          timeHours: 0,
          distNm: 0,
          boatSpeed: 0,
          windSpeed: w.speed,
          twaDeg: 90,
          headingRad: 0,
          tack,
          pointOfSail: 'Start',
          maneuver: null,
        });
        continue;
      }

      const prev = waypoints[i - 1];
      const dx = x - prev.x;
      const dy = y - prev.y;
      const segDist = Math.hypot(dx, dy);
      const headingRad = Math.atan2(dy, dx);
      const hx = segDist > 1e-6 ? dx / segDist : 1;
      const hy = segDist > 1e-6 ? dy / segDist : 0;

      const mx = 0.5 * (prev.x + x);
      const my = 0.5 * (prev.y + y);
      const w = this.windField.sample(mx, my);
      const rel = computeWindRelation(hx, hy, w.wx, w.wy);
      const twaDeg = (rel.twaRad * 180) / Math.PI;
      const boatSpeed = Math.max(0.35, getBoatSpeed(rel.twaRad, w.speed, params));
      const posName = getPointOfSail(twaDeg, params.noGoAngle);

      let maneuver = null;
      if (i >= 2 && rel.tack !== prev.tack) {
        const avgTwa = 0.5 * (twaDeg + prev.twaDeg);
        if (avgTwa < 105) {
          maneuver = 'tack';
          tacks++;
        } else {
          maneuver = 'gybe';
          gybes++;
        }
        maneuvers.push({
          x: prev.x,
          y: prev.y,
          type: maneuver,
          timeHours: totalTimeHours,
        });
        totalTimeHours += tackPenaltyHours;
      }

      totalDistNm += segDist;
      totalTimeHours += segDist / boatSpeed;

      // Update start waypoint initial heading/speed for smooth animation start
      if (i === 1) {
        prev.headingRad = headingRad;
        prev.boatSpeed = boatSpeed;
        prev.twaDeg = twaDeg;
        prev.tack = rel.tack;
        prev.pointOfSail = posName;
      }

      waypoints.push({
        x,
        y,
        timeHours: totalTimeHours,
        distNm: totalDistNm,
        boatSpeed,
        windSpeed: w.speed,
        twaDeg,
        headingRad,
        tack: rel.tack,
        pointOfSail: posName,
        maneuver,
      });
    }

    const avgSpeedKnots = totalTimeHours > 1e-5 ? totalDistNm / totalTimeHours : 0;

    return {
      found: true,
      waypoints,
      maneuvers,
      totalTimeHours,
      totalDistNm,
      avgSpeedKnots,
      tacks,
      gybes,
      computeMs,
      timeGrid,
      maxFiniteTime,
      cols,
      rows,
      direct: directResult,
    };
  }

  /**
   * Shortest geometric (Euclidean, wind-blind) obstacle-avoiding path for comparison.
   */
  _planGeometricPath(startCell, goalCell, startPt, endPt, params) {
    const n = this.cellCount;
    const gScore = new Float32Array(n);
    gScore.fill(Infinity);
    const parent = new Int32Array(n);
    parent.fill(-1);
    const closed = new Uint8Array(n);
    const heap = new MinHeap(n);

    const cols = this.cols;
    const rows = this.rows;
    const dirs = this.geoDirs;
    const dirCount = dirs.length;
    const water = this.water;
    const goalX = (goalCell.ix + 0.5) * this.cellW;
    const goalY = (goalCell.iy + 0.5) * this.cellH;

    gScore[startCell.idx] = 0;
    heap.push(
      startCell.idx,
      Math.hypot((startCell.ix + 0.5) * this.cellW - goalX, (startCell.iy + 0.5) * this.cellH - goalY)
    );

    let reached = false;
    while (heap.size > 0) {
      const idx = heap.pop();
      if (closed[idx]) continue;
      closed[idx] = 1;
      if (idx === goalCell.idx) {
        reached = true;
        break;
      }
      const ix = idx % cols;
      const iy = (idx / cols) | 0;
      const curG = gScore[idx];

      for (let d = 0; d < dirCount; d++) {
        const dir = dirs[d];
        const nx = ix + dir.dx;
        const ny = iy + dir.dy;
        if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;
        const nIdx = ny * cols + nx;
        if (!water[nIdx]) continue;
        if (dir.steps > 1 && !this._isEdgeClear(ix, iy, nx, ny, dir.steps)) continue;

        const nextG = curG + dir.dist;
        if (nextG < gScore[nIdx]) {
          gScore[nIdx] = nextG;
          parent[nIdx] = idx;
          const h = Math.hypot((nx + 0.5) * this.cellW - goalX, (ny + 0.5) * this.cellH - goalY);
          heap.push(nIdx, nextG + h);
        }
      }
    }

    if (!reached) {
      return { found: false, points: [], distNm: 0, timeHours: Infinity, blockedByHeadwind: false };
    }

    const indices = [];
    let cur = goalCell.idx;
    while (cur !== -1) {
      indices.push(cur);
      cur = parent[cur];
    }
    indices.reverse();

    const points = indices.map((idx, i) => {
      if (i === 0) return { x: startPt.x, y: startPt.y };
      if (i === indices.length - 1) return { x: endPt.x, y: endPt.y };
      const ix = idx % cols;
      const iy = (idx / cols) | 0;
      return { x: (ix + 0.5) * this.cellW, y: (iy + 0.5) * this.cellH };
    });

    // Evaluate sailing feasibility along the geometric shortest path
    let distNm = 0;
    let timeHours = 0;
    let blockedByHeadwind = false;
    let prevTack = -1;
    const tackPenaltyHours = params.tackPenaltyMin / 60;

    for (let i = 1; i < points.length; i++) {
      const dx = points[i].x - points[i - 1].x;
      const dy = points[i].y - points[i - 1].y;
      const segDist = Math.hypot(dx, dy);
      if (segDist < 1e-6) continue;
      distNm += segDist;

      const mx = 0.5 * (points[i].x + points[i - 1].x);
      const my = 0.5 * (points[i].y + points[i - 1].y);
      const w = this.windField.sample(mx, my);
      const rel = computeWindRelation(dx / segDist, dy / segDist, w.wx, w.wy);
      const spd = getBoatSpeed(rel.twaRad, w.speed, params);
      if (spd <= 0) {
        blockedByHeadwind = true;
      } else {
        if (prevTack !== -1 && rel.tack !== prevTack) {
          timeHours += tackPenaltyHours;
        }
        prevTack = rel.tack;
        timeHours += segDist / spd;
      }
    }

    return {
      found: true,
      points,
      distNm,
      timeHours: blockedByHeadwind ? Infinity : timeHours,
      blockedByHeadwind,
    };
  }
}
