# @kviria/isovist

Zero-dependency 2D dual-range isovist and 2.5D skyline visibility engine for urban geometry in TypeScript.

Runs identically in Node.js, browsers, Bun, Deno, and edge runtimes. Computes sub-millisecond visibility polygons and terrain-aware vertical skyline sightlines over dense, overlapping real-world building footprints, paired with an independent brute-force geometric oracle for invariant verification.

## Features

- **Zero runtime dependencies** — pure standard ES2022 TypeScript with strict typing (`ESM` + `CJS` + `.d.ts` + source maps).
- **Immune to messy urban geometry** — handles overlapping, touching, concave, non-simple, and interior courtyard-hole building polygons cleanly without balanced-BST sweep fragility.
- **Single-pass dual-range isovists** — computes near and far visibility polygons (e.g., `250 m` and `500 m`) in one horizon pass with exact mathematical containment (`near ⊆ far`).
- **2.5D skyline & terrain visibility** — classifies targets as `directly_visible`, `visible_above_skyline`, `occluded`, or `out_of_range`, reporting visible vertical clearance in meters using lazy Amanatides-Woo 2D Grid DDA traversal and lazy terrain elevation callbacks.
- **WGS84 GeoJSON adapters** — projects RFC 7946 `Polygon` and `MultiPolygon` building layers (including interior courtyard holes) to local Cartesian meters and exports right-hand-rule CCW GeoJSON directly assignable to `@types/geojson` and MapLibre GL JS with zero casts.
- **Independent reference oracle** — includes a transparent brute-force 2D/2.5D oracle and geometric invariant checker (`@kviria/isovist/oracle`) to verify radial bounds, zero wall-piercing, CCW winding, area consistency, and dual-range nesting.

## Architecture

```text
  Inputs                                               Outputs
  ──────────────────────────────────                   ─────────────────────────────────────────────
  • Observer (x, y) or GeoJSON lng/lat                 1. Dual-Range 2D Isovists (near & far)
  • Eye height (e.g. 1.7 m, 35 m)                         • Ordered CCW visibility polygon vertices
  • 2.5D building rings + heightM                         • Visible area (m²) & openness ratio [0, 1]
  • Optional lazy terrain elevation(x, y)                 • Max sightline (m) & dominant vista bearing
                                                          • Per-building visible angular width (deg)
                    │
                    ▼                                  2. 2.5D Skyline Queries (checkVisibility25D)
  ┌────────────────────────────────────────────┐          • directly_visible / visible_above_skyline
  │  2D Horizon Kernel                         │          • occluded / out_of_range
  │  • 2-pass near-first radial projection     │─────────▶• Visible height above intervening roofs (m)
  │  • Zero-trig 8-octant AABB horizon cull    │          • Highest blocking occluder ID & angle
  │  • L1-cache Float64Array / Int32Array      │
  │                                            │       3. Brute-Force Reference Oracle (/oracle)
  │  2.5D Skyline Kernel                       │          • Unoptimized exact 2D/2.5D reference
  │  • Lazy 64 m uniform grid                  │          • Property invariant verifier
  │  • Amanatides-Woo 2D Grid DDA (~4–8 cells) │
  └────────────────────────────────────────────┘
```

## Installation

```bash
npm install @kviria/isovist
```

## Quick Start

### 1. Local Cartesian Coordinates (2D Dual-Range + 2.5D Skyline)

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

### 2. WGS84 GeoJSON Workflow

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

### 3. Lazy Terrain Elevation (DEM Integration)

Pass `groundElevationAt(x, y)` to avoid querying a raster DEM for buildings that never intersect a sightline. The callback is invoked lazily and cached on each intersected occluder:

```ts
import { buildVisibilityIndex, checkVisibility25D } from "@kviria/isovist";

const index = buildVisibilityIndex({ x: 0, y: 0 }, buildings, {
  farRadiusM: 500,
  observerGroundElevationM: 12,
  groundElevationAt: (x, y) => sampleDemMeters(x, y),
});

const result = checkVisibility25D(index, {
  x: 180,
  y: 260,
  heightM: 45,
  groundElevationM: 68,
});
```

### 4. Oracle Verification

```ts
import {
  checkIsovistInvariants,
  computeReferenceIsovist,
} from "@kviria/isovist/oracle";
import { computeDualIsovist } from "@kviria/isovist";

const fast = computeDualIsovist(observer, buildings);
const violations = checkIsovistInvariants(observer, buildings, fast.near, fast.far);
// violations === [] guarantees zero wall-piercing, CCW winding, area parity, and near ⊆ far nesting

const reference = computeReferenceIsovist(observer, buildings, 500);
```

## Benchmarks

Measured with `npm run bench` on Node.js `v24.22.3` (dual-range `250 m / 500 m` at `360` rays plus `50` randomized 2.5D DDA skyline queries per viewpoint):

| Scenario | Dual 2D p50 | Dual 2D p95 | 50× 2.5D DDA p50 |
| :--- | ---: | ---: | ---: |
| Medium neighborhood (200 buildings) | `0.13 ms` | `0.66 ms` | `0.26 ms` |
| Dense urban district (500 buildings) | `0.26 ms` | `0.66 ms` | `0.46 ms` |
| Manhattan-density core (1,500 buildings) | `0.53 ms` | `0.94 ms` | `1.58 ms` |

Reproduce locally:

```bash
npm run bench
```

## Interactive Browser Playground

Launch the built-in 60 FPS HTML5 Canvas playground to steer the observer across urban presets, inspect live 2.5D skyline rays, adjust eye height and radii, and copy RFC 7946 GeoJSON:

```bash
npm run demo
```

## Algorithm Overview

1. **Direct segment-to-ray angular projection:** Instead of maintaining a balanced binary search tree along an angular sweep (which breaks on self-intersecting, touching, or overlapping urban footprints), each building edge projects directly onto the overlapping slice of a precomputed `N`-ray typed-array horizon buffer (`Float64Array` distances + `Int32Array` occluder indices).
2. **2-pass near-first + 8-octant AABB horizon culling:** Active occluders are partitioned into near and far sets. Near walls tighten the horizon buffer first; pass 2 computes exact per-octant maximum horizon distances and skips any distant building whose AABB lies strictly behind its covered octants with zero trigonometric calls.
3. **Exact dual-range nesting:** Near-horizon rays are derived as `t_near(θ) = min(t_far(θ), nearRadiusM)` in the same pass, guaranteeing `near ⊆ far` for every vertex, polygon area, and longest sightline.
4. **Lazy Amanatides-Woo 2D Grid DDA:** For 2.5D vertical skyline checks over `> 48` occluders, a `64 m` uniform grid is built once on demand and traversed with integer stamp-tick deduplication, visiting only the `~4–8` cells along each ray.
5. **Observer safety:** Footprints strictly below `eyeHeightM` do not block horizontal sightlines; footprints strictly containing the observer are automatically excluded and reported in `observerInsideOccluderIds`.

## API Summary

| Entrypoint | Exports |
| :--- | :--- |
| `@kviria/isovist` | `computeDualIsovist`, `computeIsovist`, `buildVisibilityIndex`, `checkVisibility25D`, GeoJSON adapters, geometry primitives, and oracle utilities |
| `@kviria/isovist/geojson` | `createLocalProjection`, `occludersFromGeoJSON`, `isovistToGeoJSONFeature`, `dualIsovistToGeoJSON` |
| `@kviria/isovist/oracle` | `computeReferenceIsovist`, `checkPointVisibility2D`, `checkReferenceVisibility25D`, `checkIsovistInvariants` |

## Limitations & Scope

- **Discrete angular horizon:** `computeDualIsovist` and `computeIsovist` sample `rayCount` uniform rays (default `360` = `1°`, ~`4.36 m` arc step at `250 m`) for predictable sub-millisecond performance. Increase `rayCount` (e.g., `720` or `1440`) when finer angular precision is needed, or use `computeReferenceIsovist` for vertex-perturbed exact corner rays.
- **2.5D prismatic extrusion:** Buildings are modeled as vertical extrusions (`baseElevationM` to `baseElevationM + heightM`). Structures strictly below `eyeHeightM` are excluded from the active index (exact for horizontal and upward skyline sightlines). Full 3D overhangs, bridges, tunnels, and LOD3 roof meshes are outside scope.
- **Urban range projection:** `createLocalProjection` uses a local tangent-plane equirectangular projection accurate to `< 0.1%` over urban radii (`<= 5 km`). It does not model Earth curvature or atmospheric refraction for long-range (`> 15 km`) topographic viewsheds.

## License

[MIT](./LICENSE)
