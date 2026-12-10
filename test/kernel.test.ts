import { describe, expect, it, vi } from "vitest";

import {
  buildVisibilityIndex,
  checkVisibility25D,
  computeDualIsovist,
  computeIsovist,
} from "../src/kernel.js";
import {
  checkIsovistInvariants,
  checkReferenceVisibility25D,
  computeReferenceIsovist,
} from "../src/oracle.js";
import type { Occluder25D } from "../src/types.js";

function seededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function makeSyntheticCity(seed: number, count: number, maxRadius = 480): Occluder25D[] {
  const rand = seededRng(seed);
  const out: Occluder25D[] = [];
  for (let i = 0; i < count; i += 1) {
    const angle = rand() * Math.PI * 2;
    const dist = 20 + rand() * (maxRadius - 20);
    const cx = Math.cos(angle) * dist;
    const cy = Math.sin(angle) * dist;
    const hw = 8 + rand() * 18;
    const hh = 8 + rand() * 18;
    const heightM = 6 + rand() * 50;
    out.push({
      id: `b-${i}`,
      heightM,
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

describe("fast 2D dual-range isovist and 2.5D skyline visibility kernel", () => {
  it("passes 100% of geometric invariants and matches oracle openness across 25 randomized overlapping scenes", () => {
    for (let seed = 1; seed <= 25; seed += 1) {
      const buildings = makeSyntheticCity(seed * 997, 40);
      const observer = seed % 2 === 0 ? { x: 45, y: -35 } : { x: 0, y: 0 };

      const fast = computeDualIsovist(observer, buildings);
      const ref250 = computeReferenceIsovist(observer, buildings, 250);
      const ref500 = computeReferenceIsovist(observer, buildings, 500);

      expect(checkIsovistInvariants(observer, buildings, fast.near, fast.far), `seed ${seed}`).toEqual([]);
      expect(Math.abs(fast.near.opennessRatio - ref250.opennessRatio)).toBeLessThan(0.025);
      expect(Math.abs(fast.far.opennessRatio - ref500.opennessRatio)).toBeLessThan(0.025);
    }
  });

  it("handles concave L-shaped courtyards and overlapping footprints cleanly", () => {
    const lBlock: Occluder25D = {
      id: "l-courtyard",
      heightM: 28,
      ring: [
        { x: 25, y: -40 },
        { x: 85, y: -40 },
        { x: 85, y: -15 },
        { x: 45, y: -15 },
        { x: 45, y: 40 },
        { x: 25, y: 40 },
      ],
    };
    const overlappingAnnex: Occluder25D = {
      id: "annex-overlap",
      heightM: 22,
      ring: [
        { x: 35, y: -25 },
        { x: 95, y: -25 },
        { x: 95, y: 15 },
        { x: 35, y: 15 },
      ],
    };
    const occluders = [lBlock, overlappingAnnex];
    const observer = { x: 0, y: 0 };
    const dual = computeDualIsovist(observer, occluders, { nearRadiusM: 120, farRadiusM: 300 });
    expect(checkIsovistInvariants(observer, occluders, dual.near, dual.far)).toEqual([]);
    expect(dual.visibleArcDegById.get("l-courtyard")).toBeGreaterThan(60);
  });

  it("matches brute-force 2.5D skyline, hilltop terrain, and Amanatides-Woo DDA parity exactly", () => {
    const blocker: Occluder25D = {
      id: "front-block",
      heightM: 15,
      ring: [
        { x: -30, y: 45 },
        { x: 30, y: 45 },
        { x: 30, y: 55 },
        { x: -30, y: 55 },
      ],
    };
    const dual = computeDualIsovist({ x: 0, y: 0 }, [blocker], { observerGroundElevationM: 0 });

    const fastTower = checkVisibility25D(dual.index, { x: 0, y: 300, heightM: 381 });
    const refTower = checkReferenceVisibility25D({ x: 0, y: 0 }, { x: 0, y: 300, heightM: 381 }, [blocker], 500);
    expect(fastTower.visibility).toBe("visible_above_skyline");
    expect(fastTower.visibility).toBe(refTower.visibility);
    expect(fastTower.visibleHeightM).toBeCloseTo(refTower.visibleHeightM, 2);

    const fastLow = checkVisibility25D(dual.index, { x: 0, y: 150, heightM: 20 });
    const refLow = checkReferenceVisibility25D({ x: 0, y: 0 }, { x: 0, y: 150, heightM: 20 }, [blocker], 500);
    expect(fastLow.visibility).toBe("occluded");
    expect(fastLow.visibility).toBe(refLow.visibility);

    const fastHill = checkVisibility25D(dual.index, {
      x: 0,
      y: 200,
      heightM: 20,
      groundElevationM: 60,
    });
    const refHill = checkReferenceVisibility25D(
      { x: 0, y: 0, groundElevationM: 0 },
      { x: 0, y: 200, heightM: 20, groundElevationM: 60 },
      [blocker],
      500,
    );
    expect(fastHill.visibility).toBe("visible_above_skyline");
    expect(fastHill.visibility).toBe(refHill.visibility);

    // 60 randomized DDA rays (> 48 occluders forces lazy 64 m uniform grid + Amanatides-Woo DDA).
    const city120 = makeSyntheticCity(777, 120, 480);
    const cityDual = computeDualIsovist({ x: 12, y: -17 }, city120, { observerGroundElevationM: 0 });
    const rand = seededRng(2026);
    for (let i = 0; i < 60; i += 1) {
      const ang = rand() * Math.PI * 2;
      const dist = 25 + rand() * 440;
      const target = {
        x: 12 + Math.cos(ang) * dist,
        y: -17 + Math.sin(ang) * dist,
        heightM: 8 + rand() * 240,
      };
      const fastRes = checkVisibility25D(cityDual.index, target);
      const refRes = checkReferenceVisibility25D({ x: 12, y: -17 }, target, city120, 500);
      expect(fastRes.visibility, `DDA ray #${i}`).toBe(refRes.visibility);
      expect(fastRes.visibleHeightM, `DDA height #${i}`).toBeCloseTo(refRes.visibleHeightM, 2);
    }
  });

  it("evaluates groundElevationAt lazily only for occluders actually hit by a 2.5D ray", () => {
    const northBlock: Occluder25D = {
      id: "north",
      heightM: 12,
      ring: [
        { x: -15, y: 40 },
        { x: 15, y: 40 },
        { x: 15, y: 60 },
        { x: -15, y: 60 },
      ],
    };
    const southBlock: Occluder25D = {
      id: "south",
      heightM: 12,
      ring: [
        { x: -15, y: -60 },
        { x: 15, y: -60 },
        { x: 15, y: -40 },
        { x: -15, y: -40 },
      ],
    };

    const demSpy = vi.fn((_x: number, y: number) => (y > 0 ? 50 : 0));
    const index = buildVisibilityIndex({ x: 0, y: 0 }, [northBlock, southBlock], {
      observerGroundElevationM: 0,
      groundElevationAt: demSpy,
    });
    expect(demSpy).not.toHaveBeenCalled();

    // Ray heading due north intersects only northBlock -> demSpy called once and cached.
    const first = checkVisibility25D(index, { x: 0, y: 200, heightM: 30, groundElevationM: 0 });
    expect(demSpy).toHaveBeenCalledTimes(1);
    expect(first.visibility).toBe("occluded");

    // Second identical query reuses cached baseElevationM on northBlock -> still 1 call.
    const second = checkVisibility25D(index, { x: 0, y: 200, heightM: 30, groundElevationM: 0 });
    expect(demSpy).toHaveBeenCalledTimes(1);
    expect(second.visibility).toBe("occluded");
  });

  it("supports single-range computeIsovist and elevated observers overlooking shorter roofs", () => {
    const lowRoof: Occluder25D = {
      id: "low-roof",
      heightM: 20,
      ring: [
        { x: 30, y: -25 },
        { x: 60, y: -25 },
        { x: 60, y: 25 },
        { x: 30, y: 25 },
      ],
    };
    const tallTower: Occluder25D = {
      id: "tall-tower",
      heightM: 90,
      ring: [
        { x: 100, y: -25 },
        { x: 130, y: -25 },
        { x: 130, y: 25 },
        { x: 100, y: 25 },
      ],
    };

    const streetView = computeIsovist({ x: 0, y: 0 }, [lowRoof, tallTower], {
      radiusM: 250,
      eyeHeightM: 1.7,
    });
    const penthouseView = computeIsovist({ x: 0, y: 0 }, [lowRoof, tallTower], {
      radiusM: 250,
      eyeHeightM: 35,
    });

    expect(streetView.visibleArcDegById.has("low-roof")).toBe(true);
    expect(penthouseView.visibleArcDegById.has("low-roof")).toBe(false);
    expect(penthouseView.visibleArcDegById.has("tall-tower")).toBe(true);
    expect(penthouseView.isovist.opennessRatio).toBeGreaterThan(streetView.isovist.opennessRatio);
  });

  it("throws RangeError on invalid observer, radius, target, or rayCount arguments", () => {
    expect(() => computeDualIsovist({ x: Number.NaN, y: 0 }, [])).toThrow(RangeError);
    expect(() => computeDualIsovist({ x: 0, y: 0 }, [], { nearRadiusM: 300, farRadiusM: 200 })).toThrow(RangeError);
    expect(() => computeDualIsovist({ x: 0, y: 0 }, [], { rayCount: 12 })).toThrow(RangeError);
    expect(() => computeIsovist({ x: 0, y: 0 }, [], { radiusM: -10 })).toThrow(RangeError);
    expect(() => buildVisibilityIndex({ x: 0, y: 0 }, [], { eyeHeightM: -1 })).toThrow(RangeError);

    const idx = buildVisibilityIndex({ x: 0, y: 0 }, []);
    expect(() => checkVisibility25D(idx, { x: Number.NaN, y: 10, heightM: 20 })).toThrow(RangeError);
    expect(() => checkVisibility25D(idx, { x: 10, y: 10, heightM: Number.POSITIVE_INFINITY })).toThrow(RangeError);
    expect(() => checkVisibility25D(idx, { x: 10, y: 10, heightM: 20 }, { radiusM: 0 })).toThrow(RangeError);
  });

  it("matches oracle 2.5D visibility when observerGroundElevationM is non-zero and occluders omit baseElevationM", () => {
    const blocker: Occluder25D = {
      id: "plateau-block",
      heightM: 20,
      ring: [
        { x: -25, y: 50 },
        { x: 25, y: 50 },
        { x: 25, y: 65 },
        { x: -25, y: 65 },
      ],
    };
    const index = buildVisibilityIndex({ x: 0, y: 0 }, [blocker], {
      farRadiusM: 500,
      observerGroundElevationM: 120,
    });
    const target = { x: 0, y: 200, heightM: 30 };

    const fast = checkVisibility25D(index, target);
    const ref = checkReferenceVisibility25D(
      { x: 0, y: 0, groundElevationM: 120 },
      target,
      [blocker],
      500,
    );
    expect(fast.visibility).toBe("occluded");
    expect(fast.visibility).toBe(ref.visibility);
    expect(fast.maxObstructionAngleDeg).toBeCloseTo(ref.maxObstructionAngleDeg!, 6);
  });

  it("keeps DDA grid dimensions strictly bounded on very large radii and supports dynamic ray counts", () => {
    const wide = makeSyntheticCity(3141, 80, 40_000);
    const index = buildVisibilityIndex({ x: 0, y: 0 }, wide, { farRadiusM: 50_000 });
    const res = checkVisibility25D(index, { x: 10_000, y: 5_000, heightM: 120 });
    expect(res.distanceM).toBeCloseTo(Math.hypot(10_000, 5_000), 4);
    expect(index.grid).toBeDefined();
    expect(index.grid!.dim).toBeLessThanOrEqual(68);

    for (let rays = 36; rays <= 156; rays += 3) {
      const out = computeIsovist({ x: 0, y: 0 }, [], { radiusM: 100, rayCount: rays });
      expect(out.raysCast).toBe(rays);
    }
  });

  it("reports the true corridor centerline as dominantVistaAzimuthDeg in a symmetric north-south canyon", () => {
    const canyon: Occluder25D[] = [
      {
        id: "west-wall",
        heightM: 40,
        ring: [
          { x: -55, y: -220 },
          { x: -15, y: -220 },
          { x: -15, y: 220 },
          { x: -55, y: 220 },
        ],
      },
      {
        id: "east-wall",
        heightM: 40,
        ring: [
          { x: 15, y: -220 },
          { x: 55, y: -220 },
          { x: 55, y: 220 },
          { x: 15, y: 220 },
        ],
      },
    ];
    const out = computeDualIsovist({ x: 0, y: 0 }, canyon, { nearRadiusM: 250, farRadiusM: 500, rayCount: 360 });
    const az = out.far.dominantVistaAzimuthDeg;
    const distToCenterline = Math.min(az, Math.abs(az - 180), Math.abs(az - 360));
    expect(distToCenterline).toBeLessThanOrEqual(1.5);
  });

  it("matches linear (<= 48) and Amanatides-Woo DDA (> 48) 2.5D paths bit-for-bit across 100 rays", () => {
    const core48 = makeSyntheticCity(1337, 48, 420);
    // Add 5 far occluders on the outer perimeter to force DDA (> 48) without altering rays inside r=350 m.
    const farDummies: Occluder25D[] = Array.from({ length: 5 }, (_, i) => ({
      id: `far-dummy-${i}`,
      heightM: 30,
      ring: [
        { x: 460 + i * 5, y: 460 },
        { x: 464 + i * 5, y: 460 },
        { x: 464 + i * 5, y: 464 },
        { x: 460 + i * 5, y: 464 },
      ],
    }));

    const linearIdx = buildVisibilityIndex({ x: 0, y: 0 }, core48, { farRadiusM: 700 });
    const ddaIdx = buildVisibilityIndex({ x: 0, y: 0 }, [...core48, ...farDummies], { farRadiusM: 700 });
    expect(linearIdx.occluders.length).toBeLessThanOrEqual(48);
    expect(ddaIdx.occluders.length).toBeGreaterThan(48);

    const rand = seededRng(9090);
    for (let i = 0; i < 100; i += 1) {
      const ang = rand() * Math.PI * 2;
      const dist = 20 + rand() * 320;
      const target = {
        x: Math.cos(ang) * dist,
        y: Math.sin(ang) * dist,
        heightM: 5 + rand() * 200,
        ...(i % 7 === 0 ? { occluderId: core48[i % core48.length]!.id } : {}),
      };
      const lin = checkVisibility25D(linearIdx, target);
      const dda = checkVisibility25D(ddaIdx, target);
      expect(dda.visibility, `ray #${i}`).toBe(lin.visibility);
      expect(dda.blockingOccluderId, `ray #${i}`).toBe(lin.blockingOccluderId);
      expect(dda.visibleHeightM, `ray #${i}`).toBeCloseTo(lin.visibleHeightM, 8);
      if (lin.maxObstructionAngleDeg === null) {
        expect(dda.maxObstructionAngleDeg).toBeNull();
      } else {
        expect(dda.maxObstructionAngleDeg).toBeCloseTo(lin.maxObstructionAngleDeg, 8);
      }
    }
    expect(linearIdx.grid).toBeUndefined();
    expect(ddaIdx.grid).toBeDefined();
  });

  it("handles courtyard polygon holes cleanly for observers inside the courtyard vs inside the solid wall", () => {
    const courtyardBuilding: Occluder25D = {
      id: "courtyard-block",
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

    // Observer standing inside the open 40m x 40m courtyard sees enclosed 1,600 m² courtyard walls
    const inCourtyard = computeDualIsovist({ x: 0, y: 0 }, [courtyardBuilding], {
      nearRadiusM: 100,
      farRadiusM: 300,
    });
    expect(inCourtyard.near.observerInsideOccluderIds).toEqual([]);
    expect(inCourtyard.near.areaM2).toBeGreaterThan(1500);
    expect(inCourtyard.near.areaM2).toBeLessThan(1700);
    expect(checkIsovistInvariants({ x: 0, y: 0 }, [courtyardBuilding], inCourtyard.near, inCourtyard.far)).toEqual([]);

    // 2.5D sightlines from inside the courtyard are blocked by the 25 m courtyard walls
    const lowOutside = checkVisibility25D(inCourtyard.index, { x: 120, y: 0, heightM: 15 });
    expect(lowOutside.visibility).toBe("occluded");
    expect(lowOutside.blockingOccluderId).toBe("courtyard-block");

    const tallOutside = checkVisibility25D(inCourtyard.index, { x: 120, y: 0, heightM: 220 });
    expect(tallOutside.visibility).toBe("visible_above_skyline");
    expect(tallOutside.blockingOccluderId).toBe("courtyard-block");
    expect(tallOutside.visibleHeightM).toBeGreaterThan(50);

    // Observer standing inside the solid wall ring (x=35, y=0) IS excluded cleanly
    const inWall = computeDualIsovist({ x: 35, y: 0 }, [courtyardBuilding], {
      nearRadiusM: 100,
      farRadiusM: 300,
    });
    expect(inWall.near.observerInsideOccluderIds).toEqual(["courtyard-block"]);
  });

  it("handles giant walls with all vertices beyond farRadiusM and wide West walls crossing the -PI/+PI seam", () => {
    const giantEastWall: Occluder25D = {
      id: "giant-east",
      heightM: 30,
      ring: [
        { x: 30, y: -900 },
        { x: 50, y: -900 },
        { x: 50, y: 900 },
        { x: 30, y: 900 },
      ],
    };
    const wideWestWall: Occluder25D = {
      id: "wide-west",
      heightM: 30,
      ring: [
        { x: -20, y: -1200 },
        { x: -10, y: -1200 },
        { x: -10, y: 1200 },
        { x: -20, y: 1200 },
      ],
    };

    const out = computeDualIsovist({ x: 0, y: 0 }, [giantEastWall, wideWestWall], {
      nearRadiusM: 250,
      farRadiusM: 500,
    });
    expect(checkIsovistInvariants({ x: 0, y: 0 }, [giantEastWall, wideWestWall], out.near, out.far)).toEqual([]);
    expect(out.visibleArcDegById.get("giant-east")).toBeGreaterThan(150);
    expect(out.visibleArcDegById.get("wide-west")).toBeGreaterThan(150);
    // Due-West ray (index 0 at -PI) must hit wide-west at 10 m, never leak through seam
    expect(out.rayBestT[0]).toBeCloseTo(10, 4);
  });

  it("isolates returned arrays across consecutive calls and reports multiple overlapping containing footprints", () => {
    const cityA = makeSyntheticCity(101, 25, 300);
    const cityB = makeSyntheticCity(202, 60, 400);

    const first = computeDualIsovist({ x: 0, y: 0 }, cityA);
    const snapRayBestT = Array.from(first.rayBestT);
    const snapNearVerts = first.near.vertices.map((v) => ({ ...v }));

    computeDualIsovist({ x: 25, y: -25 }, cityB);
    expect(Array.from(first.rayBestT)).toEqual(snapRayBestT);
    expect(first.near.vertices).toEqual(snapNearVerts);

    const overlap1: Occluder25D = {
      id: "ov-1",
      heightM: 20,
      ring: [
        { x: -15, y: -15 },
        { x: 15, y: -15 },
        { x: 15, y: 15 },
        { x: -15, y: 15 },
      ],
    };
    const overlap2: Occluder25D = {
      id: "ov-2",
      heightM: 20,
      ring: [
        { x: -10, y: -10 },
        { x: 20, y: -10 },
        { x: 20, y: 20 },
        { x: -10, y: 20 },
      ],
    };
    const multiInside = computeDualIsovist({ x: 0, y: 0 }, [overlap1, overlap2]);
    expect(multiInside.near.observerInsideOccluderIds).toEqual(["ov-1", "ov-2"]);
  });

  it("handles 2.5D edge cases: zero distance, exact radius, DEM NaN fallback, custom defaultHeight, and stampTick rollover", () => {
    const unknownHeightWall: Occluder25D = {
      id: "unknown-h",
      heightM: 0,
      ring: [
        { x: -20, y: 40 },
        { x: 20, y: 40 },
        { x: 20, y: 50 },
        { x: -20, y: 50 },
      ],
    };

    const nanDem = vi.fn(() => Number.NaN);
    const idx = buildVisibilityIndex({ x: 0, y: 0 }, [unknownHeightWall], {
      farRadiusM: 200,
      observerGroundElevationM: 15,
      defaultOccluderHeightM: 30,
      groundElevationAt: nanDem,
    });

    // Zero distance target (observer location)
    const zeroDist = checkVisibility25D(idx, { x: 0, y: 0, heightM: 10 });
    expect(zeroDist.visibility).toBe("directly_visible");
    expect(zeroDist.distanceM).toBe(0);

    // Exact radius boundary (200 m East, unobstructed) vs 200.1 m out_of_range
    expect(checkVisibility25D(idx, { x: 200, y: 0, heightM: 10 }).visibility).toBe("directly_visible");
    expect(checkVisibility25D(idx, { x: 200.1, y: 0, heightM: 10 }).visibility).toBe("out_of_range");

    // Unknown height uses defaultOccluderHeightM=30 and NaN DEM falls back safely to observerGroundElevationM=15
    const blocked = checkVisibility25D(idx, { x: 0, y: 120, heightM: 25 });
    expect(blocked.visibility).toBe("occluded");
    expect(nanDem).toHaveBeenCalledTimes(1);
    // Repeated check reuses cached finite fallback -> still 1 DEM call
    expect(checkVisibility25D(idx, { x: 0, y: 120, heightM: 25 }).visibility).toBe("occluded");
    expect(nanDem).toHaveBeenCalledTimes(1);

    // minClearanceDeg threshold toggles visible_above_skyline vs occluded
    const clearanceTarget = { x: 0, y: 120, heightM: 90 };
    expect(checkVisibility25D(idx, clearanceTarget, { minClearanceDeg: 0 }).visibility).toBe("visible_above_skyline");
    expect(checkVisibility25D(idx, clearanceTarget, { minClearanceDeg: 45 }).visibility).toBe("occluded");

    // Negative target height clamps cleanly to 0
    const negH = checkVisibility25D(idx, { x: 50, y: 0, heightM: -5 });
    expect(negH.visibility).toBe("directly_visible");
    expect(negH.visibleHeightM).toBe(0);

    // nearRadiusM === farRadiusM & empty scene
    const equalDual = computeDualIsovist({ x: 0, y: 0 }, [], { nearRadiusM: 180, farRadiusM: 180 });
    expect(equalDual.near.areaM2).toBeCloseTo(equalDual.far.areaM2, 6);
    expect(equalDual.near.opennessRatio).toBeGreaterThan(0.999);

    // Force Int32 stampTick rollover on DDA grid
    const city60 = makeSyntheticCity(555, 60, 400);
    const ddaIdx = buildVisibilityIndex({ x: 0, y: 0 }, city60, { farRadiusM: 500 });
    const before = checkVisibility25D(ddaIdx, { x: 100, y: 100, heightM: 80 });
    ddaIdx.grid!.stampTick = 0x7fffffff;
    const after = checkVisibility25D(ddaIdx, { x: 100, y: 100, heightM: 80 });
    expect(after).toEqual(before);
    expect(ddaIdx.grid!.stampTick).toBe(1);
  });

  it("scales cleanly to 1,500 dense urban buildings", () => {
    const dense = makeSyntheticCity(4242, 1500, 500);
    const warm = computeDualIsovist({ x: 0, y: 0 }, dense);
    expect(warm.index.buildingsEvaluated).toBeGreaterThan(1000);
    expect(warm.raysCast).toBe(360);
    expect(warm.near.opennessRatio).toBeGreaterThanOrEqual(0);
    expect(warm.near.opennessRatio).toBeLessThanOrEqual(1);
    expect(warm.near.areaM2).toBeLessThanOrEqual(warm.far.areaM2 + 1e-2);
  });

  it("culls out-of-range dirty/closed/NaN occluders before ring normalization without changing in-range results", () => {
    const inRangeClosed: Occluder25D = {
      id: "in-range-closed",
      heightM: 25,
      ring: [
        { x: 40, y: -20 },
        { x: 40, y: -20 }, // consecutive duplicate
        { x: 70, y: -20 },
        { x: 70, y: 20 },
        { x: 40, y: 20 },
        { x: 40, y: -20 }, // duplicate closing vertex
      ],
    };
    const inRangeDegenerate: Occluder25D = {
      id: "in-range-degen",
      heightM: 25,
      ring: [
        { x: 10, y: 10 },
        { x: 10, y: 10 },
        { x: 10, y: 10 },
        { x: 10, y: 10 },
      ],
    };
    const inRangeNaN: Occluder25D = {
      id: "in-range-nan",
      heightM: 25,
      ring: [
        { x: 20, y: 20 },
        { x: Number.NaN, y: 20 },
        { x: 30, y: 30 },
      ],
    };
    const farClosed: Occluder25D = {
      id: "far-closed",
      heightM: 40,
      ring: [
        { x: 900, y: 900 },
        { x: 940, y: 900 },
        { x: 940, y: 940 },
        { x: 900, y: 940 },
        { x: 900, y: 900 },
      ],
    };

    const idx = buildVisibilityIndex(
      { x: 0, y: 0 },
      [inRangeClosed, inRangeDegenerate, inRangeNaN, farClosed],
      { farRadiusM: 300 },
    );
    expect(idx.occluders).toHaveLength(1);
    expect(idx.occluders[0]?.id).toBe("in-range-closed");
    expect(idx.occluders[0]?.ring).toHaveLength(4);
    expect(idx.occluders[0]?.minX).toBe(40);
    expect(idx.occluders[0]?.maxX).toBe(70);
  });
});
