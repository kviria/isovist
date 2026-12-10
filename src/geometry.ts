/**
 * Low-level 2D computational geometry primitives shared by the fast visibility
 * kernel, brute-force reference oracle, and GeoJSON adapter.
 */

import type { Point2D } from "./types.js";

/** Floating-point geometric tolerance. */
export const EPS = 1e-9;
export const EPS_SQ = EPS * EPS;
export const TWO_PI = 2 * Math.PI;

/** Wrap an angle in radians into `[-π, π)`. */
export function normalizeAngleRad(rad: number): number {
  let out = rad;
  while (out >= Math.PI) out -= TWO_PI;
  while (out < -Math.PI) out += TWO_PI;
  return out;
}

/**
 * Convert a mathematical angle (`atan2(dy, dx)` in radians, `0` = East, CCW)
 * to a compass bearing in degrees (`0°` = North, `90°` = East, clockwise in `[0, 360)`).
 */
export function radToCompassDeg(rad: number): number {
  const deg = 90 - (rad * 180) / Math.PI;
  return ((deg % 360) + 360) % 360;
}

/**
 * Convert a compass bearing in degrees (`0°` = North, `90°` = East, clockwise)
 * to a mathematical angle in radians in `[-π, π)` (`atan2(dy, dx)`, `0` = East, CCW).
 */
export function compassDegToMathRad(deg: number): number {
  return normalizeAngleRad(((90 - deg) * Math.PI) / 180);
}

/**
 * Deduplicate consecutive identical vertices and strip a trailing closing vertex
 * equal to the first vertex. Returns an empty array if fewer than 3 unique corners remain.
 */
export function normalizeRing(ring: readonly Point2D[]): readonly Point2D[] {
  if (ring.length < 3) return [];
  const deduped: Point2D[] = [];
  for (let i = 0; i < ring.length; i += 1) {
    const pt = ring[i]!;
    if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return [];
    const prev = deduped[deduped.length - 1];
    if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) > EPS) {
      deduped.push(pt);
    }
  }
  while (
    deduped.length >= 2 &&
    Math.hypot(
      deduped[deduped.length - 1]!.x - deduped[0]!.x,
      deduped[deduped.length - 1]!.y - deduped[0]!.y,
    ) <= EPS
  ) {
    deduped.pop();
  }
  return deduped.length >= 3 ? deduped : [];
}

/**
 * Check whether a ring is already free of non-finite points, consecutive duplicates,
 * and a duplicate closing vertex — allowing the hot path to avoid copying valid rings.
 */
export function isNormalizedRing(ring: readonly Point2D[]): boolean {
  const n = ring.length;
  if (n < 3) return false;
  for (let i = 0; i < n; i += 1) {
    const cur = ring[i]!;
    if (!Number.isFinite(cur.x) || !Number.isFinite(cur.y)) return false;
    const next = ring[i + 1 === n ? 0 : i + 1]!;
    const dx = next.x - cur.x;
    const dy = next.y - cur.y;
    if (dx * dx + dy * dy <= EPS_SQ) return false;
  }
  return true;
}

/**
 * Fast 2D point-in-polygon check assuming `verts` is already normalized
 * (finite vertices, no consecutive duplicates or duplicate closing vertex).
 */
export function pointInNormalizedRing2D(pt: Point2D, verts: readonly Point2D[]): boolean {
  const n = verts.length;
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const a = verts[j]!;
    const b = verts[i]!;
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const apx = pt.x - a.x;
    const apy = pt.y - a.y;
    const lenSq = abx * abx + aby * aby;
    if (lenSq <= EPS_SQ) {
      if (apx * apx + apy * apy <= 1e-16) return true;
      continue;
    }
    const cross = Math.abs(abx * apy - aby * apx);
    if (cross <= 1e-8 * (Math.sqrt(lenSq) + 1)) {
      const dot = apx * abx + apy * aby;
      if (dot >= -1e-8 && dot <= lenSq + 1e-8) return true;
    }
    if ((a.y > pt.y) !== (b.y > pt.y) && pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Strict 2D point-in-polygon check (even-odd ray cast with exact segment boundary test).
 * Safe against consecutive duplicate vertices and closed RFC 7946 rings.
 */
export function pointInRing2D(pt: Point2D, ring: readonly Point2D[]): boolean {
  const verts = isNormalizedRing(ring) ? ring : normalizeRing(ring);
  return pointInNormalizedRing2D(pt, verts);
}

/**
 * Exact 2D ray-segment intersection.
 *
 * The ray starts at `(ox, oy)` in direction `(dx, dy)` (`t >= 0`), and the segment
 * runs from `(ax, ay)` to `(bx, by)` (`u ∈ [0, 1]`). Returns distance `t` along the ray,
 * or `null` when parallel or non-intersecting.
 */
export function raySegmentIntersect(
  ox: number,
  oy: number,
  dx: number,
  dy: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number | null {
  const sx = bx - ax;
  const sy = by - ay;
  const denom = dx * sy - dy * sx;
  if (Math.abs(denom) <= EPS) return null;
  const qpx = ax - ox;
  const qpy = ay - oy;
  const invDenom = 1 / denom;
  const t = (qpx * sy - qpy * sx) * invDenom;
  const u = (qpx * dy - qpy * dx) * invDenom;
  if (t >= -EPS && u >= -EPS && u <= 1 + EPS) {
    return t < 0 ? 0 : t;
  }
  return null;
}

/**
 * Point-in-polygon check assuming exterior `ring` and all `holes` are already normalized.
 */
export function pointInNormalizedPolygonWithHoles2D(
  pt: Point2D,
  ring: readonly Point2D[],
  holes?: readonly (readonly Point2D[])[],
): boolean {
  if (!pointInNormalizedRing2D(pt, ring)) return false;
  if (holes) {
    for (let i = 0; i < holes.length; i += 1) {
      if (pointInNormalizedRing2D(pt, holes[i]!)) return false;
    }
  }
  return true;
}

/**
 * Point-in-polygon check supporting optional interior hole rings (e.g., courtyards).
 * Returns `true` only when `pt` is inside `ring` and not inside any hole ring.
 */
export function pointInPolygonWithHoles2D(
  pt: Point2D,
  ring: readonly Point2D[],
  holes?: readonly (readonly Point2D[])[],
): boolean {
  if (!pointInRing2D(pt, ring)) return false;
  if (holes) {
    for (let i = 0; i < holes.length; i += 1) {
      if (pointInRing2D(pt, holes[i]!)) return false;
    }
  }
  return true;
}

/**
 * Signed Shoelace polygon area in square meters.
 * Positive values indicate counter-clockwise (CCW) winding; negative values indicate clockwise (CW) winding.
 */
export function signedRingArea2D(vertices: readonly Point2D[]): number {
  const n = vertices.length;
  if (n < 3) return 0;
  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    const a = vertices[i]!;
    const b = vertices[(i + 1) % n]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return sum * 0.5;
}

/** Shoelace polygon area in square meters (always non-negative). */
export function ringArea2D(vertices: readonly Point2D[]): number {
  return Math.abs(signedRingArea2D(vertices));
}
