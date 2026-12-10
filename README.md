# @kviria/isovist

Zero-dependency 2D dual-range isovist, directional field-of-view, space syntax metrics, and 2.5D skyline / Sky View Factor engine for urban geometry in TypeScript.

Runs identically in Node.js, browsers, Bun, Deno, and edge runtimes. Computes sub-millisecond visibility polygons, analytical Sky View Factors (SVF), Benedikt (1979) space syntax metrics, and terrain-aware vertical skyline sightlines over dense, overlapping real-world building footprints, paired with an independent brute-force geometric oracle for invariant verification.

## Features

- **Zero runtime dependencies** — pure standard ES2022 TypeScript with strict typing (`ESM` + `CJS` + `.d.ts` + source maps).
- **Immune to messy urban geometry** — handles overlapping, touching, concave, non-simple, and interior courtyard-hole building polygons cleanly without balanced-BST sweep fragility, culling out-of-range footprints before ring normalization.
- **Single-pass dual-range & directional FOV isovists** — computes omnidirectional (`360°`) or directional frustum (`0 < fovDeg < 360`, `facingAzimuthDeg`) near and far visibility polygons in one horizon pass with exact mathematical containment (`near ⊆ far`).
- **2.5D skyline horizon profile & exact Sky View Factor (SVF)** — computes full `360°` or partial-FOV vertical rooftop elevation profiles (`0°–90°`) and analytical cosine-weighted Sky View Factor (`mean(1 / (1 + tan²β))`) in sub-millisecond time.
- **2.5D target visibility & lazy terrain DEM** — classifies targets as `directly_visible`, `visible_above_skyline`, `occluded`, or `out_of_range`, reporting visible vertical clearance in meters using lazy Amanatides-Woo 2D Grid DDA traversal and lazy terrain elevation callbacks.
- **Space syntax metrics (`@kviria/isovist/metrics`)** — computes Benedikt (1979) perimeter, isoperimetric compactness (`4πA / P²`), radial occlusivity, area-weighted centroid, visual drift (`driftM` & bearing), and sightline distribution statistics.
- **WGS84 GeoJSON adapters (`@kviria/isovist/geojson`)** — projects RFC 7946 `Polygon` and `MultiPolygon` building layers (including interior courtyard holes) to local Cartesian meters and exports right-hand-rule CCW GeoJSON directly assignable to `@types/geojson` and MapLibre GL JS with zero casts.
- **Independent reference oracle (`@kviria/isovist/oracle`)** — includes transparent brute-force 2D, 2.5D, and skyline/SVF reference implementations plus a geometric property invariant verifier.

## Architecture

```text
  Inputs
  ┌───────────────────────────────────────────────────────────────────────────────────┐
  │  • Observer (x, y) or WGS84 GeoJSON (lng, lat)                                    │
  │  • Eye height, near/far radii, optional directional fovDeg & facingAzimuthDeg     │
  │  • 2.5D building rings + heightM (+ optional courtyard holes & groundElevationAt) │
  └─────────────────────────────────────────┬─────────────────────────────────────────┘
                                            │
                                            v
  ┌───────────────────────────────────────────────────────────────────────────────────┐
  │  Core Visibility Kernel                                                           │
  │  • 2D Horizon:   pre-norm AABB cull -> 2-pass near-first -> 8-octant AABB cull    │
  │  • 2.5D Skyline: lossless 8-octant min-slope cull -> exact SVF = 1 / (1 + tan^2)  │
  │  • 2.5D Targets: lazy 64 m uniform grid + Amanatides-Woo 2D Grid DDA (~4-8 cells) │
  └─────────────┬───────────────────────────┬───────────────────────────┬─────────────┘
                │                           │                           │
                v                           v                           v
  ┌───────────────────────────┐ ┌───────────────────────┐ ┌───────────────────────────┐
  │ 2D Isovist & Space Syntax │ │ 2.5D Skyline & SVF    │ │ 2.5D Sightlines & Oracle  │
  ├───────────────────────────┤ ├───────────────────────┤ ├───────────────────────────┤
  │ • 360° or FOV sector      │ │ • 0°-90° horizon      │ │ • directly_visible        │
  │ • Dual-range near <= far  │ │ • Exact SVF in [0, 1] │ │ • visible_above_skyline   │
  │ • Area, openness, arcs    │ │ • Peak angle & ID     │ │ • occluded / out_of_range │
  │ • Compactness, drift,     │ │ • Lazy DEM terrain    │ │ • Visible clearance (m)   │
  │   occlusivity (/metrics)  │ │ • Clockwise azimuths  │ │ • Brute-force (/oracle)   │
  └───────────────────────────┘ └───────────────────────┘ └───────────────────────────┘
```

## Installation

```bash
npm install @kviria/isovist
```

## Quick Start

### 1. Local Cartesian Coordinates (2D Dual-Range + 2.5D Target Sightline)

```ts
import { checkVisibility25D, computeDualIsovist, type Occluder25D } from "@kviria/isovist";

const buildings: Occluder25D[] = [
  {
    id: "front-rowhouse",
    heightM: 15,
    ring: [
      { x: -30, y: 45 },
      { x: 30, y: 45 },
      { x: 30, y: 55 },
      { x: -30, y: 55 },
    ],
  },
];

// Single pass computes both 250 m and 500 m visibility polygons + reusable 2.5D index
const { near, far, index, visibleArcDegById } = computeDualIsovist(
  { x: 0, y: 0 },
  buildings,
  {
    nearRadiusM: 250,
    farRadiusM: 500,
    eyeHeightM: 1.7,
    observerGroundElevationM: 0,
  },
);

console.log({
  nearOpenness: near.opennessRatio,
  farAreaM2: far.areaM2,
  dominantVistaDeg: far.dominantVistaAzimuthDeg,
  rowhouseArcDeg: visibleArcDegById.get("front-rowhouse"),
});

// Check whether a 300 m tower behind the 15 m rowhouse clears the skyline
const skyline = checkVisibility25D(index, {
  x: 0,
  y: 300,
  heightM: 300,
  groundElevationM: 0,
});
// => { visibility: "visible_above_skyline", visibleHeightM: ..., blockingOccluderId: "front-rowhouse", ... }
```

### 2. Directional Field-of-View & Space Syntax Metrics

```ts
import { computeIsovist, computeIsovistMetrics } from "@kviria/isovist";

// 90° camera/window frustum facing due North (0° compass bearing)
const { isovist } = computeIsovist({ x: 0, y: 0 }, buildings, {
  radiusM: 300,
  fovDeg: 90,
  facingAzimuthDeg: 0,
});

const metrics = computeIsovistMetrics(isovist);
console.log({
  perimeterM: metrics.perimeterM,
  compactness: metrics.compactness,
  occlusivityM: metrics.occlusivityM,
  driftM: metrics.driftM,
  driftAzimuthDeg: metrics.driftAzimuthDeg,
});
```

### 3. 2.5D Skyline Horizon Profile & Sky View Factor (SVF)

```ts
import { computeDualIsovist, computeSkylineProfile } from "@kviria/isovist";

const { index } = computeDualIsovist({ x: 0, y: 0 }, buildings, { farRadiusM: 500 });

// Reuse the spatial index to compute the full 360° horizon elevation profile & SVF
const profile = computeSkylineProfile(index);
console.log({
  skyViewFactor: profile.skyViewFactor, // 1.0 = open sky, 0.0 = fully enclosed zenith
  meanElevationDeg: profile.meanElevationDeg,
  maxElevationDeg: profile.maxElevationDeg,
  tallestBlockerId: profile.tallestBlockerId,
});
```

### 4. WGS84 GeoJSON Workflow

```ts
import {
  computeDualIsovist,
  createLocalProjection,
  dualIsovistToGeoJSON,
  occludersFromGeoJSON,
} from "@kviria/isovist";

const origin = { lng: 28.9784, lat: 41.0082 };
const projection = createLocalProjection(origin);

// Extracts Polygon & MultiPolygon footprints, reading heightM / height / render_height / building:levels
const occluders = occludersFromGeoJSON(buildingFeatureCollection, projection);

const result = computeDualIsovist({ x: 0, y: 0 }, occluders, {
  nearRadiusM: 200,
  farRadiusM: 500,
});

// Ready for MapLibre, Mapbox GL, Leaflet, Deck.gl, or QGIS
const geojson = dualIsovistToGeoJSON(result, projection);
```

### 5. Lazy Terrain Elevation (DEM Integration)

Pass `groundElevationAt(x, y)` to avoid querying a raster DEM for buildings that never intersect a sightline. The callback is invoked lazily and cached on each intersected occluder across both `checkVisibility25D` and `computeSkylineProfile`:

```ts
import { buildVisibilityIndex, checkVisibility25D, computeSkylineProfile } from "@kviria/isovist";

const index = buildVisibilityIndex({ x: 0, y: 0 }, buildings, {
  farRadiusM: 500,
  observerGroundElevationM: 12,
  groundElevationAt: (x, y) => sampleDemMeters(x, y),
});

const targetVis = checkVisibility25D(index, {
  x: 180,
  y: 260,
  heightM: 45,
  groundElevationM: 68,
});
const skyline = computeSkylineProfile(index);
```

### 6. Oracle Verification

```ts
import {
  checkIsovistInvariants,
  computeReferenceIsovist,
  computeReferenceSkylineProfile,
} from "@kviria/isovist/oracle";
import { computeDualIsovist, computeSkylineProfile } from "@kviria/isovist";

const fast = computeDualIsovist(observer, buildings);
const violations = checkIsovistInvariants(observer, buildings, fast.near, fast.far);
// violations === [] guarantees zero wall-piercing, CCW winding, area parity, and near ⊆ far nesting

const reference = computeReferenceIsovist(observer, buildings, 500);
const fastSky = computeSkylineProfile(fast.index);
const refSky = computeReferenceSkylineProfile(observer, buildings, { radiusM: 500 });
```

## Benchmarks

Measured with `npm run bench` on Node.js `v24.22.3` (dual-range `250 m / 500 m` at `360` rays, full `360°` skyline elevation profile & SVF reusing the spatial index, plus `50` randomized 2.5D DDA target queries per viewpoint):

| Scenario | Dual 2D p50 | Dual 2D p95 | 360° Skyline/SVF p50 | 50× 2.5D DDA p50 |
| :--- | ---: | ---: | ---: | ---: |
| Medium neighborhood (200 buildings) | `0.17 ms` | `0.58 ms` | `0.17 ms` | `0.28 ms` |
| Dense urban district (500 buildings) | `0.22 ms` | `0.62 ms` | `0.16 ms` | `0.46 ms` |
| Manhattan-density core (1,500 buildings) | `0.46 ms` | `1.28 ms` | `0.40 ms` | `1.40 ms` |
| Wide spatial tile (3,500 buildings / 1.2 km) | `0.56 ms` | `1.14 ms` | `0.34 ms` | `1.39 ms` |

Reproduce locally:

```bash
npm run bench
```

## Interactive Browser Playground

Launch the built-in 60 FPS HTML5 Canvas playground to steer the observer across urban presets, adjust field-of-view frustum & facing azimuth, inspect the live `0°–90°` skyline horizon silhouette, Sky View Factor, Benedikt compactness/occlusivity metrics, and 2.5D sightlines, and copy RFC 7946 GeoJSON:

```bash
npm run demo
```

## Algorithm Overview

1. **Pre-normalization range culling:** `buildVisibilityIndex` validates finite coordinates and performs AABB + circle-range rejection in a single pass before ring deduplication, keeping large spatial tiles fast even when most footprints lie outside `farRadiusM`.
2. **Direct segment-to-ray angular projection:** Instead of maintaining a balanced binary search tree along an angular sweep (which breaks on self-intersecting, touching, or overlapping urban footprints), each building edge projects directly onto the overlapping slice of a precomputed `N`-ray typed-array buffer (`Float64Array` + `Int32Array`). Partial-FOV sectors project relative to the facing bearing with wrapped `±2π` interval clipping so wide frustums (`> 180°`) and `-π/+π` seam crossings remain exact.
3. **2-pass near-first + 8-octant horizon culling:** Active occluders are partitioned into near and far sets. For 2D isovists, pass 2 skips distant buildings strictly behind their covered octants' maximum horizon distance with zero trigonometry; for 2.5D skyline profiles, pass 2 applies the dual lossless 8-octant minimum-slope cull while evaluating exact SVF via `cos²(arctan s) ≡ 1 / (1 + s²)`.
4. **Exact dual-range nesting:** Near-horizon rays are derived as `t_near(θ) = min(t_far(θ), nearRadiusM)` in the same pass, guaranteeing `near ⊆ far` for every vertex, polygon area, and longest sightline.
5. **Lazy Amanatides-Woo 2D Grid DDA:** For 2.5D vertical target checks over `> 48` occluders, a bounded uniform grid (`64 m` base cell) is built once on demand and traversed with integer stamp-tick deduplication, visiting only the `~4–8` cells along each ray.
6. **Observer safety:** Footprints strictly below `eyeHeightM` do not block horizontal sightlines; footprints strictly containing the observer are automatically excluded and reported in `observerInsideOccluderIds`.

## API Summary

| Entrypoint | Exports |
| :--- | :--- |
| `@kviria/isovist` | `computeDualIsovist`, `computeIsovist`, `buildVisibilityIndex`, `checkVisibility25D`, `computeSkylineProfile`, `computeIsovistMetrics`, GeoJSON adapters, geometry primitives, and oracle utilities |
| `@kviria/isovist/metrics` | `computeIsovistMetrics`, `DEFAULT_OCCLUSIVITY_JUMP_M`, `DEFAULT_OCCLUSIVITY_ALIGNMENT` |
| `@kviria/isovist/geojson` | `createLocalProjection`, `occludersFromGeoJSON`, `isovistToGeoJSONFeature`, `dualIsovistToGeoJSON` |
| `@kviria/isovist/oracle` | `computeReferenceIsovist`, `computeReferenceSkylineProfile`, `checkPointVisibility2D`, `checkReferenceVisibility25D`, `checkIsovistInvariants` |

## Limitations & Scope

- **Discrete angular horizon:** `computeDualIsovist`, `computeIsovist`, and `computeSkylineProfile` sample `rayCount` uniform rays (default `360` = `1°`) for predictable sub-millisecond performance. Increase `rayCount` (e.g., `720` or `1440`) when finer angular precision is needed, or use `computeReferenceIsovist` for vertex-perturbed exact corner rays.
- **2.5D prismatic extrusion:** Buildings are modeled as vertical extrusions (`baseElevationM` to `baseElevationM + heightM`). Structures strictly below `eyeHeightM` are excluded from the active index (exact for horizontal and flat-ground upward skyline sightlines). Full 3D overhangs, bridges, tunnels, and LOD3 roof meshes are outside scope.
- **Urban range projection:** `createLocalProjection` uses a local tangent-plane equirectangular projection accurate to `< 0.1%` over urban radii (`<= 5 km`). It does not model Earth curvature or atmospheric refraction for long-range (`> 15 km`) topographic viewsheds.

## License

[MIT](./LICENSE)
