/**
 * Independent brute-force 2D & 2.5D isovist reference oracle and geometric
 * property invariant checker.
 *
 * Optimized purely for mathematical transparency rather than runtime speed.
 * Use this module to verify fast visibility kernels, custom adapters, or
 * downstream transformations against exact brute-force geometry.
 */

import {
  EPS,
  TWO_PI,
  compassDegToMathRad,
  normalizeAngleRad,
  normalizeRing,
  pointInPolygonWithHoles2D,
  pointInRing2D,
  radToCompassDeg,
  raySegmentIntersect,
  ringArea2D,
} from "./geometry.js";
import {
  DEFAULT_EYE_HEIGHT_M,
  DEFAULT_FAR_RADIUS_M,
  DEFAULT_OCCLUDER_HEIGHT_M,
  DEFAULT_RAY_COUNT,
  DEFAULT_SKYLINE_CLEARANCE_DEG,
} from "./kernel.js";
import type {
  IsovistPolygon,
  IsovistRaySample,
  Occluder25D,
  Point2D,
  ReferenceIsovist,
  ReferenceIsovistOptions,
  SkylineProfileOptions,
  SkylineProfileResult,
  Visibility25DResult,
  Visibility25DTarget,
  Visibility2DOptions,
  Visibility2DResult,
} from "./types.js";

const RAY_PERTURB_RAD = 1e-5;
const ANGLE_DEDUP_RAD = 1e-7;

interface Segment2D {
  readonly occluderId: string;
  readonly heightM: number;
  readonly baseElevationM: number;
  readonly ax: number;
  readonly ay: number;
  readonly bx: number;
  readonly by: number;
}

function activeSegments(
  observer: Point2D,
  occluders: readonly Occluder25D[],
  radiusM: number,
  eyeHeightM: number,
  excludeIds?: ReadonlySet<string>,
  defaultBaseElevationM = 0,
  groundElevationAt?: (x: number, y: number) => number,
): { segments: Segment2D[]; insideIds: string[] } {
  const segments: Segment2D[] = [];
  const insideIds: string[] = [];
  const bound = radiusM + 1;

  for (const occ of occluders) {
    if (excludeIds?.has(occ.id)) continue;
    const safeHeightM = Number.isFinite(occ.heightM) ? Math.max(0, occ.heightM) : 0;
    if (safeHeightM > 0 && safeHeightM < eyeHeightM) continue;
    const verts = normalizeRing(occ.ring);
    if (verts.length < 3) continue;

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const v of verts) {
      if (v.x < minX) minX = v.x;
      if (v.x > maxX) maxX = v.x;
      if (v.y < minY) minY = v.y;
      if (v.y > maxY) maxY = v.y;
    }
    if (
      maxX < observer.x - bound ||
      minX > observer.x + bound ||
      maxY < observer.y - bound ||
      minY > observer.y + bound
    ) {
      continue;
    }

    let holes: (readonly Point2D[])[] | undefined;
    if (occ.holes && occ.holes.length > 0) {
      for (const rawHole of occ.holes) {
        const hVerts = normalizeRing(rawHole);
        if (hVerts.length >= 3) {
          if (!holes) holes = [];
          holes.push(hVerts);
        }
      }
    }

    if (pointInPolygonWithHoles2D(observer, verts, holes)) {
      insideIds.push(occ.id);
      continue;
    }

    let baseElevationM: number;
    if (occ.baseElevationM !== undefined && Number.isFinite(occ.baseElevationM)) {
      baseElevationM = occ.baseElevationM;
    } else if (groundElevationAt) {
      const sampled = groundElevationAt((minX + maxX) * 0.5, (minY + maxY) * 0.5);
      baseElevationM = Number.isFinite(sampled) ? sampled : defaultBaseElevationM;
    } else {
      baseElevationM = defaultBaseElevationM;
    }

    const allRings = holes ? [verts, ...holes] : [verts];
    for (const r of allRings) {
      for (let i = 0; i < r.length; i += 1) {
        const a = r[i]!;
        const b = r[(i + 1) % r.length]!;
        if (Math.hypot(b.x - a.x, b.y - a.y) <= EPS) continue;
        segments.push({
          occluderId: occ.id,
          heightM: safeHeightM,
          baseElevationM,
          ax: a.x,
          ay: a.y,
          bx: b.x,
          by: b.y,
        });
      }
    }
  }
  return { segments, insideIds };
}

/**
 * Compute an exact brute-force 2D reference isovist polygon around `observer`
 * clipped to `radiusM`. Combines uniform rays (`rayCount`) with vertex-perturbation
 * rays (`θ ± 1e-5 rad`) so building corners and shadow jumps resolve cleanly.
 * Supports optional directional partial-FOV sectors (`fovDeg < 360` + `facingAzimuthDeg`).
 */
export function computeReferenceIsovist(
  observer: Point2D,
  occluders: readonly Occluder25D[],
  radiusM: number,
  options?: ReferenceIsovistOptions,
): ReferenceIsovist {
  if (!Number.isFinite(observer.x) || !Number.isFinite(observer.y)) {
    throw new RangeError(`observer coordinates must be finite, got (${observer.x}, ${observer.y})`);
  }
  if (!Number.isFinite(radiusM) || radiusM <= 0) {
    throw new RangeError(`radiusM must be finite and > 0, got ${radiusM}`);
  }
  const fovDeg = options?.fovDeg ?? 360;
  if (!Number.isFinite(fovDeg) || fovDeg <= 0 || fovDeg > 360) {
    throw new RangeError(`fovDeg must be finite and in (0, 360], got ${fovDeg}`);
  }
  const isPartial = fovDeg < 360;
  if (isPartial) {
    if (options?.facingAzimuthDeg === undefined || !Number.isFinite(options.facingAzimuthDeg)) {
      throw new RangeError(
        `facingAzimuthDeg must be provided and finite when fovDeg < 360, got ${options?.facingAzimuthDeg}`,
      );
    }
  } else if (options?.facingAzimuthDeg !== undefined && !Number.isFinite(options.facingAzimuthDeg)) {
    throw new RangeError(`facingAzimuthDeg must be finite when provided, got ${options.facingAzimuthDeg}`);
  }

  const facingAzimuthDeg =
    options?.facingAzimuthDeg !== undefined ? ((options.facingAzimuthDeg % 360) + 360) % 360 : 0;
  const defaultRays = isPartial ? Math.max(12, Math.ceil(fovDeg) + 1) : DEFAULT_RAY_COUNT;
  const minRays = isPartial ? 3 : 16;
  const rayCount = Math.max(minRays, Math.floor(options?.rayCount ?? defaultRays));
  const eyeHeightM = options?.eyeHeightM ?? DEFAULT_EYE_HEIGHT_M;
  const includeVertexRays = options?.includeVertexRays ?? true;

  const { segments, insideIds } = activeSegments(observer, occluders, radiusM, eyeHeightM);

  const angles: number[] = [];
  let centerRad = Math.PI / 2;

  if (isPartial) {
    centerRad = compassDegToMathRad(facingAzimuthDeg);
    const spanRad = (fovDeg * Math.PI) / 180;
    const halfRad = spanRad * 0.5;
    const rawRel: number[] = [];
    for (let i = 0; i < rayCount; i += 1) {
      rawRel.push(-halfRad + (spanRad * i) / (rayCount - 1));
    }

    if (includeVertexRays) {
      const insideSet = new Set(insideIds);
      for (const occ of occluders) {
        if (insideSet.has(occ.id)) continue;
        if (occ.heightM > 0 && occ.heightM < eyeHeightM) continue;
        const verts = normalizeRing(occ.ring);
        const holeRings = occ.holes ? occ.holes.map(normalizeRing) : [];
        for (const r of [verts, ...holeRings]) {
          for (const v of r) {
            const dx = v.x - observer.x;
            const dy = v.y - observer.y;
            const d = Math.hypot(dx, dy);
            if (d <= EPS || d > radiusM + 1) continue;
            const rel = normalizeAngleRad(Math.atan2(dy, dx) - centerRad);
            for (const cand of [rel - RAY_PERTURB_RAD, rel, rel + RAY_PERTURB_RAD]) {
              if (cand > -halfRad + ANGLE_DEDUP_RAD && cand < halfRad - ANGLE_DEDUP_RAD) {
                rawRel.push(cand);
              }
            }
          }
        }
      }
    }

    rawRel.sort((a, b) => a - b);
    const dedupRel: number[] = [];
    for (const rel of rawRel) {
      if (dedupRel.length === 0 || rel - dedupRel[dedupRel.length - 1]! > ANGLE_DEDUP_RAD) {
        dedupRel.push(rel);
      }
    }
    // Ensure the exact +halfRad frustum boundary ray is always preserved.
    if (dedupRel.length > 0 && halfRad - dedupRel[dedupRel.length - 1]! > 1e-12) {
      dedupRel[dedupRel.length - 1] = halfRad;
    }
    for (const rel of dedupRel) {
      angles.push(normalizeAngleRad(centerRad + rel));
    }
  } else {
    const rawAngles: number[] = [];
    for (let i = 0; i < rayCount; i += 1) {
      rawAngles.push(normalizeAngleRad(-Math.PI + (TWO_PI * i) / rayCount));
    }

    if (includeVertexRays) {
      const insideSet = new Set(insideIds);
      for (const occ of occluders) {
        if (insideSet.has(occ.id)) continue;
        if (occ.heightM > 0 && occ.heightM < eyeHeightM) continue;
        const verts = normalizeRing(occ.ring);
        const holeRings = occ.holes ? occ.holes.map(normalizeRing) : [];
        for (const r of [verts, ...holeRings]) {
          for (const v of r) {
            const dx = v.x - observer.x;
            const dy = v.y - observer.y;
            const d = Math.hypot(dx, dy);
            if (d <= EPS || d > radiusM + 1) continue;
            const theta = Math.atan2(dy, dx);
            rawAngles.push(
              normalizeAngleRad(theta - RAY_PERTURB_RAD),
              normalizeAngleRad(theta),
              normalizeAngleRad(theta + RAY_PERTURB_RAD),
            );
          }
        }
      }
    }

    rawAngles.sort((a, b) => a - b);
    for (const angle of rawAngles) {
      if (angles.length === 0 || angle - angles[angles.length - 1]! > ANGLE_DEDUP_RAD) {
        angles.push(angle);
      }
    }
    if (angles.length > 1 && angles[0]! + TWO_PI - angles[angles.length - 1]! <= ANGLE_DEDUP_RAD) {
      angles.pop();
    }
  }

  const rays: IsovistRaySample[] = [];
  const vertices: Point2D[] = isPartial ? [observer] : [];
  let maxSightlineM = 0;
  let dominantAngleRad = isPartial ? centerRad : Math.PI / 2;

  for (const angleRad of angles) {
    const dx = Math.cos(angleRad);
    const dy = Math.sin(angleRad);
    let bestT = radiusM;
    let hitOccluderId: string | null = null;
    for (const seg of segments) {
      const t = raySegmentIntersect(observer.x, observer.y, dx, dy, seg.ax, seg.ay, seg.bx, seg.by);
      if (t !== null && t < bestT) {
        bestT = t;
        hitOccluderId = seg.occluderId;
      }
    }
    const point: Point2D = {
      x: observer.x + dx * bestT,
      y: observer.y + dy * bestT,
    };
    rays.push({ angleRad, distanceM: bestT, point, hitOccluderId });
    vertices.push(point);
    if (bestT > maxSightlineM + 1e-6) {
      maxSightlineM = bestT;
      dominantAngleRad = angleRad;
    }
  }

  const areaM2 = ringArea2D(vertices);
  const maxAreaM2 = (fovDeg / 360) * Math.PI * radiusM * radiusM;
  const opennessRatio = Math.max(0, Math.min(1, areaM2 / maxAreaM2));

  return {
    radiusM,
    observer,
    vertices,
    rays,
    areaM2,
    opennessRatio,
    maxSightlineM,
    dominantVistaAzimuthDeg: radToCompassDeg(dominantAngleRad),
    observerInsideOccluderIds: insideIds,
    ...(isPartial ? { fovDeg, facingAzimuthDeg } : {}),
  };
}

/** Exact brute-force 2D point-to-point line-of-sight check within `radiusM`. */
export function checkPointVisibility2D(
  observer: Point2D,
  target: Point2D,
  occluders: readonly Occluder25D[],
  radiusM: number,
  options?: Visibility2DOptions,
): Visibility2DResult {
  const dx = target.x - observer.x;
  const dy = target.y - observer.y;
  const distanceM = Math.hypot(dx, dy);
  if (distanceM > radiusM + 1e-6) {
    return { visible: false, distanceM, blockingOccluderId: null, blockingDistanceM: null };
  }
  if (distanceM <= EPS) {
    return { visible: true, distanceM: 0, blockingOccluderId: null, blockingDistanceM: null };
  }

  const ux = dx / distanceM;
  const uy = dy / distanceM;
  const eyeHeightM = options?.eyeHeightM ?? DEFAULT_EYE_HEIGHT_M;
  const exclude = options?.excludeOccluderIds ? new Set(options.excludeOccluderIds) : undefined;
  const { segments } = activeSegments(observer, occluders, distanceM, eyeHeightM, exclude);

  let bestT = Infinity;
  let blocker: string | null = null;
  for (const seg of segments) {
    const t = raySegmentIntersect(observer.x, observer.y, ux, uy, seg.ax, seg.ay, seg.bx, seg.by);
    if (t !== null && t > 1e-4 && t < distanceM - 1e-4 && t < bestT) {
      bestT = t;
      blocker = seg.occluderId;
    }
  }

  if (blocker !== null) {
    return { visible: false, distanceM, blockingOccluderId: blocker, blockingDistanceM: bestT };
  }
  return { visible: true, distanceM, blockingOccluderId: null, blockingDistanceM: null };
}

/**
 * Exact brute-force 2.5D vertical line-of-sight check for tall targets and sloped terrain.
 */
export function checkReferenceVisibility25D(
  observer: Point2D & { readonly eyeHeightM?: number; readonly groundElevationM?: number },
  target: Visibility25DTarget,
  occluders: readonly Occluder25D[],
  radiusM: number,
  options?: { readonly minClearanceDeg?: number; readonly defaultOccluderHeightM?: number },
): Visibility25DResult {
  const dx = target.x - observer.x;
  const dy = target.y - observer.y;
  const distanceM = Math.hypot(dx, dy);
  const obsGroundZ = observer.groundElevationM ?? 0;
  const eyeZ = obsGroundZ + (observer.eyeHeightM ?? DEFAULT_EYE_HEIGHT_M);
  const targetGroundZ = target.groundElevationM ?? obsGroundZ;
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
  const eyeHeightM = observer.eyeHeightM ?? DEFAULT_EYE_HEIGHT_M;
  const defaultOccluderHeightM = options?.defaultOccluderHeightM ?? DEFAULT_OCCLUDER_HEIGHT_M;
  const exclude = target.occluderId ? new Set([target.occluderId]) : undefined;
  const { segments } = activeSegments(observer, occluders, distanceM, eyeHeightM, exclude, obsGroundZ);

  let maxObsAngleDeg = -Infinity;
  let worstBlockerId: string | null = null;

  for (const seg of segments) {
    const t = raySegmentIntersect(observer.x, observer.y, ux, uy, seg.ax, seg.ay, seg.bx, seg.by);
    if (t === null || t <= 1e-4 || t >= distanceM - 1e-4) continue;
    const effectiveH = seg.heightM > 0 ? seg.heightM : defaultOccluderHeightM;
    const obsTopZ = seg.baseElevationM + effectiveH;
    const obsAngleDeg = (Math.atan2(obsTopZ - eyeZ, t) * 180) / Math.PI;
    if (obsAngleDeg > maxObsAngleDeg) {
      maxObsAngleDeg = obsAngleDeg;
      worstBlockerId = seg.occluderId;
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

/**
 * Independent brute-force 2.5D skyline elevation profile and trigonometric
 * Sky View Factor (`cos²(β)`) reference oracle.
 */
export function computeReferenceSkylineProfile(
  observer: Point2D,
  occluders: readonly Occluder25D[],
  options?: SkylineProfileOptions,
): SkylineProfileResult {
  if (!Number.isFinite(observer.x) || !Number.isFinite(observer.y)) {
    throw new RangeError(`observer coordinates must be finite, got (${observer.x}, ${observer.y})`);
  }
  const radiusM = options?.radiusM ?? options?.farRadiusM ?? DEFAULT_FAR_RADIUS_M;
  if (!Number.isFinite(radiusM) || radiusM <= 0) {
    throw new RangeError(`radiusM must be finite and > 0, got ${radiusM}`);
  }
  const eyeHeightM = options?.eyeHeightM ?? DEFAULT_EYE_HEIGHT_M;
  if (!Number.isFinite(eyeHeightM) || eyeHeightM < 0) {
    throw new RangeError(`eyeHeightM must be finite and >= 0, got ${eyeHeightM}`);
  }
  const observerGroundElevationM = options?.observerGroundElevationM ?? 0;
  if (!Number.isFinite(observerGroundElevationM)) {
    throw new RangeError(`observerGroundElevationM must be finite, got ${observerGroundElevationM}`);
  }
  const defaultOccluderHeightM = options?.defaultOccluderHeightM ?? DEFAULT_OCCLUDER_HEIGHT_M;
  if (!Number.isFinite(defaultOccluderHeightM) || defaultOccluderHeightM <= 0) {
    throw new RangeError(`defaultOccluderHeightM must be finite and > 0, got ${defaultOccluderHeightM}`);
  }
  const fovDeg = options?.fovDeg ?? 360;
  if (!Number.isFinite(fovDeg) || fovDeg <= 0 || fovDeg > 360) {
    throw new RangeError(`fovDeg must be finite and in (0, 360], got ${fovDeg}`);
  }
  const isPartial = fovDeg < 360;
  if (isPartial) {
    if (options?.facingAzimuthDeg === undefined || !Number.isFinite(options.facingAzimuthDeg)) {
      throw new RangeError(
        `facingAzimuthDeg must be provided and finite when fovDeg < 360, got ${options?.facingAzimuthDeg}`,
      );
    }
  } else if (options?.facingAzimuthDeg !== undefined && !Number.isFinite(options.facingAzimuthDeg)) {
    throw new RangeError(`facingAzimuthDeg must be finite when provided, got ${options.facingAzimuthDeg}`);
  }

  const facingAzimuthDeg =
    options?.facingAzimuthDeg !== undefined ? ((options.facingAzimuthDeg % 360) + 360) % 360 : 0;
  const defaultRays = isPartial ? Math.max(12, Math.ceil(fovDeg) + 1) : DEFAULT_RAY_COUNT;
  const minRays = isPartial ? 3 : 36;
  const rawRayCount = options?.rayCount ?? defaultRays;
  if (!Number.isFinite(rawRayCount) || rawRayCount < minRays) {
    throw new RangeError(`rayCount must be finite and >= ${minRays}, got ${rawRayCount}`);
  }
  const rayCount = Math.floor(rawRayCount);

  const eyeZ = observerGroundElevationM + eyeHeightM;
  const { segments } = activeSegments(
    observer,
    occluders,
    radiusM,
    eyeHeightM,
    undefined,
    observerGroundElevationM,
    options?.groundElevationAt,
  );

  const azimuthsDeg = new Float64Array(rayCount);
  const elevationAnglesDeg = new Float64Array(rayCount);
  const blockingDistancesM = new Float64Array(rayCount);
  const blockingOccluderIds: (string | null)[] = new Array(rayCount);

  const startCompassDeg = facingAzimuthDeg - fovDeg * 0.5;
  const stepCompassDeg = isPartial ? fovDeg / (rayCount - 1) : 360 / rayCount;

  let svfSum = 0;
  let elevSum = 0;
  let maxElevationDeg = 0;
  let maxElevationAzimuthDeg = isPartial ? facingAzimuthDeg : 0;
  let tallestBlockerId: string | null = null;

  for (let k = 0; k < rayCount; k += 1) {
    const azDeg = isPartial ? (((startCompassDeg + stepCompassDeg * k) % 360) + 360) % 360 : stepCompassDeg * k;
    const theta = compassDegToMathRad(azDeg);
    const dx = Math.cos(theta);
    const dy = Math.sin(theta);

    let bestDeg = 0;
    let bestDist = Infinity;
    let bestId: string | null = null;

    for (const seg of segments) {
      const t = raySegmentIntersect(observer.x, observer.y, dx, dy, seg.ax, seg.ay, seg.bx, seg.by);
      if (t === null || t <= 1e-4 || t > radiusM + 1e-6) continue;
      const effectiveH = seg.heightM > 0 ? seg.heightM : defaultOccluderHeightM;
      const obsTopZ = seg.baseElevationM + effectiveH;
      if (obsTopZ <= eyeZ) continue;
      const elevDeg = (Math.atan2(obsTopZ - eyeZ, t) * 180) / Math.PI;
      if (elevDeg > bestDeg) {
        bestDeg = elevDeg;
        bestDist = t;
        bestId = seg.occluderId;
      }
    }

    azimuthsDeg[k] = azDeg;
    elevationAnglesDeg[k] = bestDeg;
    blockingDistancesM[k] = bestDist;
    blockingOccluderIds[k] = bestId;

    const w = isPartial && (k === 0 || k === rayCount - 1) ? 0.5 : 1.0;
    const cosElev = Math.cos((bestDeg * Math.PI) / 180);
    svfSum += w * cosElev * cosElev;
    elevSum += w * bestDeg;

    if (bestDeg > maxElevationDeg) {
      maxElevationDeg = bestDeg;
      maxElevationAzimuthDeg = azDeg;
      tallestBlockerId = bestId;
    }
  }

  const weightDenom = isPartial ? rayCount - 1 : rayCount;
  return {
    observer,
    eyeElevationM: eyeZ,
    radiusM,
    fovDeg,
    ...(isPartial ? { facingAzimuthDeg } : {}),
    raysCast: rayCount,
    azimuthsDeg,
    elevationAnglesDeg,
    blockingDistancesM,
    blockingOccluderIds,
    skyViewFactor: Math.max(0, Math.min(1, svfSum / weightDenom)),
    meanElevationDeg: elevSum / weightDenom,
    maxElevationDeg,
    maxElevationAzimuthDeg,
    tallestBlockerId,
  };
}

/**
 * Geometric property invariant checker for any dual-range isovist implementation
 * (full 360° or directional partial-FOV sectors).
 *
 * Verifies radial clamping, zero wall-piercing, CCW azimuth monotonicity,
 * Shoelace area consistency, openness bounds, and exact dual-range nesting
 * (`near ⊆ far`). Returns an empty array when all invariants pass.
 */
export function checkIsovistInvariants(
  observer: Point2D,
  occluders: readonly Occluder25D[],
  nearIsovist: Pick<
    IsovistPolygon,
    "radiusM" | "vertices" | "areaM2" | "opennessRatio" | "maxSightlineM" | "fovDeg" | "facingAzimuthDeg"
  >,
  farIsovist: Pick<
    IsovistPolygon,
    "radiusM" | "vertices" | "areaM2" | "opennessRatio" | "maxSightlineM" | "fovDeg" | "facingAzimuthDeg"
  >,
  options?: { readonly eyeHeightM?: number },
): string[] {
  const failures: string[] = [];
  const eyeHeightM = options?.eyeHeightM ?? DEFAULT_EYE_HEIGHT_M;

  if (nearIsovist.radiusM > farIsovist.radiusM) {
    failures.push(`range order invalid: near.radiusM=${nearIsovist.radiusM} > far.radiusM=${farIsovist.radiusM}`);
  }
  const nearFov = nearIsovist.fovDeg ?? 360;
  const farFov = farIsovist.fovDeg ?? 360;
  if (Math.abs(nearFov - farFov) > 1e-6) {
    failures.push(`fov mismatch: near.fovDeg=${nearFov} != far.fovDeg=${farFov}`);
  }

  const checkSingle = (
    label: string,
    iso: Pick<
      IsovistPolygon,
      "radiusM" | "vertices" | "areaM2" | "opennessRatio" | "maxSightlineM" | "fovDeg" | "facingAzimuthDeg"
    >,
  ): void => {
    if (iso.vertices.length < 3) {
      failures.push(`${label}: fewer than 3 vertices (${iso.vertices.length})`);
      return;
    }
    const fovDeg = iso.fovDeg ?? 360;
    const isPartial = fovDeg < 360;
    const { segments } = activeSegments(observer, occluders, iso.radiusM, eyeHeightM);
    const angles: number[] = [];

    let startIdx = 0;
    if (isPartial) {
      const apex = iso.vertices[0]!;
      if (!Number.isFinite(apex.x) || !Number.isFinite(apex.y)) {
        failures.push(`${label}: non-finite observer apex vertex at index 0`);
        return;
      }
      const apexDist = Math.hypot(apex.x - observer.x, apex.y - observer.y);
      if (apexDist > 1e-4) {
        failures.push(`${label}: partial-FOV vertices[0] must be observer apex (off by ${apexDist.toFixed(4)}m)`);
      }
      startIdx = 1;
    }

    for (let i = startIdx; i < iso.vertices.length; i += 1) {
      const v = iso.vertices[i]!;
      if (!Number.isFinite(v.x) || !Number.isFinite(v.y)) {
        failures.push(`${label}: non-finite vertex at index ${i}`);
        return;
      }
      const dx = v.x - observer.x;
      const dy = v.y - observer.y;
      const dist = Math.hypot(dx, dy);
      if (dist > iso.radiusM + 1e-4) {
        failures.push(`${label}: vertex ${i} distance ${dist.toFixed(3)}m exceeds radiusM=${iso.radiusM}`);
      }
      if (dist > 1e-4) {
        angles.push(Math.atan2(dy, dx));
        const ux = dx / dist;
        const uy = dy / dist;
        for (const seg of segments) {
          const t = raySegmentIntersect(observer.x, observer.y, ux, uy, seg.ax, seg.ay, seg.bx, seg.by);
          if (t !== null && t > 1e-3 && t < dist - 1e-3) {
            failures.push(
              `${label}: vertex ${i} (${dist.toFixed(2)}m) pierces occluder ${seg.occluderId} at ${t.toFixed(2)}m`,
            );
            break;
          }
        }
      }
    }

    if (isPartial) {
      if (iso.facingAzimuthDeg === undefined || !Number.isFinite(iso.facingAzimuthDeg)) {
        failures.push(`${label}: partial-FOV polygon missing finite facingAzimuthDeg`);
      } else if (angles.length >= 2) {
        const centerRad = compassDegToMathRad(iso.facingAzimuthDeg);
        const halfRad = ((fovDeg * Math.PI) / 180) * 0.5;
        let prevRel = normalizeAngleRad(angles[0]! - centerRad);
        if (Math.abs(prevRel) > halfRad + 1e-3) {
          failures.push(`${label}: ray 0 relative angle ${prevRel.toFixed(4)} rad outside [-${halfRad.toFixed(4)}, ${halfRad.toFixed(4)}]`);
        }
        for (let i = 1; i < angles.length; i += 1) {
          const rel = normalizeAngleRad(angles[i]! - centerRad);
          if (Math.abs(rel) > halfRad + 1e-3) {
            failures.push(
              `${label}: ray ${i} relative angle ${rel.toFixed(4)} rad outside [-${halfRad.toFixed(4)}, ${halfRad.toFixed(4)}]`,
            );
            break;
          }
          if (rel < prevRel - 1e-5) {
            failures.push(
              `${label}: non-monotonic sector azimuth at ray ${i} (${rel.toFixed(4)} < ${prevRel.toFixed(4)})`,
            );
            break;
          }
          prevRel = rel;
        }
      }
    } else if (angles.length >= 3) {
      let totalTurn = 0;
      for (let i = 0; i < angles.length; i += 1) {
        const cur = angles[i]!;
        const next = angles[(i + 1) % angles.length]!;
        let step = next - cur;
        if (step < -1e-6) step += TWO_PI;
        else if (step < 0) step = 0;
        if (step >= Math.PI - 1e-6) {
          failures.push(`${label}: non-monotonic azimuth step at vertex ${i} (step=${step.toFixed(4)} rad)`);
          break;
        }
        totalTurn += step;
      }
      if (Math.abs(totalTurn - TWO_PI) > 1e-3) {
        failures.push(`${label}: total CCW azimuth winding ${totalTurn.toFixed(4)} != 2*PI`);
      }
    }

    const maxArea = (fovDeg / 360) * Math.PI * iso.radiusM * iso.radiusM;
    const computedArea = ringArea2D(iso.vertices);
    if (!Number.isFinite(iso.areaM2) || iso.areaM2 < 0 || iso.areaM2 > maxArea + 1e-2) {
      failures.push(`${label}: areaM2=${iso.areaM2} outside [0, ${maxArea.toFixed(2)}]`);
    } else if (Math.abs(iso.areaM2 - computedArea) > Math.max(1.0, computedArea * 1e-3)) {
      failures.push(
        `${label}: areaM2=${iso.areaM2.toFixed(2)} disagrees with ringArea2D=${computedArea.toFixed(2)}`,
      );
    }
    const expectedOpenness = Math.max(0, Math.min(1, iso.areaM2 / maxArea));
    if (!Number.isFinite(iso.opennessRatio) || iso.opennessRatio < 0 || iso.opennessRatio > 1 + 1e-6) {
      failures.push(`${label}: opennessRatio=${iso.opennessRatio} outside [0, 1]`);
    } else if (Math.abs(iso.opennessRatio - expectedOpenness) > 1e-4) {
      failures.push(
        `${label}: opennessRatio=${iso.opennessRatio.toFixed(5)} disagrees with areaM2/maxArea=${expectedOpenness.toFixed(5)}`,
      );
    }
    if (!Number.isFinite(iso.maxSightlineM) || iso.maxSightlineM < 0 || iso.maxSightlineM > iso.radiusM + 1e-4) {
      failures.push(`${label}: maxSightlineM=${iso.maxSightlineM} outside [0, ${iso.radiusM}]`);
    }
  };

  checkSingle("near", nearIsovist);
  checkSingle("far", farIsovist);

  if (nearIsovist.areaM2 > farIsovist.areaM2 + 1e-2) {
    failures.push(
      `nesting violated: near.areaM2(${nearIsovist.areaM2.toFixed(2)}) > far.areaM2(${farIsovist.areaM2.toFixed(2)})`,
    );
  }
  if (nearIsovist.maxSightlineM > farIsovist.maxSightlineM + 1e-3) {
    failures.push(
      `nesting violated: near.maxSightlineM(${nearIsovist.maxSightlineM.toFixed(2)}) > far.maxSightlineM(${farIsovist.maxSightlineM.toFixed(2)})`,
    );
  }

  if (nearIsovist.vertices.length >= 3 && farIsovist.vertices.length >= 3) {
    const farVerts = farIsovist.vertices;
    for (let i = 0; i < nearIsovist.vertices.length; i += 1) {
      const v = nearIsovist.vertices[i]!;
      const dx = v.x - observer.x;
      const dy = v.y - observer.y;
      const distNear = Math.hypot(dx, dy);
      if (distNear <= 1e-3) continue;
      if (pointInRing2D(v, farVerts)) continue;
      const ux = dx / distNear;
      const uy = dy / distNear;
      let maxHitFar = 0;
      for (let j = 0; j < farVerts.length; j += 1) {
        const a = farVerts[j]!;
        const b = farVerts[(j + 1) % farVerts.length]!;
        const t = raySegmentIntersect(observer.x, observer.y, ux, uy, a.x, a.y, b.x, b.y);
        if (t !== null && t > maxHitFar) maxHitFar = t;
      }
      if (distNear > maxHitFar + 0.15) {
        failures.push(
          `nesting violated: near vertex ${i} (${distNear.toFixed(2)}m) extends beyond far boundary (${maxHitFar.toFixed(2)}m)`,
        );
        break;
      }
    }
  }

  return failures;
}
