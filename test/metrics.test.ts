import { describe, expect, it } from "vitest";

import { computeIsovist } from "../src/kernel.js";
import { computeIsovistMetrics } from "../src/metrics.js";
import { computeReferenceIsovist } from "../src/oracle.js";
import type { Occluder25D } from "../src/types.js";

function box(id: string, minX: number, minY: number, maxX: number, maxY: number, heightM = 25): Occluder25D {
  return {
    id,
    heightM,
    ring: [
      { x: minX, y: minY },
      { x: maxX, y: minY },
      { x: maxX, y: maxY },
      { x: minX, y: maxY },
    ],
  };
}

describe("Benedikt (1979) space syntax isovist metrics", () => {
  it("matches exact analytical circle metrics even at large off-origin coordinates", () => {
    const observer = { x: 50_000, y: -40_000 };
    const radiusM = 200;
    const { isovist } = computeIsovist(observer, [], { radiusM, rayCount: 360 });
    const m = computeIsovistMetrics(isovist);

    expect(m.areaM2).toBeCloseTo(Math.PI * radiusM * radiusM, -2);
    expect(m.opennessRatio).toBeGreaterThan(0.999);
    expect(m.perimeterM).toBeCloseTo(2 * Math.PI * radiusM, 0);
    expect(m.compactness).toBeGreaterThan(0.999);
    expect(m.compactness).toBeLessThanOrEqual(1);
    expect(m.occlusivityM).toBe(0);
    expect(m.centroid.x).toBeCloseTo(observer.x, 5);
    expect(m.centroid.y).toBeCloseTo(observer.y, 5);
    expect(m.driftM).toBeLessThan(1e-5);
    expect(m.minSightlineM).toBeCloseTo(radiusM, 6);
    expect(m.meanSightlineM).toBeCloseTo(radiusM, 6);
    expect(m.maxSightlineM).toBeCloseTo(radiusM, 6);
    expect(m.radialStdDevM).toBeLessThan(1e-6);
  });

  it("matches exact analytical 90° sector centroid, compactness, zero occlusivity, and apex-free sightlines", () => {
    const observer = { x: 100, y: -50 };
    const radiusM = 200;
    const { isovist } = computeIsovist(observer, [], {
      radiusM,
      fovDeg: 90,
      facingAzimuthDeg: 0,
      rayCount: 91,
    });
    const m = computeIsovistMetrics(isovist);

    // Analytical sector perimeter = 2R + (π/2)R
    const expectedPerimeter = 2 * radiusM + (Math.PI / 2) * radiusM;
    // Analytical sector compactness = 4π * (πR²/4) / P² = π² / (2 + π/2)²
    const expectedCompactness = (Math.PI * Math.PI) / ((2 + Math.PI / 2) * (2 + Math.PI / 2));
    // Analytical circular sector centroid distance from apex: (4 R sin(α/2)) / (3 α)
    const alpha = Math.PI / 2;
    const expectedDrift = (4 * radiusM * Math.sin(alpha / 2)) / (3 * alpha);

    expect(m.perimeterM).toBeCloseTo(expectedPerimeter, 0);
    expect(m.compactness).toBeCloseTo(expectedCompactness, 3);
    // Frustum legs anchored at observer are synthetic clip bounds, not occluding edges
    expect(m.occlusivityM).toBe(0);
    expect(m.driftM).toBeCloseTo(expectedDrift, 1);
    expect(m.driftAzimuthDeg).toBeCloseTo(0, 1);
    expect(m.centroid.x).toBeCloseTo(observer.x, 1);
    expect(m.centroid.y).toBeCloseTo(observer.y + expectedDrift, 1);
    // Observer apex vertices[0] must NOT drag minSightlineM down to 0
    expect(m.minSightlineM).toBeCloseTo(radiusM, 6);
    expect(m.meanSightlineM).toBeCloseTo(radiusM, 6);
    expect(m.maxSightlineM).toBeCloseTo(radiusM, 6);
    expect(m.radialStdDevM).toBeLessThan(1e-6);
  });

  it("matches exact analytical shadow occlusivity and visual drift behind a rectangular building", () => {
    const observer = { x: 0, y: 0 };
    const radiusM = 250;
    const eastBlock = box("east-block", 50, -30, 80, 30, 25);

    const fast = computeIsovist(observer, [eastBlock], { radiusM, rayCount: 360 }).isovist;
    const ref = computeReferenceIsovist(observer, [eastBlock], radiusM, { rayCount: 360 });

    const fastM = computeIsovistMetrics(fast);
    const refM = computeIsovistMetrics(ref);

    // Exact shadow boundary = 2 * (R - hypot(50, 30)) = 2 * (250 - 58.3095) = 383.38 m
    const exactOcclusivity = 2 * (radiusM - Math.hypot(50, 30));
    expect(Math.abs(fastM.occlusivityM - exactOcclusivity) / exactOcclusivity).toBeLessThan(0.025);
    expect(Math.abs(refM.occlusivityM - exactOcclusivity) / exactOcclusivity).toBeLessThan(0.01);

    // Visual drift pulls due West (270°), opposite the East-blocking building
    expect(fastM.driftM).toBeGreaterThan(20);
    expect(fastM.driftAzimuthDeg).toBeCloseTo(270, 0);
    expect(fastM.minSightlineM).toBeCloseTo(50, 1);
    expect(fastM.maxSightlineM).toBeCloseTo(radiusM, 3);
    expect(fastM.radialStdDevM).toBeGreaterThan(40);
  });

  it("separates enclosed square courtyard (0 occlusivity, π/4 compactness) from narrow street canyon", () => {
    const courtyard: Occluder25D = {
      id: "courtyard",
      heightM: 25,
      ring: [
        { x: -50, y: -50 },
        { x: 50, y: -50 },
        { x: 50, y: 50 },
        { x: -50, y: 50 },
      ],
      holes: [
        [
          { x: -20, y: -20 },
          { x: 20, y: -20 },
          { x: 20, y: 20 },
          { x: -20, y: 20 },
        ],
      ],
    };
    const courtIso = computeIsovist({ x: 0, y: 0 }, [courtyard], { radiusM: 200 }).isovist;
    const courtM = computeIsovistMetrics(courtIso);
    expect(courtM.perimeterM).toBeCloseTo(160, -1);
    expect(courtM.compactness).toBeCloseTo(Math.PI / 4, 2);
    expect(courtM.occlusivityM).toBe(0);
    expect(courtM.driftM).toBeLessThan(1);

    // Narrow north-south corridor: grazing straight walls must NOT inflate occlusivity!
    const canyon: Occluder25D[] = [
      box("west-wall", -55, -180, -15, 180, 40),
      box("east-wall", 15, -180, 55, 180, 40),
    ];
    const canyonIso = computeIsovist({ x: 0, y: 0 }, canyon, { radiusM: 300 }).isovist;
    const canyonM = computeIsovistMetrics(canyonIso);
    expect(canyonM.compactness).toBeLessThan(0.35);
    // 4 shadow jumps from (±15, ±180) at r=180.62 m out to horizon r=300 m -> ~4 * 119.4 = 477.5 m
    const expectedCanyonOcc = 4 * (300 - Math.hypot(15, 180));
    expect(canyonM.occlusivityM).toBeGreaterThan(expectedCanyonOcc * 0.8);
    expect(canyonM.occlusivityM).toBeLessThan(expectedCanyonOcc * 1.25);
  });

  it("handles degenerate polygons and validates metric options cleanly", () => {
    const emptyIso = {
      observer: { x: 5, y: 5 },
      radiusM: 100,
      vertices: [],
      areaM2: 0,
      opennessRatio: 0,
      maxSightlineM: 0,
    };
    const m = computeIsovistMetrics(emptyIso);
    expect(m.perimeterM).toBe(0);
    expect(m.compactness).toBe(0);
    expect(m.occlusivityM).toBe(0);
    expect(m.centroid).toEqual({ x: 5, y: 5 });

    const { isovist } = computeIsovist({ x: 0, y: 0 }, [], { radiusM: 100 });
    expect(() => computeIsovistMetrics(isovist, { occlusivityJumpM: -1 })).toThrow(RangeError);
    expect(() => computeIsovistMetrics(isovist, { occlusivityAlignment: 0 })).toThrow(RangeError);
    expect(() => computeIsovistMetrics(isovist, { occlusivityAlignment: 1.5 })).toThrow(RangeError);
  });
});
