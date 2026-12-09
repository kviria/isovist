import { describe, expect, it } from "vitest";

import {
  createLocalProjection,
  dualIsovistToGeoJSON,
  isovistToGeoJSONFeature,
  occludersFromGeoJSON,
} from "../src/geojson.js";
import { computeDualIsovist } from "../src/kernel.js";
import type { GeoJSONFeatureCollection } from "../src/types.js";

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

    const collection: GeoJSONFeatureCollection = {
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
});
