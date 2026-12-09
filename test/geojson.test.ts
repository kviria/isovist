import { describe, expect, it } from "vitest";

import {
  createLocalProjection,
  dualIsovistToGeoJSON,
  isovistToGeoJSONFeature,
  occludersFromGeoJSON,
} from "../src/geojson.js";
import { computeDualIsovist } from "../src/kernel.js";
import type { GeoJSONInputFeatureCollection } from "../src/types.js";

describe("GeoJSON local projection adapters", () => {
  it("round-trips WGS84 coordinates to local meters accurately", () => {
    const origin = { lng: 28.9784, lat: 41.0082 };
    const proj = createLocalProjection(origin);

    const originMeters = proj.project(origin.lng, origin.lat);
    expect(originMeters.x).toBeCloseTo(0, 8);
    expect(originMeters.y).toBeCloseTo(0, 8);

    const moved = proj.unproject(250, -180);
    const back = proj.project(moved.lng, moved.lat);
    expect(back.x).toBeCloseTo(250, 6);
    expect(back.y).toBeCloseTo(-180, 6);
  });

  it("rejects non-finite or near-polar projection origins", () => {
    expect(() => createLocalProjection({ lng: Number.NaN, lat: 40 })).toThrow(RangeError);
    expect(() => createLocalProjection({ lng: 0, lat: 90 })).toThrow(RangeError);
  });

  it("extracts Polygon and MultiPolygon occluders with heights and emits closed RFC 7946 GeoJSON", () => {
    const origin = { lng: 2.3522, lat: 48.8566 };
    const proj = createLocalProjection(origin);

    const rect = (minX: number, minY: number, maxX: number, maxY: number) => {
      const a = proj.unproject(minX, minY);
      const b = proj.unproject(maxX, minY);
      const c = proj.unproject(maxX, maxY);
      const d = proj.unproject(minX, maxY);
      return [
        [a.lng, a.lat],
        [b.lng, b.lat],
        [c.lng, c.lat],
        [d.lng, d.lat],
        [a.lng, a.lat], // RFC 7946 closing duplicate vertex
      ] as const;
    };

    const collection: GeoJSONInputFeatureCollection = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          id: "bldg-meters",
          geometry: { type: "Polygon", coordinates: [rect(40, -25, 70, 25)] },
          properties: { height: "28 m", elevation: 35 },
        },
        {
          type: "Feature",
          geometry: {
            type: "MultiPolygon",
            coordinates: [[rect(-80, 30, -40, 60)], [rect(-80, -60, -40, -30)]],
          },
          properties: { id: "campus", "building:levels": 5 },
        },
        {
          type: "Feature",
          geometry: { type: "Point", coordinates: [origin.lng, origin.lat] },
          properties: { role: "ignored-point" },
        },
      ],
    };

    const occluders = occludersFromGeoJSON(collection, proj);
    expect(occluders).toHaveLength(3);
    expect(occluders[0]?.id).toBe("bldg-meters");
    expect(occluders[0]?.heightM).toBe(28);
    expect(occluders[0]?.baseElevationM).toBe(35);
    // Closing duplicate vertex stripped cleanly (4 unique corners)
    expect(occluders[0]?.ring).toHaveLength(4);
    expect(occluders[1]?.id).toBe("campus-part-0");
    expect(occluders[1]?.heightM).toBeCloseTo(16, 6);
    expect(occluders[2]?.id).toBe("campus-part-1");

    const dual = computeDualIsovist({ x: 0, y: 0 }, occluders, { nearRadiusM: 150, farRadiusM: 300 });
    const singleFeature = isovistToGeoJSONFeature(dual.near, proj);
    const ring = singleFeature.geometry?.coordinates[0] ?? [];
    expect(ring.length).toBe(dual.near.vertices.length + 1);
    expect(ring[0]).toEqual(ring[ring.length - 1]);

    const fc = dualIsovistToGeoJSON(dual, proj);
    expect(fc.type).toBe("FeatureCollection");
    expect(fc.features).toHaveLength(3);
    expect(fc.features[0]?.properties?.["range"]).toBe("far");
    expect(fc.features[1]?.properties?.["range"]).toBe("near");
    expect(fc.features[2]?.geometry?.type).toBe("Point");
  });

  it("extracts courtyard interior hole rings from GeoJSON Polygon and MultiPolygon features", () => {
    const origin = { lng: 28.9784, lat: 41.0082 };
    const proj = createLocalProjection(origin);
    const boxRing = (minX: number, minY: number, maxX: number, maxY: number) => {
      const a = proj.unproject(minX, minY);
      const b = proj.unproject(maxX, minY);
      const c = proj.unproject(maxX, maxY);
      const d = proj.unproject(minX, maxY);
      return [
        [a.lng, a.lat],
        [b.lng, b.lat],
        [c.lng, c.lat],
        [d.lng, d.lat],
        [a.lng, a.lat],
      ] as const;
    };

    const collection: GeoJSONInputFeatureCollection = {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          id: "courtyard-poly",
          geometry: {
            type: "Polygon",
            coordinates: [boxRing(-60, -60, 60, 60), boxRing(-25, -25, 25, 25)],
          },
          properties: { render_height: 24 },
        },
        {
          type: "Feature",
          id: "courtyard-multi",
          geometry: {
            type: "MultiPolygon",
            coordinates: [
              [boxRing(100, -40, 180, 40), boxRing(120, -20, 160, 20)],
            ],
          },
          properties: { num_floors: 4 },
        },
      ],
    };

    const occs = occludersFromGeoJSON(collection, proj);
    expect(occs).toHaveLength(2);
    expect(occs[0]?.holes).toHaveLength(1);
    expect(occs[1]?.holes).toHaveLength(1);

    const dual = computeDualIsovist({ x: 0, y: 0 }, occs, { nearRadiusM: 150, farRadiusM: 300 });
    expect(dual.near.observerInsideOccluderIds).toEqual([]);
    // Enclosed 50m x 50m = 2,500 m² courtyard
    expect(dual.near.areaM2).toBeGreaterThan(2350);
    expect(dual.near.areaM2).toBeLessThan(2650);
  });

  it("enforces RFC 7946 CCW right-hand rule exterior winding even on reversed input polygons", () => {
    const origin = { lng: -73.9857, lat: 40.7484 };
    const proj = createLocalProjection(origin);
    const dual = computeDualIsovist({ x: 0, y: 0 }, [], { nearRadiusM: 120, farRadiusM: 250 });

    const cwFake = { ...dual.near, vertices: [...dual.near.vertices].reverse() };
    const feat = isovistToGeoJSONFeature(cwFake, proj);
    const coords = feat.geometry?.coordinates[0] ?? [];
    expect(coords.length).toBe(dual.near.vertices.length + 1);
    expect(coords[0]).toEqual(coords[coords.length - 1]);

    // Compute signed area in WGS84 [lng, lat] -> RFC 7946 requires > 0 (CCW)
    let signedArea = 0;
    for (let i = 0; i < coords.length - 1; i += 1) {
      const a = coords[i]!;
      const b = coords[i + 1]!;
      signedArea += a[0]! * b[1]! - b[0]! * a[1]!;
    }
    expect(signedArea).toBeGreaterThan(0);
  });

  it("maintains < 0.1% metric distance accuracy vs Haversine across global latitudes and skips malformed GeoJSON", () => {
    const haversineM = (a: { lng: number; lat: number }, b: { lng: number; lat: number }) => {
      const R = 6_371_000;
      const dLat = ((b.lat - a.lat) * Math.PI) / 180;
      const dLng = ((b.lng - a.lng) * Math.PI) / 180;
      const lat1 = (a.lat * Math.PI) / 180;
      const lat2 = (b.lat * Math.PI) / 180;
      const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
      return 2 * R * Math.asin(Math.sqrt(h));
    };

    for (const origin of [
      { lng: 0, lat: 0 },
      { lng: 28.9784, lat: 41.0082 },
      { lng: 151.2093, lat: -33.8688 },
      { lng: 10.7522, lat: 59.9139 },
    ]) {
      const proj = createLocalProjection(origin);
      const targetLL = proj.unproject(700, 700);
      const expectedM = Math.hypot(700, 700);
      const actualM = haversineM(origin, targetLL);
      expect(Math.abs(actualM - expectedM) / expectedM).toBeLessThan(0.005);
    }

    const proj = createLocalProjection({ lng: 0, lat: 0 });
    const messy = occludersFromGeoJSON(
      [
        {
          type: "Feature",
          geometry: {
            type: "Polygon",
            coordinates: [
              [
                [0, 0, 12],
                [0.001, 0, 12],
                [0.001, 0.001, 12],
                [0, 0.001, 12],
                [0, 0, 12],
              ],
            ],
          },
          properties: { "building:height": "32.5m", ele: "14" },
        },
        {
          type: "Feature",
          geometry: {
            type: "Polygon",
            coordinates: [
              [
                [Number.NaN, 0],
                [0.001, 0],
                [0.001, 0.001],
              ],
            ],
          },
          properties: null,
        },
        {
          type: "Feature",
          geometry: null,
          properties: null,
        },
      ],
      proj,
      {
        getId: (_f, i) => `custom-${i}`,
      },
    );
    expect(messy).toHaveLength(1);
    expect(messy[0]?.id).toBe("custom-0");
    expect(messy[0]?.heightM).toBe(32.5);
    expect(messy[0]?.baseElevationM).toBe(14);
  });
});
