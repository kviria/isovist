/**
 * Zero-dependency WGS84 GeoJSON <-> local metric projection adapters.
 *
 * Uses a local tangent-plane equirectangular projection centered on the observer
 * (accurate to < 0.1% over typical urban radii of <= 5 km).
 */

import { normalizeRing } from "./geometry.js";
import type {
  DualIsovistResult,
  GeoJSONFeature,
  GeoJSONFeatureCollection,
  GeoJSONInputFeature,
  GeoJSONInputFeatureCollection,
  GeoJSONInputMultiPolygon,
  GeoJSONInputPolygon,
  GeoJSONOccluderOptions,
  GeoJSONPoint,
  GeoJSONPolygon,
  IsovistPolygon,
  LocalProjection,
  LonLat,
  Occluder25D,
  Point2D,
  ReadonlyGeoJSONPosition,
} from "./types.js";

/** Mean meridional meters per degree of latitude (WGS84). */
export const METERS_PER_DEG_LAT = 111_320;

const DEG_TO_RAD = Math.PI / 180;
const DEFAULT_METERS_PER_LEVEL = 3.2;

/**
 * Create a local tangent-plane projection centered at `origin` (`{ lng, lat }`).
 */
export function createLocalProjection(origin: LonLat): LocalProjection {
  if (!Number.isFinite(origin.lng) || !Number.isFinite(origin.lat)) {
    throw new RangeError(`projection origin must be finite, got (${origin.lng}, ${origin.lat})`);
  }
  if (origin.lat < -89.9 || origin.lat > 89.9) {
    throw new RangeError(`projection origin latitude must be within [-89.9, 89.9], got ${origin.lat}`);
  }
  const cosLat = Math.cos(origin.lat * DEG_TO_RAD);
  const metersPerDegLng = METERS_PER_DEG_LAT * cosLat;

  return {
    origin,
    project(lng: number, lat: number): Point2D {
      return {
        x: (lng - origin.lng) * metersPerDegLng,
        y: (lat - origin.lat) * METERS_PER_DEG_LAT,
      };
    },
    unproject(x: number, y: number): LonLat {
      return {
        lng: origin.lng + x / metersPerDegLng,
        lat: origin.lat + y / METERS_PER_DEG_LAT,
      };
    },
  };
}

function readNumericProp(props: Readonly<Record<string, unknown>> | null, key: string): number | null {
  if (!props) return null;
  const raw = props[key];
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim().replace(/\s*m$/i, "");
    if (trimmed.length > 0) {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

function defaultExtractHeight(
  feature: GeoJSONInputFeature,
  metersPerLevel: number,
  defaultHeightM: number,
): number {
  const props = feature.properties;
  for (const key of ["heightM", "height", "render_height", "building:height"]) {
    const val = readNumericProp(props, key);
    if (val !== null && val >= 0) return val;
  }
  for (const key of ["levels", "building:levels", "num_floors"]) {
    const levels = readNumericProp(props, key);
    if (levels !== null && levels > 0) return levels * metersPerLevel;
  }
  return defaultHeightM;
}

function defaultExtractBaseElevation(feature: GeoJSONInputFeature): number | undefined {
  const props = feature.properties;
  for (const key of ["baseElevationM", "base_elevation", "elevation", "ele"]) {
    const val = readNumericProp(props, key);
    if (val !== null) return val;
  }
  return undefined;
}

function projectRing(
  positions: readonly ReadonlyGeoJSONPosition[],
  projection: LocalProjection,
): readonly Point2D[] {
  const raw: Point2D[] = [];
  for (let i = 0; i < positions.length; i += 1) {
    const pos = positions[i]!;
    if (!Array.isArray(pos) || pos.length < 2) return [];
    const lng = pos[0]!;
    const lat = pos[1]!;
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return [];
    raw.push(projection.project(lng, lat));
  }
  return normalizeRing(raw);
}

function projectHoleRings(
  rings: readonly (readonly ReadonlyGeoJSONPosition[])[],
  projection: LocalProjection,
): (readonly Point2D[])[] | undefined {
  if (rings.length <= 1) return undefined;
  let holes: (readonly Point2D[])[] | undefined;
  for (let i = 1; i < rings.length; i += 1) {
    const rawHole = rings[i];
    if (!rawHole) continue;
    const projected = projectRing(rawHole, projection);
    if (projected.length >= 3) {
      if (!holes) holes = [];
      holes.push(projected);
    }
  }
  return holes;
}

function isPolygonGeometry(geom: GeoJSONInputFeature["geometry"]): geom is GeoJSONInputPolygon {
  return geom !== null && geom.type === "Polygon" && "coordinates" in geom;
}

function isMultiPolygonGeometry(geom: GeoJSONInputFeature["geometry"]): geom is GeoJSONInputMultiPolygon {
  return geom !== null && geom.type === "MultiPolygon" && "coordinates" in geom;
}

/**
 * Convert GeoJSON `Polygon` and `MultiPolygon` building features into local-meter
 * `Occluder25D[]` ready for `computeDualIsovist` / `computeIsovist`.
 */
export function occludersFromGeoJSON(
  input: GeoJSONInputFeatureCollection | readonly GeoJSONInputFeature[],
  projection: LocalProjection,
  options?: GeoJSONOccluderOptions,
): Occluder25D[] {
  const features = Array.isArray(input) ? input : (input as GeoJSONInputFeatureCollection).features;
  const metersPerLevel = options?.metersPerLevel ?? DEFAULT_METERS_PER_LEVEL;
  const defaultHeightM = options?.defaultHeightM ?? 0;

  const out: Occluder25D[] = [];

  for (let fi = 0; fi < features.length; fi += 1) {
    const feature = features[fi]!;
    const geom = feature.geometry;
    if (!geom) continue;

    const baseId = options?.getId
      ? options.getId(feature, fi)
      : feature.id !== undefined && feature.id !== null
        ? String(feature.id)
        : typeof feature.properties?.["id"] === "string" || typeof feature.properties?.["id"] === "number"
          ? String(feature.properties["id"])
          : `feature-${fi}`;

    const customHeight = options?.getHeight?.(feature);
    const heightM =
      customHeight !== undefined && customHeight !== null && Number.isFinite(customHeight)
        ? Math.max(0, customHeight)
        : defaultExtractHeight(feature, metersPerLevel, defaultHeightM);

    const customElev = options?.getBaseElevation?.(feature);
    const baseElevationM =
      customElev !== undefined && customElev !== null && Number.isFinite(customElev)
        ? customElev
        : defaultExtractBaseElevation(feature);

    if (isPolygonGeometry(geom)) {
      const exterior = geom.coordinates[0];
      if (!exterior) continue;
      const ring = projectRing(exterior, projection);
      if (ring.length < 3) continue;
      const holes = projectHoleRings(geom.coordinates, projection);
      out.push({
        id: baseId,
        ring,
        ...(holes ? { holes } : {}),
        heightM,
        ...(baseElevationM !== undefined ? { baseElevationM } : {}),
      });
    } else if (isMultiPolygonGeometry(geom)) {
      for (let pi = 0; pi < geom.coordinates.length; pi += 1) {
        const polyRings = geom.coordinates[pi];
        const exterior = polyRings?.[0];
        if (!polyRings || !exterior) continue;
        const ring = projectRing(exterior, projection);
        if (ring.length < 3) continue;
        const holes = projectHoleRings(polyRings, projection);
        out.push({
          id: geom.coordinates.length === 1 ? baseId : `${baseId}-part-${pi}`,
          ring,
          ...(holes ? { holes } : {}),
          heightM,
          ...(baseElevationM !== undefined ? { baseElevationM } : {}),
        });
      }
    }
  }

  return out;
}

/**
 * Convert an `IsovistPolygon` back into a valid RFC 7946 closed GeoJSON `Feature<Polygon>`
 * with guaranteed counter-clockwise (right-hand rule) exterior ring winding.
 */
export function isovistToGeoJSONFeature(
  isovist: IsovistPolygon,
  projection: LocalProjection,
  extraProperties?: Readonly<Record<string, unknown>>,
): GeoJSONFeature<GeoJSONPolygon> {
  const ring: number[][] = [];
  for (let i = 0; i < isovist.vertices.length; i += 1) {
    const v = isovist.vertices[i]!;
    const ll = projection.unproject(v.x, v.y);
    ring.push([ll.lng, ll.lat]);
  }
  // Enforce RFC 7946 Section 3.1.6 counter-clockwise exterior ring winding.
  if (ring.length >= 3) {
    let signedTwiceArea = 0;
    for (let i = 0; i < ring.length; i += 1) {
      const a = ring[i]!;
      const b = ring[(i + 1) % ring.length]!;
      signedTwiceArea += a[0]! * b[1]! - b[0]! * a[1]!;
    }
    if (signedTwiceArea < 0) {
      ring.reverse();
    }
    const first = ring[0]!;
    ring.push([first[0]!, first[1]!]);
  }

  return {
    type: "Feature",
    geometry: {
      type: "Polygon",
      coordinates: ring.length >= 4 ? [ring] : [],
    },
    properties: {
      radiusM: isovist.radiusM,
      areaM2: isovist.areaM2,
      opennessRatio: isovist.opennessRatio,
      maxSightlineM: isovist.maxSightlineM,
      dominantVistaAzimuthDeg: isovist.dominantVistaAzimuthDeg,
      ...(isovist.fovDeg !== undefined ? { fovDeg: isovist.fovDeg } : {}),
      ...(isovist.facingAzimuthDeg !== undefined ? { facingAzimuthDeg: isovist.facingAzimuthDeg } : {}),
      ...extraProperties,
    },
  };
}

/**
 * Convert a `DualIsovistResult` into a GeoJSON `FeatureCollection` containing the
 * far isovist polygon, the near isovist polygon, and the observer point.
 */
export function dualIsovistToGeoJSON(
  result: DualIsovistResult,
  projection: LocalProjection,
): GeoJSONFeatureCollection<GeoJSONPolygon | GeoJSONPoint> {
  const obsLL = projection.unproject(result.far.observer.x, result.far.observer.y);
  return {
    type: "FeatureCollection",
    features: [
      isovistToGeoJSONFeature(result.far, projection, { range: "far" }),
      isovistToGeoJSONFeature(result.near, projection, { range: "near" }),
      {
        type: "Feature",
        geometry: {
          type: "Point",
          coordinates: [obsLL.lng, obsLL.lat],
        },
        properties: {
          role: "observer",
          eyeHeightM: result.index.eyeHeightM,
          buildingsEvaluated: result.index.buildingsEvaluated,
          raysCast: result.raysCast,
        },
      },
    ],
  };
}
