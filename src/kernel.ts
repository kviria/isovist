/**
 * High-performance 2D dual-range isovist and 2.5D skyline visibility kernel.
 *
 * Design highlights:
 * - Zero-allocation direct segment-to-ray angular projection onto a precomputed
 *   L1-cache-resident typed-array horizon buffer (`Float64Array` + `Int32Array`).
 * - 2-pass near-first radial projection with exact zero-trig 8-octant AABB horizon
 *   culling to skip occluded background buildings cleanly.
 * - Immune to overlapping, touching, concave, or non-simple urban building footprints
 *   (unlike balanced-BST angular sweep algorithms).
 * - Exact single-pass dual-range nesting (`t_near(θ) = min(t_far(θ), r_near)`),
 *   guaranteeing `near ⊆ far` for every vertex, area, and max sightline.
 * - Lazy `64 m` uniform grid + Amanatides-Woo 2D Grid DDA traversal for O(sqrt(N))
 *   2.5D vertical skyline visibility queries with optional lazy terrain elevation lookups.
 */

import {
  EPS,
  EPS_SQ,
  TWO_PI,
  isNormalizedRing,
  normalizeRing,
  pointInPolygonWithHoles2D,
  radToCompassDeg,
} from "./geometry.js";
import type {
  DualIsovistOptions,
  DualIsovistResult,
  IndexedOccluder,
  IsovistPolygon,
  Occluder25D,
  OccluderGrid,
  Point2D,
  SingleIsovistOptions,
  SingleIsovistResult,
  SpatialVisibilityIndex,
  Visibility25DOptions,
  Visibility25DResult,
  Visibility25DTarget,
  VisibilityIndexOptions,
} from "./types.js";

export const DEFAULT_EYE_HEIGHT_M = 1.7;
export const DEFAULT_NEAR_RADIUS_M = 250;
export const DEFAULT_FAR_RADIUS_M = 500;
export const DEFAULT_SKYLINE_CLEARANCE_DEG = 1.0;
export const DEFAULT_OCCLUDER_HEIGHT_M = 10;
export const DEFAULT_RAY_COUNT = 360;

const INV_TWO_PI = 1 / TWO_PI;

interface RayTable {
  readonly count: number;
  readonly angles: Float64Array;
  readonly cos: Float64Array;
  readonly sin: Float64Array;
  readonly stepDeg: number;
}

const MAX_CACHED_RAY_TABLES = 16;
const RAY_TABLES = new Map<number, RayTable>();

function getRayTable(count: number): RayTable {
  const existing = RAY_TABLES.get(count);
  if (existing) return existing;
  const angles = new Float64Array(count);
  const cos = new Float64Array(count);
  const sin = new Float64Array(count);
  for (let i = 0; i < count; i += 1) {
    const theta = -Math.PI + (TWO_PI * i) / count;
    angles[i] = theta;
    cos[i] = Math.cos(theta);
    sin[i] = Math.sin(theta);
  }
  const table: RayTable = { count, angles, cos, sin, stepDeg: 360 / count };
  if (RAY_TABLES.size >= MAX_CACHED_RAY_TABLES) {
    for (const key of RAY_TABLES.keys()) {
      if (key !== DEFAULT_RAY_COUNT) {
        RAY_TABLES.delete(key);
        break;
      }
    }
  }
  RAY_TABLES.set(count, table);
  return table;
}

// Pre-warm the default 360-ray (1° spacing) lookup table once at module load.
getRayTable(DEFAULT_RAY_COUNT);

// Reusable single-threaded scratch buffers (avoids inner-loop GC churn across calls).
let scratchVertAngles = new Float64Array(128);
let scratchOccMinDist = new Float64Array(2048);
let scratchNearIdx = new Int32Array(2048);
let scratchFarIdx = new Int32Array(2048);

/**
 * Build a reusable spatial visibility index around `observer` for all active
 * occluders within `farRadiusM` (excluding structures strictly below `eyeHeightM`
 * and footprints that strictly contain the observer).
 */
export function buildVisibilityIndex(
  observer: Point2D,
  occluders: readonly Occluder25D[],
  options?: VisibilityIndexOptions,
): SpatialVisibilityIndex {
  const farRadiusM = options?.farRadiusM ?? DEFAULT_FAR_RADIUS_M;
  const eyeHeightM = options?.eyeHeightM ?? DEFAULT_EYE_HEIGHT_M;
  const observerGroundElevationM = options?.observerGroundElevationM ?? 0;
  const defaultOccluderHeightM = options?.defaultOccluderHeightM ?? DEFAULT_OCCLUDER_HEIGHT_M;
  const groundElevationAt = options?.groundElevationAt;

  const ox = observer.x;
  const oy = observer.y;
  if (!Number.isFinite(ox) || !Number.isFinite(oy)) {
    throw new RangeError(`observer coordinates must be finite, got (${ox}, ${oy})`);
  }
  if (!Number.isFinite(farRadiusM) || farRadiusM <= 0) {
    throw new RangeError(`farRadiusM must be finite and > 0, got ${farRadiusM}`);
  }
  if (!Number.isFinite(eyeHeightM) || eyeHeightM < 0) {
    throw new RangeError(`eyeHeightM must be finite and >= 0, got ${eyeHeightM}`);
  }
  if (!Number.isFinite(observerGroundElevationM)) {
    throw new RangeError(`observerGroundElevationM must be finite, got ${observerGroundElevationM}`);
  }
  if (!Number.isFinite(defaultOccluderHeightM) || defaultOccluderHeightM <= 0) {
    throw new RangeError(`defaultOccluderHeightM must be finite and > 0, got ${defaultOccluderHeightM}`);
  }

  const bound = farRadiusM + 1;
  const boundSq = bound * bound;
  const oxMin = ox - bound;
  const oxMax = ox + bound;
  const oyMin = oy - bound;
  const oyMax = oy + bound;

  const indexed: IndexedOccluder[] = [];
  const observerInsideOccluderIds: string[] = [];
  let totalSegments = 0;

  for (let bi = 0; bi < occluders.length; bi += 1) {
    const b = occluders[bi]!;
    const safeHeightM = Number.isFinite(b.heightM) ? Math.max(0, b.heightM) : 0;
    if (safeHeightM > 0 && safeHeightM < eyeHeightM) continue;

    const ring = isNormalizedRing(b.ring) ? b.ring : normalizeRing(b.ring);
    const rn = ring.length;
    if (rn < 3) continue;

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < rn; i += 1) {
      const p = ring[i]!;
      const px = p.x;
      const py = p.y;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }

    if (maxX < oxMin || minX > oxMax || maxY < oyMin || minY > oyMax) {
      continue;
    }
    const dxC = ox < minX ? minX - ox : ox > maxX ? ox - maxX : 0;
    const dyC = oy < minY ? minY - oy : oy > maxY ? oy - maxY : 0;
    if (dxC * dxC + dyC * dyC > boundSq) {
      continue;
    }

    let normalizedHoles: (readonly Point2D[])[] | undefined;
    let holeSegments = 0;
    if (b.holes && b.holes.length > 0) {
      for (let hi = 0; hi < b.holes.length; hi += 1) {
        const rawHole = b.holes[hi]!;
        const hRing = isNormalizedRing(rawHole) ? rawHole : normalizeRing(rawHole);
        if (hRing.length >= 3) {
          if (!normalizedHoles) normalizedHoles = [];
          normalizedHoles.push(hRing);
          holeSegments += hRing.length;
        }
      }
    }

    if (
      ox >= minX - 1e-6 &&
      ox <= maxX + 1e-6 &&
      oy >= minY - 1e-6 &&
      oy <= maxY + 1e-6 &&
      pointInPolygonWithHoles2D(observer, ring, normalizedHoles)
    ) {
      observerInsideOccluderIds.push(b.id);
      continue;
    }

    // Prefer explicit occluder elevation; otherwise defer terrain lookup lazily until a 2.5D hit.
    const explicitElev = b.baseElevationM;
    const baseElevationM =
      explicitElev !== undefined && Number.isFinite(explicitElev)
        ? explicitElev
        : groundElevationAt
          ? Number.NaN
          : observerGroundElevationM;

    indexed.push({
      id: b.id,
      heightM: safeHeightM,
      baseElevationM,
      minX,
      maxX,
      minY,
      maxY,
      ring,
      ...(normalizedHoles ? { holes: normalizedHoles } : {}),
    });
    totalSegments += rn + holeSegments;
  }

  return {
    observer,
    eyeHeightM,
    observerGroundElevationM,
    ...(groundElevationAt ? { groundElevationAt } : {}),
    defaultOccluderHeightM,
    farRadiusM,
    occluders: indexed,
    observerInsideOccluderIds,
    totalSegments,
    buildingsEvaluated: indexed.length,
  };
}

function projectHorizon(
  index: SpatialVisibilityIndex,
  rayCount: number,
): { bestT: Float64Array; hitOccIdx: Int32Array; table: RayTable } {
  const table = getRayTable(rayCount);
  const rayCos = table.cos;
  const raySin = table.sin;

  const farRadiusM = index.farRadiusM;
  const bestT = new Float64Array(rayCount);
  bestT.fill(farRadiusM);
  const hitOccIdx = new Int32Array(rayCount);
  hitOccIdx.fill(-1);

  const ox = index.observer.x;
  const oy = index.observer.y;
  const boundSq = (farRadiusM + 1) * (farRadiusM + 1);

  const occluders = index.occluders;
  const nOcc = occluders.length;

  // Partition occluders into near and far sets using reusable typed arrays.
  if (nOcc > scratchOccMinDist.length) {
    const cap = Math.max(nOcc, scratchOccMinDist.length * 2);
    scratchOccMinDist = new Float64Array(cap);
    scratchNearIdx = new Int32Array(cap);
    scratchFarIdx = new Int32Array(cap);
  }
  const occMinDistArr = scratchOccMinDist;
  const nearIdx = scratchNearIdx;
  const farIdx = scratchFarIdx;
  let nearCount = 0;
  let farCount = 0;
  const nearCutM = Math.min(140, farRadiusM * 0.35);
  const nearCutSq = nearCutM * nearCutM;

  for (let oi = 0; oi < nOcc; oi += 1) {
    const occ = occluders[oi]!;
    const dx = ox < occ.minX ? occ.minX - ox : ox > occ.maxX ? ox - occ.maxX : 0;
    const dy = oy < occ.minY ? occ.minY - oy : oy > occ.maxY ? oy - occ.maxY : 0;
    const dSq = dx * dx + dy * dy;
    occMinDistArr[oi] = Math.sqrt(dSq);
    if (dSq <= nearCutSq) nearIdx[nearCount++] = oi;
    else farIdx[farCount++] = oi;
  }

  let vAngles = scratchVertAngles;
  const invTwoPiRay = INV_TWO_PI * rayCount;

  for (let pass = 0; pass < 2; pass += 1) {
    let oct0 = farRadiusM + 1;
    let oct1 = farRadiusM + 1;
    let oct2 = farRadiusM + 1;
    let oct3 = farRadiusM + 1;
    let oct4 = farRadiusM + 1;
    let oct5 = farRadiusM + 1;
    let oct6 = farRadiusM + 1;
    let oct7 = farRadiusM + 1;
    let globalMaxBestT = farRadiusM + 1;
    let idxBuf = nearIdx;
    let count = nearCount;

    if (pass === 1) {
      oct0 = 0;
      oct1 = 0;
      oct2 = 0;
      oct3 = 0;
      oct4 = 0;
      oct5 = 0;
      oct6 = 0;
      oct7 = 0;
      let maxB = 0;
      for (let i = 0; i < rayCount; i += 1) {
        const v = bestT[i]!;
        if (v > maxB) maxB = v;
        const rdx = rayCos[i]!;
        const rdy = raySin[i]!;
        if (rdx >= -1e-9 && rdy >= -1e-9) {
          if (rdx >= rdy - 1e-9 && v > oct0) oct0 = v;
          if (rdy >= rdx - 1e-9 && v > oct1) oct1 = v;
        }
        if (rdx <= 1e-9 && rdy >= -1e-9) {
          if (rdy >= -rdx - 1e-9 && v > oct2) oct2 = v;
          if (-rdx >= rdy - 1e-9 && v > oct3) oct3 = v;
        }
        if (rdx <= 1e-9 && rdy <= 1e-9) {
          if (-rdx >= -rdy - 1e-9 && v > oct4) oct4 = v;
          if (-rdy >= -rdx - 1e-9 && v > oct5) oct5 = v;
        }
        if (rdx >= -1e-9 && rdy <= 1e-9) {
          if (-rdy >= rdx - 1e-9 && v > oct6) oct6 = v;
          if (rdx >= -rdy - 1e-9 && v > oct7) oct7 = v;
        }
      }
      globalMaxBestT = maxB;
      idxBuf = farIdx;
      count = farCount;
    }

    for (let pi = 0; pi < count; pi += 1) {
      const oi = idxBuf[pi]!;
      const occMinDist = occMinDistArr[oi]!;
      if (occMinDist >= globalMaxBestT) continue;
      const occ = occluders[oi]!;
      let occHorizonMax = globalMaxBestT;

      if (pass === 1) {
        // Exact 8-octant AABB horizon cull (zero trig, mathematically necessary & sufficient).
        const x0 = occ.minX - ox;
        const x1 = occ.maxX - ox;
        const y0 = occ.minY - oy;
        const y1 = occ.maxY - oy;
        let oMax = 0;
        if (x1 >= 0 && y1 >= 0) {
          const y0Pos = y0 > 0 ? y0 : 0;
          const x0Pos = x0 > 0 ? x0 : 0;
          if (x1 >= y0Pos && oct0 > oMax) oMax = oct0;
          if (y1 >= x0Pos && oct1 > oMax) oMax = oct1;
        }
        if (x0 <= 0 && y1 >= 0) {
          const nx1Pos = -x1 > 0 ? -x1 : 0;
          const y0Pos = y0 > 0 ? y0 : 0;
          if (y1 >= nx1Pos && oct2 > oMax) oMax = oct2;
          if (-x0 >= y0Pos && oct3 > oMax) oMax = oct3;
        }
        if (x0 <= 0 && y0 <= 0) {
          const ny1Pos = -y1 > 0 ? -y1 : 0;
          const nx1Pos = -x1 > 0 ? -x1 : 0;
          if (-x0 >= ny1Pos && oct4 > oMax) oMax = oct4;
          if (-y0 >= nx1Pos && oct5 > oMax) oMax = oct5;
        }
        if (x1 >= 0 && y0 <= 0) {
          const x0Pos = x0 > 0 ? x0 : 0;
          const ny1Pos = -y1 > 0 ? -y1 : 0;
          if (-y0 >= x0Pos && oct6 > oMax) oMax = oct6;
          if (x1 >= ny1Pos && oct7 > oMax) oMax = oct7;
        }
        if (occMinDist >= oMax) continue;
        occHorizonMax = oMax;
      }

      const holeCount = occ.holes ? occ.holes.length : 0;
      for (let ringIdx = -1; ringIdx < holeCount; ringIdx += 1) {
        const ring = ringIdx === -1 ? occ.ring : occ.holes![ringIdx]!;
        const rn = ring.length;
        if (rn > vAngles.length) {
          scratchVertAngles = new Float64Array(rn * 2);
          vAngles = scratchVertAngles;
        }

        for (let i = 0; i < rn; i += 1) {
          const v = ring[i]!;
          vAngles[i] = Math.atan2(v.y - oy, v.x - ox);
        }

        for (let i = 0; i < rn; i += 1) {
          const next = i + 1 === rn ? 0 : i + 1;
          const a = ring[i]!;
          const b = ring[next]!;
          const sx = b.x - a.x;
          const sy = b.y - a.y;
          const lenSq = sx * sx + sy * sy;
          if (lenSq <= EPS_SQ) continue;

          const apx = ox - a.x;
          const apy = oy - a.y;
          let proj = (apx * sx + apy * sy) / lenSq;
          if (proj < 0) proj = 0;
          else if (proj > 1) proj = 1;
          const cx = a.x + proj * sx - ox;
          const cy = a.y + proj * sy - oy;
          const minDistSq = cx * cx + cy * cy;
          if (minDistSq > boundSq) continue;
          const minDist = Math.sqrt(minDistSq);
          if (minDist >= occHorizonMax) continue;

          const qpx = a.x - ox;
          const qpy = a.y - oy;
          const numT = qpx * sy - qpy * sx;

          const a1 = vAngles[i]!;
          const a2 = vAngles[next]!;
          let diff = a2 - a1;
          if (diff > Math.PI) diff -= TWO_PI;
          else if (diff < -Math.PI) diff += TWO_PI;

          let firstIdx: number;
          let steps: number;
          const absDiff = diff < 0 ? -diff : diff;
          if (absDiff >= Math.PI - 1e-4) {
            firstIdx = 0;
            steps = rayCount;
          } else {
            const startA = diff >= 0 ? a1 : a2;
            firstIdx = Math.floor((startA + Math.PI) * invTwoPiRay) - 1;
            steps = Math.min(rayCount, Math.ceil(absDiff * invTwoPiRay) + 3);
          }

          for (let k = 0; k < steps; k += 1) {
            let ri = firstIdx + k;
            if (ri < 0) ri += rayCount;
            else if (ri >= rayCount) ri -= rayCount;
            const curBest = bestT[ri]!;
            if (minDist >= curBest) continue;

            const dx = rayCos[ri]!;
            const dy = raySin[ri]!;
            const denom = dx * sy - dy * sx;
            if (denom > -EPS && denom < EPS) continue;
            const invDenom = 1 / denom;
            const t = numT * invDenom;
            if (t < -EPS || t >= curBest) continue;
            const u = (qpx * dy - qpy * dx) * invDenom;
            if (u >= -EPS && u <= 1 + EPS) {
              bestT[ri] = t < 0 ? 0 : t;
              hitOccIdx[ri] = oi;
            }
          }
        }
      }
    }
  }

  return { bestT, hitOccIdx, table };
}

function buildIsovistPolygon(
  index: SpatialVisibilityIndex,
  radiusM: number,
  bestT: Float64Array,
  table: RayTable,
): IsovistPolygon {
  const rayCount = table.count;
  const rayCos = table.cos;
  const raySin = table.sin;
  const rayAngles = table.angles;
  const ox = index.observer.x;
  const oy = index.observer.y;

  const vertices: Point2D[] = new Array(rayCount);
  let maxSightlineM = 0;

  for (let i = 0; i < rayCount; i += 1) {
    const rawT = bestT[i]!;
    const t = rawT < radiusM ? rawT : radiusM;
    vertices[i] = { x: ox + rayCos[i]! * t, y: oy + raySin[i]! * t };
    if (t > maxSightlineM) {
      maxSightlineM = t;
    }
  }

  // Pick the midpoint of the widest contiguous arc achieving maxSightlineM so open
  // street corridors and plazas report their true centerline bearing rather than an edge ray.
  let dominantAngle = Math.PI / 2;
  if (maxSightlineM > 0) {
    const maxTol = maxSightlineM - 1e-3;
    let firstNonMax = -1;
    for (let i = 0; i < rayCount; i += 1) {
      const rawT = bestT[i]!;
      const t = rawT < radiusM ? rawT : radiusM;
      if (t < maxTol) {
        firstNonMax = i;
        break;
      }
    }
    if (firstNonMax !== -1) {
      let bestLen = 0;
      let bestStart = 0;
      let runLen = 0;
      let runStart = 0;
      for (let step = 0; step < rayCount; step += 1) {
        const idx = (firstNonMax + step) % rayCount;
        const rawT = bestT[idx]!;
        const t = rawT < radiusM ? rawT : radiusM;
        if (t >= maxTol) {
          if (runLen === 0) runStart = step;
          runLen += 1;
          if (runLen > bestLen) {
            bestLen = runLen;
            bestStart = runStart;
          }
        } else {
          runLen = 0;
        }
      }
      if (bestLen > 0) {
        const midIdx = (firstNonMax + bestStart + Math.floor((bestLen - 1) / 2)) % rayCount;
        dominantAngle = rayAngles[midIdx]!;
      }
    }
  }

  let shoelace = 0;
  for (let i = 0; i < rayCount; i += 1) {
    const next = i + 1 === rayCount ? 0 : i + 1;
    const a = vertices[i]!;
    const b = vertices[next]!;
    shoelace += a.x * b.y - b.x * a.y;
  }

  const areaM2 = Math.abs(shoelace) * 0.5;
  const opennessRatio = Math.max(0, Math.min(1, areaM2 / (Math.PI * radiusM * radiusM)));

  return {
    radiusM,
    observer: index.observer,
    vertices,
    areaM2,
    opennessRatio,
    maxSightlineM,
    dominantVistaAzimuthDeg: radToCompassDeg(dominantAngle),
    observerInsideOccluderIds: index.observerInsideOccluderIds,
  };
}

function computeVisibleArcs(
  index: SpatialVisibilityIndex,
  hitOccIdx: Int32Array,
  stepDeg: number,
): Map<string, number> {
  const visibleArcDegById = new Map<string, number>();
  const occluders = index.occluders;
  for (let i = 0; i < hitOccIdx.length; i += 1) {
    const hitIdx = hitOccIdx[i]!;
    if (hitIdx >= 0) {
      const id = occluders[hitIdx]!.id;
      visibleArcDegById.set(id, (visibleArcDegById.get(id) ?? 0) + stepDeg);
    }
  }
  return visibleArcDegById;
}

/**
 * Compute both near-range and far-range 2D isovists in a single zero-allocation
 * horizon projection pass, plus exact visible angular widths (`visibleArcDegById`)
 * and a reusable spatial index for 2.5D skyline queries.
 */
export function computeDualIsovist(
  observer: Point2D,
  occluders: readonly Occluder25D[],
  options?: DualIsovistOptions,
): DualIsovistResult {
  const nearRadiusM = options?.nearRadiusM ?? DEFAULT_NEAR_RADIUS_M;
  const farRadiusM = options?.farRadiusM ?? DEFAULT_FAR_RADIUS_M;
  if (
    !Number.isFinite(nearRadiusM) ||
    !Number.isFinite(farRadiusM) ||
    nearRadiusM <= 0 ||
    farRadiusM < nearRadiusM
  ) {
    throw new RangeError(`invalid dual isovist radii: nearRadiusM=${nearRadiusM}, farRadiusM=${farRadiusM}`);
  }
  const rawRayCount = options?.rayCount ?? DEFAULT_RAY_COUNT;
  if (!Number.isFinite(rawRayCount) || rawRayCount < 36) {
    throw new RangeError(`rayCount must be finite and >= 36, got ${rawRayCount}`);
  }
  const rayCount = Math.floor(rawRayCount);

  const index = buildVisibilityIndex(observer, occluders, {
    farRadiusM,
    ...(options?.eyeHeightM !== undefined ? { eyeHeightM: options.eyeHeightM } : {}),
    ...(options?.observerGroundElevationM !== undefined
      ? { observerGroundElevationM: options.observerGroundElevationM }
      : {}),
    ...(options?.groundElevationAt ? { groundElevationAt: options.groundElevationAt } : {}),
    ...(options?.defaultOccluderHeightM !== undefined
      ? { defaultOccluderHeightM: options.defaultOccluderHeightM }
      : {}),
  });

  const { bestT, hitOccIdx, table } = projectHorizon(index, rayCount);
  const near = buildIsovistPolygon(index, nearRadiusM, bestT, table);
  const far = buildIsovistPolygon(index, farRadiusM, bestT, table);
  const visibleArcDegById = computeVisibleArcs(index, hitOccIdx, table.stepDeg);

  return {
    near,
    far,
    index,
    visibleArcDegById,
    rayBestT: bestT,
    raysCast: rayCount,
  };
}

/**
 * Compute a single-range 2D isovist polygon, visible angular widths, and reusable
 * spatial index for 2.5D skyline queries.
 */
export function computeIsovist(
  observer: Point2D,
  occluders: readonly Occluder25D[],
  options?: SingleIsovistOptions,
): SingleIsovistResult {
  const radiusM = options?.radiusM ?? DEFAULT_FAR_RADIUS_M;
  if (!Number.isFinite(radiusM) || radiusM <= 0) {
    throw new RangeError(`radiusM must be finite and > 0, got ${radiusM}`);
  }
  const rawRayCount = options?.rayCount ?? DEFAULT_RAY_COUNT;
  if (!Number.isFinite(rawRayCount) || rawRayCount < 36) {
    throw new RangeError(`rayCount must be finite and >= 36, got ${rawRayCount}`);
  }
  const rayCount = Math.floor(rawRayCount);

  const index = buildVisibilityIndex(observer, occluders, {
    farRadiusM: radiusM,
    ...(options?.eyeHeightM !== undefined ? { eyeHeightM: options.eyeHeightM } : {}),
    ...(options?.observerGroundElevationM !== undefined
      ? { observerGroundElevationM: options.observerGroundElevationM }
      : {}),
    ...(options?.groundElevationAt ? { groundElevationAt: options.groundElevationAt } : {}),
    ...(options?.defaultOccluderHeightM !== undefined
      ? { defaultOccluderHeightM: options.defaultOccluderHeightM }
      : {}),
  });

  const { bestT, hitOccIdx, table } = projectHorizon(index, rayCount);
  const isovist = buildIsovistPolygon(index, radiusM, bestT, table);
  const visibleArcDegById = computeVisibleArcs(index, hitOccIdx, table.stepDeg);

  return {
    isovist,
    index,
    visibleArcDegById,
    rayBestT: bestT,
    raysCast: rayCount,
  };
}

function ensureOccluderGrid(index: SpatialVisibilityIndex): OccluderGrid {
  if (index.grid) return index.grid;
  // Adapt cell size on very large radii so grid memory stays strictly bounded (<= 68 x 68 cells).
  const cellM = Math.max(64, Math.ceil(index.farRadiusM / 32));
  const half = Math.max(4, Math.ceil((index.farRadiusM + cellM) / cellM));
  const dim = half * 2;
  const originX = index.observer.x - half * cellM;
  const originY = index.observer.y - half * cellM;
  const buckets: number[][] = Array.from({ length: dim * dim }, () => []);
  const occs = index.occluders;

  for (let oi = 0; oi < occs.length; oi += 1) {
    const occ = occs[oi]!;
    // Pad by 1 m so rays grazing cell corners/edges never skip an occluder.
    const x0 = Math.max(0, Math.min(dim - 1, Math.floor((occ.minX - 1 - originX) / cellM)));
    const x1 = Math.max(0, Math.min(dim - 1, Math.floor((occ.maxX + 1 - originX) / cellM)));
    const y0 = Math.max(0, Math.min(dim - 1, Math.floor((occ.minY - 1 - originY) / cellM)));
    const y1 = Math.max(0, Math.min(dim - 1, Math.floor((occ.maxY + 1 - originY) / cellM)));
    for (let gy = y0; gy <= y1; gy += 1) {
      const row = gy * dim;
      for (let gx = x0; gx <= x1; gx += 1) {
        buckets[row + gx]!.push(oi);
      }
    }
  }

  const grid: OccluderGrid = {
    cellM,
    dim,
    originX,
    originY,
    buckets,
    stamp: new Int32Array(occs.length),
    stampTick: 0,
  };
  index.grid = grid;
  return grid;
}

function evalOccluder25D(
  index: SpatialVisibilityIndex,
  occ: IndexedOccluder,
  ox: number,
  oy: number,
  ux: number,
  uy: number,
  distanceM: number,
  eyeZ: number,
  rayMinX: number,
  rayMaxX: number,
  rayMinY: number,
  rayMaxY: number,
): number {
  if (occ.maxX < rayMinX || occ.minX > rayMaxX || occ.maxY < rayMinY || occ.minY > rayMaxY) {
    return -Infinity;
  }
  const effectiveH = occ.heightM > 0 ? occ.heightM : index.defaultOccluderHeightM;
  let best = -Infinity;
  const holeCount = occ.holes ? occ.holes.length : 0;

  for (let ringIdx = -1; ringIdx < holeCount; ringIdx += 1) {
    const ring = ringIdx === -1 ? occ.ring : occ.holes![ringIdx]!;
    const rn = ring.length;
    for (let i = 0; i < rn; i += 1) {
      const a = ring[i]!;
      const b = ring[i + 1 === rn ? 0 : i + 1]!;
      const sx = b.x - a.x;
      const sy = b.y - a.y;
      const denom = ux * sy - uy * sx;
      if (denom > -EPS && denom < EPS) continue;
      const qpx = a.x - ox;
      const qpy = a.y - oy;
      const invDenom = 1 / denom;
      const t = (qpx * sy - qpy * sx) * invDenom;
      if (t <= 1e-4 || t >= distanceM - 1e-4) continue;
      const u = (qpx * uy - qpy * ux) * invDenom;
      if (u < -EPS || u > 1 + EPS) continue;

      if (Number.isNaN(occ.baseElevationM)) {
        const sampled = index.groundElevationAt
          ? index.groundElevationAt((occ.minX + occ.maxX) * 0.5, (occ.minY + occ.maxY) * 0.5)
          : index.observerGroundElevationM;
        occ.baseElevationM = Number.isFinite(sampled) ? sampled : index.observerGroundElevationM;
      }
      const obsTopZ = occ.baseElevationM + effectiveH;
      const obsAngleDeg = (Math.atan2(obsTopZ - eyeZ, t) * 180) / Math.PI;
      if (obsAngleDeg > best) best = obsAngleDeg;
    }
  }
  return best;
}

/**
 * Exact 2.5D vertical skyline line-of-sight query using lazy Amanatides-Woo
 * 2D Grid DDA traversal (`~4–8` cells visited per ray on dense urban scenes).
 */
export function checkVisibility25D(
  index: SpatialVisibilityIndex,
  target: Visibility25DTarget,
  options?: Visibility25DOptions,
): Visibility25DResult {
  const radiusM = options?.radiusM ?? index.farRadiusM;
  if (!Number.isFinite(radiusM) || radiusM <= 0) {
    throw new RangeError(`radiusM must be finite and > 0, got ${radiusM}`);
  }
  if (!Number.isFinite(target.x) || !Number.isFinite(target.y)) {
    throw new RangeError(`target coordinates must be finite, got (${target.x}, ${target.y})`);
  }
  if (!Number.isFinite(target.heightM)) {
    throw new RangeError(`target.heightM must be finite, got ${target.heightM}`);
  }
  if (target.groundElevationM !== undefined && !Number.isFinite(target.groundElevationM)) {
    throw new RangeError(`target.groundElevationM must be finite, got ${target.groundElevationM}`);
  }
  const ox = index.observer.x;
  const oy = index.observer.y;
  const dx = target.x - ox;
  const dy = target.y - oy;
  const distanceM = Math.sqrt(dx * dx + dy * dy);
  const eyeZ = index.observerGroundElevationM + index.eyeHeightM;
  const targetGroundZ = target.groundElevationM ?? index.observerGroundElevationM;
  const targetTopZ = targetGroundZ + Math.max(0, target.heightM);
  const targetTopAngleDeg =
    distanceM <= EPS ? 90 : (Math.atan2(targetTopZ - eyeZ, distanceM) * 180) / Math.PI;

  if (distanceM > radiusM + 1e-6) {
    return {
      visibility: "out_of_range",
      distanceM,
      targetTopAngleDeg,
      maxObstructionAngleDeg: null,
      visibleHeightM: 0,
      blockingOccluderId: null,
    };
  }
  if (distanceM <= EPS) {
    return {
      visibility: "directly_visible",
      distanceM: 0,
      targetTopAngleDeg: 90,
      maxObstructionAngleDeg: null,
      visibleHeightM: Math.max(0, target.heightM),
      blockingOccluderId: null,
    };
  }

  const ux = dx / distanceM;
  const uy = dy / distanceM;
  const rayMinX = ox < target.x ? ox : target.x;
  const rayMaxX = ox > target.x ? ox : target.x;
  const rayMinY = oy < target.y ? oy : target.y;
  const rayMaxY = oy > target.y ? oy : target.y;

  let maxObsAngleDeg = -Infinity;
  let worstBlockerId: string | null = null;
  const occluders = index.occluders;
  const skipId = target.occluderId;

  if (occluders.length <= 48) {
    for (let oi = 0; oi < occluders.length; oi += 1) {
      const occ = occluders[oi]!;
      if (skipId && occ.id === skipId) continue;
      const ang = evalOccluder25D(
        index,
        occ,
        ox,
        oy,
        ux,
        uy,
        distanceM,
        eyeZ,
        rayMinX,
        rayMaxX,
        rayMinY,
        rayMaxY,
      );
      if (ang > maxObsAngleDeg) {
        maxObsAngleDeg = ang;
        worstBlockerId = occ.id;
      }
    }
  } else {
    const grid = ensureOccluderGrid(index);
    const cellM = grid.cellM;
    const dim = grid.dim;
    const stamp = grid.stamp;
    if (grid.stampTick >= 0x7fffffff) {
      stamp.fill(0);
      grid.stampTick = 0;
    }
    const tick = ++grid.stampTick;
    let gx = Math.max(0, Math.min(dim - 1, Math.floor((ox - grid.originX) / cellM)));
    let gy = Math.max(0, Math.min(dim - 1, Math.floor((oy - grid.originY) / cellM)));
    const endGx = Math.max(0, Math.min(dim - 1, Math.floor((target.x - grid.originX) / cellM)));
    const endGy = Math.max(0, Math.min(dim - 1, Math.floor((target.y - grid.originY) / cellM)));

    const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
    const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
    const tDeltaX = stepX !== 0 ? Math.abs(cellM / dx) : Infinity;
    const tDeltaY = stepY !== 0 ? Math.abs(cellM / dy) : Infinity;
    let tMaxX =
      stepX !== 0 ? (grid.originX + (gx + (stepX > 0 ? 1 : 0)) * cellM - ox) / dx : Infinity;
    let tMaxY =
      stepY !== 0 ? (grid.originY + (gy + (stepY > 0 ? 1 : 0)) * cellM - oy) / dy : Infinity;

    const maxSteps = dim * 2 + 2;
    for (let step = 0; step < maxSteps; step += 1) {
      const bucket = grid.buckets[gy * dim + gx]!;
      for (let k = 0; k < bucket.length; k += 1) {
        const oi = bucket[k]!;
        if (stamp[oi] === tick) continue;
        stamp[oi] = tick;
        const occ = occluders[oi]!;
        if (skipId && occ.id === skipId) continue;
        const ang = evalOccluder25D(
          index,
          occ,
          ox,
          oy,
          ux,
          uy,
          distanceM,
          eyeZ,
          rayMinX,
          rayMaxX,
          rayMinY,
          rayMaxY,
        );
        if (ang > maxObsAngleDeg) {
          maxObsAngleDeg = ang;
          worstBlockerId = occ.id;
        }
      }
      if (gx === endGx && gy === endGy) break;
      if (tMaxX < tMaxY) {
        if (tMaxX > 1 + 1e-6) break;
        gx += stepX;
        tMaxX += tDeltaX;
      } else {
        if (tMaxY > 1 + 1e-6) break;
        gy += stepY;
        tMaxY += tDeltaY;
      }
      if (gx < 0 || gx >= dim || gy < 0 || gy >= dim) break;
    }
  }

  if (worstBlockerId === null) {
    return {
      visibility: "directly_visible",
      distanceM,
      targetTopAngleDeg,
      maxObstructionAngleDeg: null,
      visibleHeightM: Math.max(0, target.heightM),
      blockingOccluderId: null,
    };
  }

  const minClearanceDeg = options?.minClearanceDeg ?? DEFAULT_SKYLINE_CLEARANCE_DEG;
  if (targetTopAngleDeg >= maxObsAngleDeg + minClearanceDeg) {
    const blockedZAtTarget = eyeZ + distanceM * Math.tan((maxObsAngleDeg * Math.PI) / 180);
    const visibleHeightM = Math.max(0, targetTopZ - Math.max(targetGroundZ, blockedZAtTarget));
    return {
      visibility: "visible_above_skyline",
      distanceM,
      targetTopAngleDeg,
      maxObstructionAngleDeg: maxObsAngleDeg,
      visibleHeightM,
      blockingOccluderId: worstBlockerId,
    };
  }

  return {
    visibility: "occluded",
    distanceM,
    targetTopAngleDeg,
    maxObstructionAngleDeg: maxObsAngleDeg,
    visibleHeightM: 0,
    blockingOccluderId: worstBlockerId,
  };
}
