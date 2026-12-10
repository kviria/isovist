/**
 * `@kviria/isovist` — Zero-dependency 2D dual-range isovist and 2.5D skyline
 * visibility engine for urban geometry.
 */

export {
  DEFAULT_EYE_HEIGHT_M,
  DEFAULT_FAR_RADIUS_M,
  DEFAULT_NEAR_RADIUS_M,
  DEFAULT_OCCLUDER_HEIGHT_M,
  DEFAULT_RAY_COUNT,
  DEFAULT_SKYLINE_CLEARANCE_DEG,
  buildVisibilityIndex,
  checkVisibility25D,
  computeDualIsovist,
  computeIsovist,
  computeSkylineProfile,
} from "./kernel.js";

export {
  DEFAULT_OCCLUSIVITY_ALIGNMENT,
  DEFAULT_OCCLUSIVITY_JUMP_M,
  computeIsovistMetrics,
} from "./metrics.js";

export {
  EPS,
  compassDegToMathRad,
  isNormalizedRing,
  normalizeAngleRad,
  normalizeRing,
  pointInPolygonWithHoles2D,
  pointInRing2D,
  radToCompassDeg,
  raySegmentIntersect,
  ringArea2D,
  signedRingArea2D,
} from "./geometry.js";

export {
  METERS_PER_DEG_LAT,
  createLocalProjection,
  dualIsovistToGeoJSON,
  isovistToGeoJSONFeature,
  occludersFromGeoJSON,
} from "./geojson.js";

export {
  checkIsovistInvariants,
  checkPointVisibility2D,
  checkReferenceVisibility25D,
  computeReferenceIsovist,
  computeReferenceSkylineProfile,
} from "./oracle.js";

export type {
  DualIsovistOptions,
  DualIsovistResult,
  GeoJSONFeature,
  GeoJSONFeatureCollection,
  GeoJSONGeometry,
  GeoJSONInputFeature,
  GeoJSONInputFeatureCollection,
  GeoJSONInputGeometry,
  GeoJSONInputMultiPolygon,
  GeoJSONInputPolygon,
  GeoJSONMultiPolygon,
  GeoJSONOccluderOptions,
  GeoJSONPoint,
  GeoJSONPolygon,
  GeoJSONPosition,
  ReadonlyGeoJSONPosition,
  IndexedOccluder,
  IsovistMetrics,
  IsovistMetricsOptions,
  IsovistPolygon,
  IsovistRaySample,
  LocalProjection,
  LonLat,
  Occluder25D,
  Point2D,
  ReferenceIsovist,
  ReferenceIsovistOptions,
  SingleIsovistOptions,
  SingleIsovistResult,
  SkylineProfileOptions,
  SkylineProfileResult,
  SpatialVisibilityIndex,
  Visibility25DClass,
  Visibility25DOptions,
  Visibility25DResult,
  Visibility25DTarget,
  Visibility2DOptions,
  Visibility2DResult,
  VisibilityIndexOptions,
} from "./types.js";
