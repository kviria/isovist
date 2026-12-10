/**
 * Benedikt (1979) & Space Syntax geometric metrics computed from any 2D `IsovistPolygon`.
 *
 * Works identically on full 360° isovists, directional partial-FOV sectors, dual-range
 * near/far polygons, and brute-force `ReferenceIsovist` outputs.
 */

import { EPS, radToCompassDeg } from "./geometry.js";
import type { IsovistMetrics, IsovistMetricsOptions, IsovistPolygon, Point2D } from "./types.js";

export const DEFAULT_OCCLUSIVITY_JUMP_M = 2.0;
export const DEFAULT_OCCLUSIVITY_ALIGNMENT = 0.92;

const COLLINEAR_SIN_TOL = 1e-3;
const OBSERVER_APEX_TOL = 1e-4;

/**
 * Compute Benedikt (1979) space syntax metrics — perimeter, isoperimetric compactness,
 * radial occlusivity, area-weighted centroid, visual drift, and sightline distribution
 * statistics — from an `IsovistPolygon`.
 */
export function computeIsovistMetrics(
  isovist: Pick<
    IsovistPolygon,
    "observer" | "radiusM" | "vertices" | "areaM2" | "opennessRatio" | "maxSightlineM" | "fovDeg"
  >,
  options?: IsovistMetricsOptions,
): IsovistMetrics {
  const occlusivityJumpM = options?.occlusivityJumpM ?? DEFAULT_OCCLUSIVITY_JUMP_M;
  const occlusivityAlignment = options?.occlusivityAlignment ?? DEFAULT_OCCLUSIVITY_ALIGNMENT;

  if (!Number.isFinite(occlusivityJumpM) || occlusivityJumpM < 0) {
    throw new RangeError(`occlusivityJumpM must be finite and >= 0, got ${occlusivityJumpM}`);
  }
  if (!Number.isFinite(occlusivityAlignment) || occlusivityAlignment <= 0 || occlusivityAlignment > 1) {
    throw new RangeError(`occlusivityAlignment must be finite and in (0, 1], got ${occlusivityAlignment}`);
  }

  const verts = isovist.vertices;
  const n = verts.length;
  const ox = isovist.observer.x;
  const oy = isovist.observer.y;

  if (n < 3) {
    return {
      areaM2: isovist.areaM2,
      opennessRatio: isovist.opennessRatio,
      perimeterM: 0,
      compactness: 0,
      occlusivityM: 0,
      centroid: isovist.observer,
      driftM: 0,
      driftAzimuthDeg: 0,
      minSightlineM: 0,
      meanSightlineM: 0,
      maxSightlineM: 0,
      radialStdDevM: 0,
    };
  }

  // Precompute shifted coordinates and radial distances once.
  const dxArr = new Float64Array(n);
  const dyArr = new Float64Array(n);
  const radArr = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    const v = verts[i]!;
    const dx = v.x - ox;
    const dy = v.y - oy;
    dxArr[i] = dx;
    dyArr[i] = dy;
    radArr[i] = Math.hypot(dx, dy);
  }

  // Exact shifted Shoelace area, area-weighted centroid, perimeter, and radial occlusivity.
  let signedTwiceArea = 0;
  let cxAcc = 0;
  let cyAcc = 0;
  let perimeterM = 0;
  let occlusivityM = 0;

  for (let i = 0; i < n; i += 1) {
    const next = i + 1 === n ? 0 : i + 1;
    const ax = dxArr[i]!;
    const ay = dyArr[i]!;
    const bx = dxArr[next]!;
    const by = dyArr[next]!;

    const cross = ax * by - bx * ay;
    signedTwiceArea += cross;
    cxAcc += (ax + bx) * cross;
    cyAcc += (ay + by) * cross;

    const ex = bx - ax;
    const ey = by - ay;
    const edgeLen = Math.hypot(ex, ey);
    perimeterM += edgeLen;

    if (edgeLen <= EPS) continue;

    const ra = radArr[i]!;
    const rb = radArr[next]!;
    // Skip synthetic observer-anchored frustum legs on directional partial-FOV sectors.
    if (ra <= OBSERVER_APEX_TOL || rb <= OBSERVER_APEX_TOL) continue;

    const dr = Math.abs(rb - ra);
    if (dr >= occlusivityJumpM && dr / edgeLen >= occlusivityAlignment) {
      // Exclude grazing segments that continue collinearly along a straight physical wall.
      let isContinuingWall = false;

      const prev = i === 0 ? n - 1 : i - 1;
      if (radArr[prev]! > OBSERVER_APEX_TOL) {
        const px = ax - dxArr[prev]!;
        const py = ay - dyArr[prev]!;
        const prevLen = Math.hypot(px, py);
        if (prevLen > EPS) {
          const dotPrev = px * ex + py * ey;
          if (dotPrev > 0) {
            const sinPrev = Math.abs(px * ey - py * ex) / (prevLen * edgeLen);
            if (sinPrev <= COLLINEAR_SIN_TOL) isContinuingWall = true;
          }
        }
      }

      if (!isContinuingWall) {
        const next2 = next + 1 === n ? 0 : next + 1;
        if (radArr[next2]! > OBSERVER_APEX_TOL) {
          const nx = dxArr[next2]! - bx;
          const ny = dyArr[next2]! - by;
          const nextLen = Math.hypot(nx, ny);
          if (nextLen > EPS) {
            const dotNext = ex * nx + ey * ny;
            if (dotNext > 0) {
              const sinNext = Math.abs(ex * ny - ey * nx) / (edgeLen * nextLen);
              if (sinNext <= COLLINEAR_SIN_TOL) isContinuingWall = true;
            }
          }
        }
      }

      if (!isContinuingWall) {
        occlusivityM += edgeLen;
      }
    }
  }

  const computedAreaM2 = Math.abs(signedTwiceArea) * 0.5;
  const compactness =
    perimeterM > EPS ? Math.max(0, Math.min(1, (4 * Math.PI * computedAreaM2) / (perimeterM * perimeterM))) : 0;

  let centroid: Point2D = isovist.observer;
  let driftM = 0;
  let driftAzimuthDeg = 0;
  if (Math.abs(signedTwiceArea) > 1e-12) {
    const inv = 1 / (3 * signedTwiceArea);
    const driftDx = cxAcc * inv;
    const driftDy = cyAcc * inv;
    centroid = { x: ox + driftDx, y: oy + driftDy };
    driftM = Math.hypot(driftDx, driftDy);
    driftAzimuthDeg = driftM > 1e-9 ? radToCompassDeg(Math.atan2(driftDy, driftDx)) : 0;
  }

  // Exclude the observer apex vertex[0] on partial-FOV sectors when summarizing sightline lengths.
  const isPartialFov = isovist.fovDeg !== undefined && isovist.fovDeg < 360;
  const startIdx = isPartialFov && radArr[0]! <= OBSERVER_APEX_TOL ? 1 : 0;
  const sampleCount = n - startIdx;

  let minSightlineM = Infinity;
  let maxSightlineM = 0;
  let sumR = 0;
  for (let i = startIdx; i < n; i += 1) {
    const r = radArr[i]!;
    if (r < minSightlineM) minSightlineM = r;
    if (r > maxSightlineM) maxSightlineM = r;
    sumR += r;
  }

  const meanSightlineM = sampleCount > 0 ? sumR / sampleCount : 0;
  let varSum = 0;
  for (let i = startIdx; i < n; i += 1) {
    const diff = radArr[i]! - meanSightlineM;
    varSum += diff * diff;
  }
  const radialStdDevM = sampleCount > 0 ? Math.sqrt(varSum / sampleCount) : 0;

  return {
    areaM2: isovist.areaM2,
    opennessRatio: isovist.opennessRatio,
    perimeterM,
    compactness,
    occlusivityM,
    centroid,
    driftM,
    driftAzimuthDeg,
    minSightlineM: sampleCount > 0 ? minSightlineM : 0,
    meanSightlineM,
    maxSightlineM,
    radialStdDevM,
  };
}
