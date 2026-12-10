/**
 * Public type definitions for `@kviria/isovist`.
 *
 * Coordinate convention:
 * - Local 2D Cartesian meters (`+x` = East, `+y` = North).
 * - Compass azimuths use clockwise bearings in `[0, 360)` (`0°` = North, `90°` = East).
 */

/** A 2D point in local Cartesian meters (`+x` = East, `+y` = North). */
export interface Point2D {
  readonly x: number;
  readonly y: number;
}

/** A WGS84 geographic coordinate pair in decimal degrees. */
export interface LonLat {
  readonly lng: number;
  readonly lat: number;
}

/**
 * A 2.5D urban occluder (typically a building footprint extruded vertically).
 */
export interface Occluder25D {
  /** Unique identifier for this occluder. */
  readonly id: string;
  /** Exterior polygon ring in local meters (optional duplicate closing vertex is handled automatically). */
  readonly ring: readonly Point2D[];
  /** Optional interior hole rings in local meters (e.g., open courtyards inside perimeter buildings). */
  readonly holes?: readonly (readonly Point2D[])[];
  /**
   * Above-ground height in meters.
   *
   * - Positive values below `eyeHeightM` do not block horizontal pedestrian sightlines.
   * - `<= 0` (unknown height) conservatively blocks horizontal sightlines and uses
   *   `defaultOccluderHeightM` (default `10 m`) for 2.5D vertical skyline checks.
   */
  readonly heightM: number;
  /** Optional bare-earth ground elevation in meters above sea level or a local datum. */
  readonly baseElevationM?: number;
}

/** Computed 2D isovist (visibility polygon) clipped to a radial horizon. */
export interface IsovistPolygon {
  /** Maximum radial sightline distance in meters. */
  readonly radiusM: number;
  /** Observer coordinates in local meters. */
  readonly observer: Point2D;
  /** Ordered CCW boundary vertices of the visibility polygon in local meters. */
  readonly vertices: readonly Point2D[];
  /** Visible area in square meters (`0 <= areaM2 <= (fovDeg / 360) * π * radiusM²`). */
  readonly areaM2: number;
  /** Normalized visual openness (`areaM2 / ((fovDeg / 360) * π * radiusM²)` in `[0, 1]`). */
  readonly opennessRatio: number;
  /** Longest unobstructed sightline distance in meters (`<= radiusM`). */
  readonly maxSightlineM: number;
  /** Compass bearing (`0°` = North, `90°` = East, clockwise in `[0, 360)`) of the longest sightline. */
  readonly dominantVistaAzimuthDeg: number;
  /** IDs of occluders that strictly contained the observer and were excluded so sightlines remain well-defined. */
  readonly observerInsideOccluderIds: readonly string[];
  /** Field-of-view angular width in degrees (`(0, 360)`). Present only for directional partial-FOV sectors. */
  readonly fovDeg?: number;
  /** Center compass bearing in degrees (`[0, 360)`) when `fovDeg < 360`. */
  readonly facingAzimuthDeg?: number;
}

/** Classification of a 2.5D vertical line-of-sight query. */
export type Visibility25DClass =
  | "directly_visible"
  | "visible_above_skyline"
  | "occluded"
  | "out_of_range";

/** Target specification for a 2.5D vertical skyline visibility query. */
export interface Visibility25DTarget {
  readonly x: number;
  readonly y: number;
  /** Target height above its local ground level in meters. */
  readonly heightM: number;
  /** Optional bare-earth ground elevation at the target in meters. Defaults to `observerGroundElevationM`. */
  readonly groundElevationM?: number;
  /** Optional occluder ID to exclude (prevents the target's own footprint from self-blocking). */
  readonly occluderId?: string;
}

/** Result of a 2.5D vertical line-of-sight query. */
export interface Visibility25DResult {
  readonly visibility: Visibility25DClass;
  /** Horizontal distance from observer to target in meters. */
  readonly distanceM: number;
  /** Vertical elevation angle (degrees above horizontal) to the top of the target. */
  readonly targetTopAngleDeg: number;
  /** Highest vertical obstruction angle (degrees) cast by any intervening occluder, or `null` if unobstructed. */
  readonly maxObstructionAngleDeg: number | null;
  /** Visible vertical height of the target clearing intervening rooftops in meters (`0` if occluded or out of range). */
  readonly visibleHeightM: number;
  /** ID of the occluder casting the highest obstruction angle along the sightline, or `null` if unobstructed. */
  readonly blockingOccluderId: string | null;
}

/** Options for building a reusable visibility spatial index around an observer. */
export interface VisibilityIndexOptions {
  /** Maximum radial distance of occluders to index, in meters. Default: `500`. */
  readonly farRadiusM?: number;
  /** Observer eye height above local ground, in meters. Default: `1.7`. */
  readonly eyeHeightM?: number;
  /** Bare-earth ground elevation at the observer, in meters. Default: `0`. */
  readonly observerGroundElevationM?: number;
  /**
   * Optional lazy terrain callback returning bare-earth elevation (meters) at `(x, y)`.
   * Evaluated only for occluders actually intersected by a 2.5D sightline.
   */
  readonly groundElevationAt?: (x: number, y: number) => number;
  /** Fallback height (meters) used in 2.5D skyline checks for occluders with `heightM <= 0`. Default: `10`. */
  readonly defaultOccluderHeightM?: number;
}

/** Options for single-pass dual-range 2D isovist computation. */
export interface DualIsovistOptions extends VisibilityIndexOptions {
  /** Near-horizon radius in meters (`0 < nearRadiusM <= farRadiusM`). Default: `250`. */
  readonly nearRadiusM?: number;
  /**
   * Number of uniformly spaced horizon rays (`>= 36` for 360°, `>= 3` for partial FOV).
   * Default: `360` (1° spacing) for 360°, or `Math.max(12, Math.ceil(fovDeg) + 1)` for partial FOV.
   */
  readonly rayCount?: number;
  /**
   * Angular field-of-view width in degrees in `(0, 360]`.
   * When `< 360`, `facingAzimuthDeg` is required and the visibility polygon is a
   * directional sector anchored at `observer` (`vertices[0] = observer`).
   * Default: `360` (omnidirectional).
   */
  readonly fovDeg?: number;
  /**
   * Center compass bearing in degrees (`0°` = North, `90°` = East, clockwise).
   * Required when `fovDeg < 360`; normalized into `[0, 360)`.
   */
  readonly facingAzimuthDeg?: number;
}

/** Options for single-range 2D isovist computation. */
export interface SingleIsovistOptions extends Omit<VisibilityIndexOptions, "farRadiusM"> {
  /** Maximum radial sightline distance in meters (`> 0`). Default: `500`. */
  readonly radiusM?: number;
  /**
   * Number of uniformly spaced horizon rays (`>= 36` for 360°, `>= 3` for partial FOV).
   * Default: `360` (1° spacing) for 360°, or `Math.max(12, Math.ceil(fovDeg) + 1)` for partial FOV.
   */
  readonly rayCount?: number;
  /**
   * Angular field-of-view width in degrees in `(0, 360]`.
   * When `< 360`, `facingAzimuthDeg` is required and the visibility polygon is a
   * directional sector anchored at `observer` (`vertices[0] = observer`).
   * Default: `360` (omnidirectional).
   */
  readonly fovDeg?: number;
  /**
   * Center compass bearing in degrees (`0°` = North, `90°` = East, clockwise).
   * Required when `fovDeg < 360`; normalized into `[0, 360)`.
   */
  readonly facingAzimuthDeg?: number;
}

/** Options for a 2.5D skyline visibility check. */
export interface Visibility25DOptions {
  /** Optional radial limit override in meters. Defaults to `index.farRadiusM`. */
  readonly radiusM?: number;
  /** Minimum vertical angular clearance (degrees) required above intervening rooftops to count as visible above skyline. Default: `1.0`. */
  readonly minClearanceDeg?: number;
}

/** Active pre-filtered occluder stored inside a `SpatialVisibilityIndex`. */
export interface IndexedOccluder {
  readonly id: string;
  readonly heightM: number;
  baseElevationM: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly ring: readonly Point2D[];
  readonly holes?: readonly (readonly Point2D[])[];
}

/** Internal uniform grid built lazily for O(sqrt(N)) Amanatides-Woo 2D Grid DDA traversal. */
export interface OccluderGrid {
  readonly cellM: number;
  readonly dim: number;
  readonly originX: number;
  readonly originY: number;
  readonly buckets: readonly number[][];
  readonly stamp: Int32Array;
  stampTick: number;
}

/** Reusable spatial index around an observer for fast 2.5D skyline queries. */
export interface SpatialVisibilityIndex {
  readonly observer: Point2D;
  readonly eyeHeightM: number;
  readonly observerGroundElevationM: number;
  readonly groundElevationAt?: (x: number, y: number) => number;
  readonly defaultOccluderHeightM: number;
  readonly farRadiusM: number;
  readonly occluders: readonly IndexedOccluder[];
  readonly observerInsideOccluderIds: readonly string[];
  readonly totalSegments: number;
  readonly buildingsEvaluated: number;
  /** Lazily constructed 2D uniform grid for Amanatides-Woo DDA traversal. */
  grid?: OccluderGrid;
}

/** Output of a single-pass dual-range 2D isovist computation. */
export interface DualIsovistResult {
  /** Near-range visibility polygon (`near ⊆ far` guaranteed by construction). */
  readonly near: IsovistPolygon;
  /** Far-range visibility polygon. */
  readonly far: IsovistPolygon;
  /** Spatial index ready for immediate 2.5D skyline queries via `checkVisibility25D`. */
  readonly index: SpatialVisibilityIndex;
  /** Visible angular width (degrees) subtended by each visible occluder on the far horizon, keyed by `occluder.id`. */
  readonly visibleArcDegById: ReadonlyMap<string, number>;
  /** Nearest-wall distances for each uniformly spaced ray, aligned 1:1 with `rayAnglesRad`. */
  readonly rayBestT: Float64Array;
  /** Mathematical ray angles in radians in `[-π, π)`, aligned 1:1 with `rayBestT`. */
  readonly rayAnglesRad: Float64Array;
  /** Number of rays cast in the horizon buffer. */
  readonly raysCast: number;
}

/** Output of a single-range 2D isovist computation. */
export interface SingleIsovistResult {
  readonly isovist: IsovistPolygon;
  readonly index: SpatialVisibilityIndex;
  readonly visibleArcDegById: ReadonlyMap<string, number>;
  readonly rayBestT: Float64Array;
  readonly rayAnglesRad: Float64Array;
  readonly raysCast: number;
}

/** Options for computing a 2.5D skyline elevation profile and Sky View Factor (SVF). */
export interface SkylineProfileOptions extends VisibilityIndexOptions {
  /** Optional radial distance override in meters (defaults to `index.farRadiusM` or `farRadiusM`). */
  readonly radiusM?: number;
  /**
   * Number of uniformly spaced azimuth samples (`>= 36` for 360°, `>= 3` for partial FOV).
   * Default: `360` (1° spacing) for 360°, or `Math.max(12, Math.ceil(fovDeg) + 1)` for partial FOV.
   */
  readonly rayCount?: number;
  /** Optional angular field-of-view width in degrees in `(0, 360]`. Default: `360`. */
  readonly fovDeg?: number;
  /** Center compass bearing in degrees (`0°` = North, `90°` = East, clockwise), required when `fovDeg < 360`. */
  readonly facingAzimuthDeg?: number;
}

/** Result of a 2.5D horizon skyline elevation profile and Sky View Factor (SVF) computation. */
export interface SkylineProfileResult {
  /** Observer coordinates in local meters. */
  readonly observer: Point2D;
  /** Observer eye elevation above datum (`observerGroundElevationM + eyeHeightM`), in meters. */
  readonly eyeElevationM: number;
  /** Maximum radial distance evaluated, in meters. */
  readonly radiusM: number;
  /** Field-of-view angular width evaluated, in degrees (`360` for full horizon). */
  readonly fovDeg: number;
  /** Center compass bearing in degrees (`[0, 360)`) when `fovDeg < 360`. */
  readonly facingAzimuthDeg?: number;
  /** Number of azimuth rays evaluated. */
  readonly raysCast: number;
  /**
   * Compass bearings in degrees (`[0, 360)`), ordered clockwise:
   * `0° -> 360° - step` for 360°, or left-to-right `facing - fov/2 -> facing + fov/2` for partial FOV.
   */
  readonly azimuthsDeg: Float64Array;
  /** Maximum vertical skyline obstruction angle above the horizontal plane at each azimuth, in degrees (`[0, 90]`). */
  readonly elevationAnglesDeg: Float64Array;
  /** Horizontal distance in meters to the skyline-defining occluder at each azimuth (`Infinity` for unobstructed sky). */
  readonly blockingDistancesM: Float64Array;
  /** ID of the occluder defining the skyline peak at each azimuth, or `null` for unobstructed sky. */
  readonly blockingOccluderIds: readonly (string | null)[];
  /**
   * Analytical Sky View Factor (SVF) in `[0, 1]` over the evaluated horizon:
   * `(1 / span) * ∫ cos²(β(θ)) dθ = mean(1 / (1 + tan²(β_i)))`.
   * Equals `1.0` for completely open sky and `0.0` for a fully enclosed zenith.
   */
  readonly skyViewFactor: number;
  /** Mean skyline obstruction angle across the evaluated horizon, in degrees. */
  readonly meanElevationDeg: number;
  /** Peak skyline obstruction angle across the evaluated horizon, in degrees (`[0, 90]`). */
  readonly maxElevationDeg: number;
  /** Compass bearing in degrees of the peak skyline obstruction (`0` or `facingAzimuthDeg` when unobstructed). */
  readonly maxElevationAzimuthDeg: number;
  /** ID of the occluder casting `maxElevationDeg`, or `null` when unobstructed. */
  readonly tallestBlockerId: string | null;
}

/** Options for computing Benedikt (1979) space syntax isovist metrics. */
export interface IsovistMetricsOptions {
  /**
   * Minimum radial jump `|r_b - r_a|` in meters between consecutive boundary vertices
   * to qualify as an occluding radial shadow edge. Default: `2.0`.
   */
  readonly occlusivityJumpM?: number;
  /**
   * Minimum radial alignment ratio `|r_b - r_a| / edgeLength` in `(0, 1]` required for
   * an occluding radial edge. Default: `0.92`.
   */
  readonly occlusivityAlignment?: number;
}

/** Benedikt (1979) & space syntax geometric metrics derived from an `IsovistPolygon`. */
export interface IsovistMetrics {
  /** Visible polygon area in square meters (`A`). */
  readonly areaM2: number;
  /** Normalized visual openness ratio in `[0, 1]`. */
  readonly opennessRatio: number;
  /** Total closed boundary perimeter in meters (`P`). */
  readonly perimeterM: number;
  /** Isoperimetric compactness / circularity (`4π A / P²`, clamped to `[0, 1]`). */
  readonly compactness: number;
  /**
   * Benedikt occlusivity in meters: total length of non-physical radial shadow edges
   * where the visibility boundary jumps past an occluder corner into deeper space
   * (excluding observer-anchored frustum legs on partial-FOV sectors).
   */
  readonly occlusivityM: number;
  /** Area-weighted geometric centroid (center of mass) of the visibility polygon in local meters. */
  readonly centroid: Point2D;
  /** Visual drift in meters: Euclidean distance from `observer` to `centroid`. */
  readonly driftM: number;
  /** Compass bearing (`0°` = North, `90°` = East, `[0, 360)`) from `observer` toward `centroid` (`0` when `driftM === 0`). */
  readonly driftAzimuthDeg: number;
  /** Minimum sightline distance across boundary ray endpoints, in meters. */
  readonly minSightlineM: number;
  /** Mean sightline distance across boundary ray endpoints, in meters. */
  readonly meanSightlineM: number;
  /** Maximum sightline distance across boundary ray endpoints, in meters. */
  readonly maxSightlineM: number;
  /** Population standard deviation of sightline distances across boundary ray endpoints, in meters. */
  readonly radialStdDevM: number;
}

/** A single ray sample emitted by the brute-force reference oracle. */
export interface IsovistRaySample {
  /** Mathematical angle in radians in `[-π, π)` (`atan2(dy, dx)`). */
  readonly angleRad: number;
  /** Clipped sightline distance in meters (`0 <= distanceM <= radiusM`). */
  readonly distanceM: number;
  /** Endpoint coordinate on the visibility boundary. */
  readonly point: Point2D;
  /** Blocking occluder ID, or `null` when reaching the full `radiusM` horizon. */
  readonly hitOccluderId: string | null;
}

/** Output of the independent brute-force reference isovist oracle. */
export interface ReferenceIsovist extends IsovistPolygon {
  readonly rays: readonly IsovistRaySample[];
}

/** Options for the brute-force reference isovist oracle. */
export interface ReferenceIsovistOptions {
  readonly rayCount?: number;
  readonly eyeHeightM?: number;
  readonly includeVertexRays?: boolean;
  /** Optional angular field-of-view width in degrees in `(0, 360]`. Default: `360`. */
  readonly fovDeg?: number;
  /** Center compass bearing in degrees (`[0, 360)`), required when `fovDeg < 360`. */
  readonly facingAzimuthDeg?: number;
}

/** Result of an exact brute-force 2D point-to-point line-of-sight query. */
export interface Visibility2DResult {
  readonly visible: boolean;
  readonly distanceM: number;
  readonly blockingOccluderId: string | null;
  readonly blockingDistanceM: number | null;
}

/** Options for an exact brute-force 2D line-of-sight query. */
export interface Visibility2DOptions {
  readonly eyeHeightM?: number;
  readonly excludeOccluderIds?: readonly string[];
}

/** Minimal RFC 7946 GeoJSON structural types compatible with `@types/geojson` and MapLibre GL JS (zero external dependencies). */
export type GeoJSONPosition = number[];
export type ReadonlyGeoJSONPosition = readonly number[];

export interface GeoJSONPoint {
  type: "Point";
  coordinates: GeoJSONPosition;
}

export interface GeoJSONPolygon {
  type: "Polygon";
  coordinates: GeoJSONPosition[][];
}

export interface GeoJSONMultiPolygon {
  type: "MultiPolygon";
  coordinates: GeoJSONPosition[][][];
}

export type GeoJSONGeometry = GeoJSONPoint | GeoJSONPolygon | GeoJSONMultiPolygon | { type: string };

export interface GeoJSONFeature<G extends GeoJSONGeometry = GeoJSONGeometry> {
  type: "Feature";
  id?: string | number;
  geometry: G;
  properties: Record<string, unknown>;
}

export interface GeoJSONFeatureCollection<G extends GeoJSONGeometry = GeoJSONGeometry> {
  type: "FeatureCollection";
  features: GeoJSONFeature<G>[];
}

/** Permissive read-only GeoJSON input types accepted by `occludersFromGeoJSON`. */
export interface GeoJSONInputPolygon {
  readonly type: "Polygon";
  readonly coordinates: readonly (readonly ReadonlyGeoJSONPosition[])[];
}

export interface GeoJSONInputMultiPolygon {
  readonly type: "MultiPolygon";
  readonly coordinates: readonly (readonly (readonly ReadonlyGeoJSONPosition[])[])[];
}

export type GeoJSONInputGeometry =
  | GeoJSONInputPolygon
  | GeoJSONInputMultiPolygon
  | { readonly type: string; readonly coordinates?: unknown; readonly geometries?: unknown };

export interface GeoJSONInputFeature<G extends GeoJSONInputGeometry = GeoJSONInputGeometry> {
  readonly type: "Feature";
  readonly id?: string | number | null;
  readonly geometry: G | null;
  readonly properties: Readonly<Record<string, unknown>> | null;
}

export interface GeoJSONInputFeatureCollection<G extends GeoJSONInputGeometry = GeoJSONInputGeometry> {
  readonly type: "FeatureCollection";
  readonly features: readonly GeoJSONInputFeature<G>[];
}

/** Tangent-plane equirectangular projection centered at an urban origin. */
export interface LocalProjection {
  readonly origin: LonLat;
  /** Project WGS84 `(lng, lat)` in decimal degrees to local Cartesian meters `(x, y)`. */
  project(lng: number, lat: number): Point2D;
  /** Unproject local Cartesian meters `(x, y)` back to WGS84 `{ lng, lat }`. */
  unproject(x: number, y: number): LonLat;
}

/** Options for converting GeoJSON building features into `Occluder25D[]`. */
export interface GeoJSONOccluderOptions {
  /** Assumed height per building floor when only `levels` / `building:levels` is present. Default: `3.2`. */
  readonly metersPerLevel?: number;
  /** Fallback height (meters) when no height property exists (`0` marks unknown height). Default: `0`. */
  readonly defaultHeightM?: number;
  /** Custom height extractor overriding default property lookup (`heightM`, `height`, `render_height`, `levels`). */
  readonly getHeight?: (feature: GeoJSONInputFeature) => number | null | undefined;
  /** Custom ground elevation extractor overriding default property lookup (`baseElevationM`, `elevation`). */
  readonly getBaseElevation?: (feature: GeoJSONInputFeature) => number | null | undefined;
  /** Custom ID extractor overriding `feature.id` / `properties.id`. */
  readonly getId?: (feature: GeoJSONInputFeature, index: number) => string;
}
