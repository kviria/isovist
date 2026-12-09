import { describe, expect, it } from "vitest";

import {
  pointInPolygonWithHoles2D,
  pointInRing2D,
  radToCompassDeg,
  raySegmentIntersect,
  ringArea2D,
  signedRingArea2D,
} from "../src/geometry.js";
import {
  checkIsovistInvariants,
  checkPointVisibility2D,
  checkReferenceVisibility25D,
  computeReferenceIsovist,
} from "../src/oracle.js";
import type { Occluder25D, Point2D } from "../src/types.js";

function boxOccluder(
  id: string,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  heightM = 20,
  baseElevationM = 0,
): Occluder25D {
  return {
    id,
    heightM,
    baseElevationM,
    ring: [
      { x: minX, y: minY },
      { x: maxX, y: minY },
      { x: maxX, y: maxY },
      { x: minX, y: maxY },
    ],
  };
}

/** Deterministic PRNG (Mulberry32) for reproducible randomized urban scenes. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("2D/2.5D reference oracle and geometric invariants", () => {
  it("computes compass bearings accurately across cardinal directions", () => {
    expect(radToCompassDeg(Math.PI / 2)).toBeCloseTo(0, 6);
    expect(radToCompassDeg(0)).toBeCloseTo(90, 6);
    expect(radToCompassDeg(-Math.PI / 2)).toBeCloseTo(180, 6);
    expect(radToCompassDeg(Math.PI)).toBeCloseTo(270, 6);
  });

  it("handles exact ray-segment intersection and point-in-ring containment", () => {
    expect(raySegmentIntersect(0, 0, 1, 0, 10, -5, 10, 5)).toBeCloseTo(10, 8);
    expect(raySegmentIntersect(0, 0, -1, 0, 10, -5, 10, 5)).toBeNull();
    expect(raySegmentIntersect(0, 0, 0, 1, 10, -5, 10, 5)).toBeNull();

    const sq = boxOccluder("sq", 0, 0, 10, 10).ring;
    expect(pointInRing2D({ x: 5, y: 5 }, sq)).toBe(true);
    expect(pointInRing2D({ x: 0, y: 5 }, sq)).toBe(true);
    expect(pointInRing2D({ x: -1, y: 5 }, sq)).toBe(false);
    expect(ringArea2D(sq)).toBeCloseTo(100, 8);
  });

  it("matches full open circle area and opennessRatio ≈ 1 with zero occluders", () => {
    const origin: Point2D = { x: 0, y: 0 };
    const iso250 = computeReferenceIsovist(origin, [], 250);
    const iso500 = computeReferenceIsovist(origin, [], 500);

    expect(iso250.opennessRatio).toBeGreaterThan(0.999);
    expect(iso500.opennessRatio).toBeGreaterThan(0.999);
    expect(iso250.areaM2).toBeCloseTo(Math.PI * 250 * 250, -3);
    expect(iso500.areaM2).toBeCloseTo(Math.PI * 500 * 500, -4);
    expect(iso250.maxSightlineM).toBeCloseTo(250, 6);
    expect(iso500.maxSightlineM).toBeCloseTo(500, 6);
    expect(checkIsovistInvariants(origin, [], iso250, iso500)).toEqual([]);
  });

  it("casts an exact geometric shadow behind a building while preserving corner sightlines", () => {
    const origin: Point2D = { x: 0, y: 0 };
    const block = boxOccluder("block-east", 50, -30, 80, 30, 25);

    const inFront = checkPointVisibility2D(origin, { x: 45, y: 0 }, [block], 250);
    expect(inFront.visible).toBe(true);
    expect(inFront.blockingOccluderId).toBeNull();

    const behind = checkPointVisibility2D(origin, { x: 120, y: 0 }, [block], 250);
    expect(behind.visible).toBe(false);
    expect(behind.blockingOccluderId).toBe("block-east");
    expect(behind.blockingDistanceM).toBeCloseTo(50, 4);

    const aroundCorner = checkPointVisibility2D(origin, { x: 120, y: 80 }, [block], 250);
    expect(aroundCorner.visible).toBe(true);

    // Low planters below 1.7 m eye height do not occlude horizontal visibility.
    const lowWall = boxOccluder("low-planter", 20, -20, 30, 20, 1.0);
    expect(checkPointVisibility2D(origin, { x: 40, y: 0 }, [lowWall], 250).visible).toBe(true);

    const iso250 = computeReferenceIsovist(origin, [block], 250);
    const iso500 = computeReferenceIsovist(origin, [block], 500);
    expect(iso250.opennessRatio).toBeLessThan(0.9);
    expect(iso250.opennessRatio).toBeGreaterThan(0.75);
    expect(checkIsovistInvariants(origin, [block], iso250, iso500)).toEqual([]);
  });

  it("handles an observer placed strictly inside a building footprint safely", () => {
    const insideOrigin: Point2D = { x: 5, y: 5 };
    const ownBuilding = boxOccluder("own-bldg", 0, 0, 20, 20, 30);
    const neighbor = boxOccluder("neighbor", 60, -20, 90, 40, 25);

    const iso250 = computeReferenceIsovist(insideOrigin, [ownBuilding, neighbor], 250);
    const iso500 = computeReferenceIsovist(insideOrigin, [ownBuilding, neighbor], 500);

    expect(iso250.observerInsideOccluderIds).toEqual(["own-bldg"]);
    expect(checkIsovistInvariants(insideOrigin, [ownBuilding, neighbor], iso250, iso500)).toEqual([]);
  });

  it("models an urban street canyon with north-south dominant vista azimuth", () => {
    const origin: Point2D = { x: 0, y: 0 };
    const canyon: Occluder25D[] = [
      boxOccluder("west-wall", -55, -220, -15, 220, 40),
      boxOccluder("east-wall", 15, -220, 55, 220, 40),
    ];

    const iso250 = computeReferenceIsovist(origin, canyon, 250);
    const iso500 = computeReferenceIsovist(origin, canyon, 500);

    expect(checkIsovistInvariants(origin, canyon, iso250, iso500)).toEqual([]);
    expect(iso250.opennessRatio).toBeLessThan(0.25);
    expect(iso250.maxSightlineM).toBeCloseTo(250, 3);
    const az = iso250.dominantVistaAzimuthDeg;
    const nearNS = Math.min(az, Math.abs(az - 180), Math.abs(az - 360)) < 15;
    expect(nearNS).toBe(true);
  });

  it("classifies 2.5D skyline visibility accurately across tall towers and hilly terrain", () => {
    const origin = { x: 0, y: 0, eyeHeightM: 1.7, groundElevationM: 10 };
    const foreground = boxOccluder("fg-low", 90, -40, 110, 40, 18, 10);

    const skyscraper = checkReferenceVisibility25D(
      origin,
      { x: 300, y: 0, heightM: 250, groundElevationM: 10, occluderId: "tower-1" },
      [foreground],
      500,
    );
    expect(skyscraper.visibility).toBe("visible_above_skyline");
    expect(skyscraper.blockingOccluderId).toBe("fg-low");
    expect(skyscraper.visibleHeightM).toBeGreaterThan(150);

    const lowShop = checkReferenceVisibility25D(
      origin,
      { x: 300, y: 0, heightM: 8, groundElevationM: 10 },
      [foreground],
      500,
    );
    expect(lowShop.visibility).toBe("occluded");
    expect(lowShop.visibleHeightM).toBe(0);

    const hilltopTower = checkReferenceVisibility25D(
      origin,
      { x: 300, y: 0, heightM: 25, groundElevationM: 75 },
      [foreground],
      500,
    );
    expect(hilltopTower.visibility).toBe("visible_above_skyline");

    const farTower = checkReferenceVisibility25D(
      origin,
      { x: 600, y: 0, heightM: 300, groundElevationM: 10 },
      [foreground],
      500,
    );
    expect(farTower.visibility).toBe("out_of_range");
  });

  it("satisfies all geometric & nesting invariants across 20 randomized urban scenes", () => {
    const rng = mulberry32(4099);
    const origin: Point2D = { x: 0, y: 0 };

    for (let scene = 0; scene < 20; scene += 1) {
      const occluders: Occluder25D[] = [];
      for (let i = 0; i < 35; i += 1) {
        const cx = (rng() - 0.5) * 900;
        const cy = (rng() - 0.5) * 900;
        const w = 15 + rng() * 45;
        const h = 15 + rng() * 45;
        const heightM = 4 + rng() * 80;
        occluders.push(boxOccluder(`s${scene}-b${i}`, cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2, heightM));
      }
      const iso250 = computeReferenceIsovist(origin, occluders, 250, { rayCount: 180 });
      const iso500 = computeReferenceIsovist(origin, occluders, 500, { rayCount: 180 });
      expect(checkIsovistInvariants(origin, occluders, iso250, iso500), `scene ${scene}`).toEqual([]);
    }
  });

  it("detects synthetic invariant violations (wall-piercing & inverted dual-range nesting)", () => {
    const origin: Point2D = { x: 0, y: 0 };
    const wall = boxOccluder("wall", 50, -40, 70, 40, 25);
    const iso250 = computeReferenceIsovist(origin, [wall], 250, { rayCount: 72 });
    const iso500 = computeReferenceIsovist(origin, [wall], 500, { rayCount: 72 });

    const broken250 = {
      ...iso250,
      vertices: iso250.vertices.map((v) => (Math.abs(v.y) < 1 && v.x > 0 ? { x: 120, y: 0 } : v)),
    };
    const wallFails = checkIsovistInvariants(origin, [wall], broken250, iso500);
    expect(wallFails.some((m) => m.includes("pierces occluder wall"))).toBe(true);

    const brokenNest = { ...iso500, areaM2: iso250.areaM2 - 100 };
    const nestFails = checkIsovistInvariants(origin, [wall], iso250, brokenNest);
    expect(nestFails.some((m) => m.includes("nesting violated"))).toBe(true);
  });

  it("handles duplicate or degenerate ring vertices without misclassifying containment", () => {
    const dupPoly: Occluder25D = {
      id: "dup-bldg",
      heightM: 25,
      ring: [
        { x: 50, y: -20 },
        { x: 50, y: -20 },
        { x: 80, y: -20 },
        { x: 80, y: 20 },
        { x: 50, y: 20 },
        { x: 50, y: -20 },
      ],
    };
    const origin: Point2D = { x: 0, y: 0 };
    expect(pointInRing2D(origin, dupPoly.ring)).toBe(false);
    expect(pointInRing2D({ x: 65, y: 0 }, dupPoly.ring)).toBe(true);
    expect(
      pointInRing2D(origin, [
        { x: 10, y: 10 },
        { x: 20, y: 20 },
        { x: 10, y: 10 },
      ]),
    ).toBe(false);

    const vis = checkPointVisibility2D(origin, { x: 120, y: 0 }, [dupPoly], 250);
    expect(vis.visible).toBe(false);
    expect(vis.blockingOccluderId).toBe("dup-bldg");
  });

  it("rejects non-finite observer coordinates or invalid radiusM in computeReferenceIsovist", () => {
    expect(() => computeReferenceIsovist({ x: Number.NaN, y: 0 }, [], 250)).toThrow(RangeError);
    expect(() => computeReferenceIsovist({ x: 0, y: 0 }, [], 0)).toThrow(RangeError);
  });

  it("validates off-origin observers and rotated CCW sweeps while rejecting CW winding", () => {
    for (const observer of [
      { x: 1500, y: 1500 },
      { x: 100, y: 100 },
    ]) {
      const westWall = boxOccluder("west-wall", observer.x - 20, observer.y - 30, observer.x - 10, observer.y + 30, 30);
      const iso250 = computeReferenceIsovist(observer, [westWall], 250);
      const iso500 = computeReferenceIsovist(observer, [westWall], 500);
      expect(checkIsovistInvariants(observer, [westWall], iso250, iso500)).toEqual([]);

      const rotIdx = Math.floor(iso250.vertices.length / 2);
      const rotated250 = {
        ...iso250,
        vertices: [...iso250.vertices.slice(rotIdx), ...iso250.vertices.slice(0, rotIdx)],
      };
      expect(checkIsovistInvariants(observer, [westWall], rotated250, iso500)).toEqual([]);

      const reversed250 = { ...iso250, vertices: [...iso250.vertices].reverse() };
      expect(
        checkIsovistInvariants(observer, [westWall], reversed250, iso500).some((m) =>
          m.includes("non-monotonic azimuth"),
        ),
      ).toBe(true);
    }
  });

  it("handles horizontal ray passing through diamond vertices, CW vs CCW rings, and signedRingArea2D", () => {
    const ccwDiamond: Point2D[] = [
      { x: 0, y: -10 },
      { x: 10, y: 0 },
      { x: 0, y: 10 },
      { x: -10, y: 0 },
    ];
    const cwDiamond = [...ccwDiamond].reverse();
    expect(signedRingArea2D(ccwDiamond)).toBeCloseTo(200, 8);
    expect(signedRingArea2D(cwDiamond)).toBeCloseTo(-200, 8);
    expect(ringArea2D(cwDiamond)).toBeCloseTo(200, 8);

    for (const poly of [ccwDiamond, cwDiamond]) {
      expect(pointInRing2D({ x: 0, y: 0 }, poly)).toBe(true);
      expect(pointInRing2D({ x: -5, y: 0 }, poly)).toBe(true);
      expect(pointInRing2D({ x: 10, y: 0 }, poly)).toBe(true);
      expect(pointInRing2D({ x: -15, y: 0 }, poly)).toBe(false);
      expect(pointInRing2D({ x: 15, y: 0 }, poly)).toBe(false);
    }
  });

  it("supports courtyard holes in oracle 2D/2.5D checks and pointInPolygonWithHoles2D", () => {
    const outer = boxOccluder("courtyard", -50, -50, 50, 50, 25).ring;
    const hole = boxOccluder("hole", -20, -20, 20, 20, 25).ring;
    expect(pointInPolygonWithHoles2D({ x: 0, y: 0 }, outer, [hole])).toBe(false);
    expect(pointInPolygonWithHoles2D({ x: 35, y: 0 }, outer, [hole])).toBe(true);

    const courtyard: Occluder25D = { id: "courtyard", heightM: 25, ring: outer, holes: [hole] };
    const refNear = computeReferenceIsovist({ x: 0, y: 0 }, [courtyard], 100);
    const refFar = computeReferenceIsovist({ x: 0, y: 0 }, [courtyard], 300);
    expect(refNear.observerInsideOccluderIds).toEqual([]);
    expect(refNear.areaM2).toBeCloseTo(1600, -1);
    expect(checkIsovistInvariants({ x: 0, y: 0 }, [courtyard], refNear, refFar)).toEqual([]);

    const los2d = checkPointVisibility2D({ x: 0, y: 0 }, { x: 80, y: 0 }, [courtyard], 300);
    expect(los2d.visible).toBe(false);
    expect(los2d.blockingOccluderId).toBe("courtyard");
    expect(los2d.blockingDistanceM).toBeCloseTo(20, 4);

    // excludeOccluderIds, zero-distance, and out-of-range checks in checkPointVisibility2D
    expect(
      checkPointVisibility2D({ x: 0, y: 0 }, { x: 80, y: 0 }, [courtyard], 300, {
        excludeOccluderIds: ["courtyard"],
      }).visible,
    ).toBe(true);
    expect(checkPointVisibility2D({ x: 0, y: 0 }, { x: 0, y: 0 }, [courtyard], 300).visible).toBe(true);
    expect(checkPointVisibility2D({ x: 0, y: 0 }, { x: 400, y: 0 }, [], 300).visible).toBe(false);
  });

  it("flags every checkIsovistInvariants fault class (range order, NaN, radius overrun, openness, nesting)", () => {
    const origin: Point2D = { x: 0, y: 0 };
    const iso250 = computeReferenceIsovist(origin, [], 250, { rayCount: 36 });
    const iso500 = computeReferenceIsovist(origin, [], 500, { rayCount: 36 });

    expect(checkIsovistInvariants(origin, [], iso500, iso250).some((m) => m.includes("range order"))).toBe(true);
    expect(
      checkIsovistInvariants(origin, [], { ...iso250, vertices: [{ x: 0, y: 0 }] }, iso500).some((m) =>
        m.includes("fewer than 3"),
      ),
    ).toBe(true);
    expect(
      checkIsovistInvariants(
        origin,
        [],
        { ...iso250, vertices: iso250.vertices.map((v, i) => (i === 0 ? { x: Number.NaN, y: 0 } : v)) },
        iso500,
      ).some((m) => m.includes("non-finite")),
    ).toBe(true);
    expect(
      checkIsovistInvariants(
        origin,
        [],
        { ...iso250, vertices: iso250.vertices.map((v, i) => (i === 0 ? { x: 400, y: 0 } : v)) },
        iso500,
      ).some((m) => m.includes("exceeds radiusM")),
    ).toBe(true);
    expect(
      checkIsovistInvariants(origin, [], { ...iso250, opennessRatio: 0.2 }, iso500).some((m) =>
        m.includes("opennessRatio"),
      ),
    ).toBe(true);
    expect(
      checkIsovistInvariants(origin, [], { ...iso250, maxSightlineM: 999 }, iso500).some((m) =>
        m.includes("maxSightlineM"),
      ),
    ).toBe(true);
  });
});
