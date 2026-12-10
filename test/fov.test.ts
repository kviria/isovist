import { describe, expect, it } from "vitest";

import { createLocalProjection, dualIsovistToGeoJSON, isovistToGeoJSONFeature } from "../src/geojson.js";
import { compassDegToMathRad, radToCompassDeg, signedRingArea2D } from "../src/geometry.js";
import { computeDualIsovist, computeIsovist } from "../src/kernel.js";
import { checkIsovistInvariants, computeReferenceIsovist } from "../src/oracle.js";
import type { Occluder25D } from "../src/types.js";

function seededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function makeCity(seed: number, count: number, maxRadius = 460): Occluder25D[] {
  const rand = seededRng(seed);
  const out: Occluder25D[] = [];
  for (let i = 0; i < count; i += 1) {
    const angle = rand() * Math.PI * 2;
    const dist = 22 + rand() * (maxRadius - 22);
    const cx = Math.cos(angle) * dist;
    const cy = Math.sin(angle) * dist;
    const hw = 8 + rand() * 16;
    const hh = 8 + rand() * 16;
    out.push({
      id: `b-${i}`,
      heightM: 8 + rand() * 55,
      ring: [
        { x: cx - hw, y: cy - hh },
        { x: cx + hw, y: cy - hh },
        { x: cx + hw, y: cy + hh },
        { x: cx - hw, y: cy + hh },
      ],
    });
  }
  return out;
}

describe("directional field-of-view (partial FOV) isovists", () => {
  it("round-trips compassDegToMathRad and radToCompassDeg across all quadrants and wrapped bearings", () => {
    for (const deg of [0, 30, 45, 90, 135, 180, 225, 270, 315, 359]) {
      expect(radToCompassDeg(compassDegToMathRad(deg))).toBeCloseTo(deg, 8);
    }
    expect(radToCompassDeg(compassDegToMathRad(-90))).toBeCloseTo(270, 8);
    expect(radToCompassDeg(compassDegToMathRad(450))).toBeCloseTo(90, 8);
  });

  it("produces exact CCW sector geometry across FOV widths and bearings including the West -PI/+PI seam", () => {
    const observer = { x: 15, y: -25 };
    const radiusM = 200;
    for (const fovDeg of [30, 45, 90, 120, 180, 270, 350]) {
      for (const facingAzimuthDeg of [0, 45, 90, 180, 270, 359]) {
        const res = computeIsovist(observer, [], {
          radiusM,
          fovDeg,
          facingAzimuthDeg,
        });
        const iso = res.isovist;
        expect(iso.fovDeg).toBe(fovDeg);
        expect(iso.facingAzimuthDeg).toBe(facingAzimuthDeg);
        expect(iso.vertices[0]).toEqual(observer);
        expect(iso.vertices.length).toBe(res.raysCast + 1);
        expect(res.rayAnglesRad.length).toBe(res.raysCast);
        for (let i = 0; i < res.rayAnglesRad.length; i += 1) {
          const a = res.rayAnglesRad[i]!;
          expect(a).toBeGreaterThanOrEqual(-Math.PI - 1e-12);
          expect(a).toBeLessThan(Math.PI + 1e-12);
        }

        // Strictly CCW winding
        const expectedSectorArea = (fovDeg / 360) * Math.PI * radiusM * radiusM;
        expect(signedRingArea2D(iso.vertices)).toBeGreaterThan(0);
        expect(iso.areaM2).toBeCloseTo(expectedSectorArea, -2);
        expect(iso.opennessRatio).toBeGreaterThan(0.998);
        expect(iso.opennessRatio).toBeLessThanOrEqual(1);

        // Dominant vista centerline matches facingAzimuthDeg
        const azDiff = Math.min(
          Math.abs(iso.dominantVistaAzimuthDeg - facingAzimuthDeg),
          360 - Math.abs(iso.dominantVistaAzimuthDeg - facingAzimuthDeg),
        );
        expect(azDiff).toBeLessThanOrEqual(1.1);

        const dual = computeDualIsovist(observer, [], {
          nearRadiusM: 100,
          farRadiusM: radiusM,
          fovDeg,
          facingAzimuthDeg,
        });
        expect(checkIsovistInvariants(observer, [], dual.near, dual.far)).toEqual([]);
      }
    }
  });

  it("handles wide West seam walls, back-straddling walls on > 180° FOV, and exact trapezoidal visibleArcDegById", () => {
    const observer = { x: 0, y: 0 };

    // Wide West wall spanning -PI/+PI seam fills 100% of a 90° West-facing FOV
    const wideWestWall: Occluder25D = {
      id: "wide-west",
      heightM: 30,
      ring: [
        { x: -30, y: -300 },
        { x: -20, y: -300 },
        { x: -20, y: 300 },
        { x: -30, y: 300 },
      ],
    };
    const westView = computeIsovist(observer, [wideWestWall], {
      radiusM: 250,
      fovDeg: 90,
      facingAzimuthDeg: 270,
    });
    // Trapezoidal endpoint half-weights make a fully covered 90° frustum sum to exactly 90.0°
    expect(westView.visibleArcDegById.get("wide-west")).toBeCloseTo(90, 8);
    expect(westView.isovist.maxSightlineM).toBeCloseTo(20 * Math.SQRT2, 2);

    // 270° North-facing FOV leaves a 90° blind spot due South (compass 135°..225°).
    // A long South wall running from x=-120 to x=+120 at y=-40 crosses the blind spot
    // AND enters BOTH the left (SW) and right (SE) wings of the 270° FOV!
    const southStraddler: Occluder25D = {
      id: "south-straddler",
      heightM: 25,
      ring: [
        { x: -120, y: -50 },
        { x: 120, y: -50 },
        { x: 120, y: -40 },
        { x: -120, y: -40 },
      ],
    };
    // A small wall purely inside the South blind spot must be completely invisible.
    const blindSpotWall: Occluder25D = {
      id: "blind-south",
      heightM: 25,
      ring: [
        { x: -10, y: -60 },
        { x: 10, y: -60 },
        { x: 10, y: -55 },
        { x: -10, y: -55 },
      ],
    };
    const fast270 = computeDualIsovist(observer, [southStraddler, blindSpotWall], {
      nearRadiusM: 120,
      farRadiusM: 250,
      fovDeg: 270,
      facingAzimuthDeg: 0,
    });
    const ref270 = computeReferenceIsovist(observer, [southStraddler, blindSpotWall], 250, {
      fovDeg: 270,
      facingAzimuthDeg: 0,
    });
    expect(checkIsovistInvariants(observer, [southStraddler, blindSpotWall], fast270.near, fast270.far)).toEqual([]);
    expect(fast270.visibleArcDegById.has("blind-south")).toBe(false);
    expect(fast270.visibleArcDegById.get("south-straddler")).toBeGreaterThan(40);
    // Both left (ray_{N-1}, SW) and right (ray_0, SE) boundary rays must hit south-straddler (~40 * sqrt(2) = 56.57 m)
    expect(fast270.rayBestT[0]).toBeCloseTo(40 * Math.SQRT2, 1);
    expect(fast270.rayBestT[fast270.raysCast - 1]).toBeCloseTo(40 * Math.SQRT2, 1);
    expect(Math.abs(fast270.far.opennessRatio - ref270.opennessRatio)).toBeLessThan(0.01);
  });

  it("matches computeReferenceIsovist and passes all invariants across 20 randomized urban scenes and FOV configurations", () => {
    const configs = [
      { fovDeg: 60, facingAzimuthDeg: 0 },
      { fovDeg: 90, facingAzimuthDeg: 270 },
      { fovDeg: 120, facingAzimuthDeg: 135 },
      { fovDeg: 180, facingAzimuthDeg: 359 },
      { fovDeg: 270, facingAzimuthDeg: 210 },
    ] as const;

    for (let seed = 1; seed <= 20; seed += 1) {
      const buildings = makeCity(seed * 733, 45);
      const observer = seed % 2 === 0 ? { x: -30, y: 40 } : { x: 0, y: 0 };
      const cfg = configs[seed % configs.length]!;

      const fast = computeDualIsovist(observer, buildings, {
        nearRadiusM: 180,
        farRadiusM: 400,
        fovDeg: cfg.fovDeg,
        facingAzimuthDeg: cfg.facingAzimuthDeg,
      });
      const refNear = computeReferenceIsovist(observer, buildings, 180, {
        fovDeg: cfg.fovDeg,
        facingAzimuthDeg: cfg.facingAzimuthDeg,
      });
      const refFar = computeReferenceIsovist(observer, buildings, 400, {
        fovDeg: cfg.fovDeg,
        facingAzimuthDeg: cfg.facingAzimuthDeg,
      });

      expect(checkIsovistInvariants(observer, buildings, fast.near, fast.far), `seed ${seed}`).toEqual([]);
      expect(checkIsovistInvariants(observer, buildings, refNear, refFar), `ref seed ${seed}`).toEqual([]);
      expect(Math.abs(fast.near.opennessRatio - refNear.opennessRatio), `near seed ${seed}`).toBeLessThan(0.03);
      expect(Math.abs(fast.far.opennessRatio - refFar.opennessRatio), `far seed ${seed}`).toBeLessThan(0.03);
    }
  });

  it("emits valid CCW RFC 7946 GeoJSON with fovDeg and facingAzimuthDeg properties for partial-FOV sectors", () => {
    const proj = createLocalProjection({ lng: -73.9857, lat: 40.7484 });
    const dual = computeDualIsovist({ x: 0, y: 0 }, [], {
      nearRadiusM: 120,
      farRadiusM: 250,
      fovDeg: 90,
      facingAzimuthDeg: -90, // wraps cleanly to 270°
    });
    expect(dual.far.facingAzimuthDeg).toBe(270);

    const feat = isovistToGeoJSONFeature(dual.far, proj);
    expect(feat.properties["fovDeg"]).toBe(90);
    expect(feat.properties["facingAzimuthDeg"]).toBe(270);

    const ring = feat.geometry.coordinates[0] ?? [];
    expect(ring.length).toBe(dual.far.vertices.length + 1);
    expect(ring[0]).toEqual(ring[ring.length - 1]);

    let signedArea = 0;
    for (let i = 0; i < ring.length - 1; i += 1) {
      const a = ring[i]!;
      const b = ring[i + 1]!;
      signedArea += a[0]! * b[1]! - b[0]! * a[1]!;
    }
    expect(signedArea).toBeGreaterThan(0);

    const fc = dualIsovistToGeoJSON(dual, proj);
    expect(fc.features[0]?.properties["fovDeg"]).toBe(90);
    expect(fc.features[1]?.properties["facingAzimuthDeg"]).toBe(270);
  });

  it("validates partial-FOV arguments and flags sector invariant violations cleanly", () => {
    expect(() => computeIsovist({ x: 0, y: 0 }, [], { fovDeg: 0, facingAzimuthDeg: 0 })).toThrow(RangeError);
    expect(() => computeIsovist({ x: 0, y: 0 }, [], { fovDeg: 361, facingAzimuthDeg: 0 })).toThrow(RangeError);
    expect(() => computeIsovist({ x: 0, y: 0 }, [], { fovDeg: 90 })).toThrow(RangeError);
    expect(() => computeIsovist({ x: 0, y: 0 }, [], { fovDeg: 90, facingAzimuthDeg: 0, rayCount: 2 })).toThrow(
      RangeError,
    );
    expect(() => computeDualIsovist({ x: 0, y: 0 }, [], { fovDeg: 360, facingAzimuthDeg: Number.NaN })).toThrow(
      RangeError,
    );
    expect(() => computeReferenceIsovist({ x: 0, y: 0 }, [], 200, { fovDeg: 90 })).toThrow(RangeError);

    const dual = computeDualIsovist({ x: 0, y: 0 }, [], {
      nearRadiusM: 100,
      farRadiusM: 200,
      fovDeg: 90,
      facingAzimuthDeg: 0,
    });
    const full = computeDualIsovist({ x: 0, y: 0 }, [], { nearRadiusM: 100, farRadiusM: 200 });

    // FOV mismatch between near and far
    expect(checkIsovistInvariants({ x: 0, y: 0 }, [], dual.near, full.far).some((m) => m.includes("fov mismatch"))).toBe(
      true,
    );
    // Missing observer apex at vertices[0]
    const badApex = { ...dual.near, vertices: [{ x: 10, y: 10 }, ...dual.near.vertices.slice(1)] };
    expect(
      checkIsovistInvariants({ x: 0, y: 0 }, [], badApex, dual.far).some((m) => m.includes("observer apex")),
    ).toBe(true);
    // Reversed sector rays (CW instead of CCW)
    const cwSector = { ...dual.near, vertices: [dual.near.vertices[0]!, ...dual.near.vertices.slice(1).reverse()] };
    expect(
      checkIsovistInvariants({ x: 0, y: 0 }, [], cwSector, dual.far).some((m) => m.includes("non-monotonic sector")),
    ).toBe(true);
  });
});
