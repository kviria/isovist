import { describe, expect, it, vi } from "vitest";

import { buildVisibilityIndex, computeSkylineProfile } from "../src/kernel.js";
import { computeReferenceSkylineProfile } from "../src/oracle.js";
import type { Occluder25D, Point2D } from "../src/types.js";

function seededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function box(
  id: string,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  heightM: number,
  baseElevationM?: number,
): Occluder25D {
  return {
    id,
    heightM,
    ...(baseElevationM !== undefined ? { baseElevationM } : {}),
    ring: [
      { x: minX, y: minY },
      { x: maxX, y: minY },
      { x: maxX, y: maxY },
      { x: minX, y: maxY },
    ],
  };
}

function makeUrbanCity(seed: number, count: number, maxRadius = 460): Occluder25D[] {
  const rand = seededRng(seed);
  const out: Occluder25D[] = [];
  for (let i = 0; i < count; i += 1) {
    const angle = rand() * Math.PI * 2;
    const dist = 20 + rand() * (maxRadius - 20);
    const cx = Math.cos(angle) * dist;
    const cy = Math.sin(angle) * dist;
    const hw = 7 + rand() * 16;
    const hh = 7 + rand() * 16;
    out.push(box(`b-${i}`, cx - hw, cy - hh, cx + hw, cy + hh, 5 + rand() * 95));
  }
  return out;
}

describe("2.5D skyline elevation profile and exact Sky View Factor (SVF)", () => {
  it("matches Oke (1981) exact analytical street canyon SVF = w / sqrt(w^2 + H^2) across aspect ratios", () => {
    const halfWidth = 20;
    const canyonLength = 8000;
    for (const wallHeightM of [10, 20, 40, 80]) {
      const canyon: Occluder25D[] = [
        box("west-wall", -(halfWidth + 20), -canyonLength, -halfWidth, canyonLength, wallHeightM),
        box("east-wall", halfWidth, -canyonLength, halfWidth + 20, canyonLength, wallHeightM),
      ];
      const profile = computeSkylineProfile({ x: 0, y: 0 }, canyon, {
        radiusM: 10_000,
        eyeHeightM: 0,
        rayCount: 720,
      });
      const theoreticalSvf = halfWidth / Math.hypot(halfWidth, wallHeightM);
      expect(Math.abs(profile.skyViewFactor - theoreticalSvf), `H=${wallHeightM}`).toBeLessThan(0.002);
      // Due East (90°) and due West (270°) achieve exact peak elevation atan(H / w)
      const expectedPeakDeg = (Math.atan2(wallHeightM, halfWidth) * 180) / Math.PI;
      expect(profile.maxElevationDeg).toBeCloseTo(expectedPeakDeg, 3);
      // Due North (0°) and due South (180°) look straight down the open canyon -> 0° sky
      expect(profile.elevationAnglesDeg[0]).toBe(0);
      expect(profile.elevationAnglesDeg[360]).toBe(0);
    }
  });

  it("matches analytical circular courtyard SVF = cos^2(atan(H / R)) exactly", () => {
    // 72-gon ring wall around the observer at radius 25 m, height 25 m above eye level (45° all around)
    const segments = 72;
    const innerR = 25;
    const outerR = 35;
    const outer: Point2D[] = [];
    const hole: Point2D[] = [];
    for (let i = 0; i < segments; i += 1) {
      const a = (Math.PI * 2 * i) / segments;
      outer.push({ x: Math.cos(a) * outerR, y: Math.sin(a) * outerR });
      hole.push({ x: Math.cos(a) * innerR, y: Math.sin(a) * innerR });
    }
    const rotunda: Occluder25D = { id: "rotunda", heightM: 25, ring: outer, holes: [hole] };
    const profile = computeSkylineProfile({ x: 0, y: 0 }, [rotunda], {
      radiusM: 100,
      eyeHeightM: 0,
      rayCount: 360,
    });
    expect(profile.skyViewFactor).toBeCloseTo(0.5, 2);
    expect(profile.meanElevationDeg).toBeCloseTo(45, 0);
    expect(profile.tallestBlockerId).toBe("rotunda");
  });

  it("returns SVF = 1.0 on open sky, elevated observers above roofs, and hilltop views over valley buildings", () => {
    const empty = computeSkylineProfile({ x: 0, y: 0 }, []);
    expect(empty.skyViewFactor).toBe(1);
    expect(empty.meanElevationDeg).toBe(0);
    expect(empty.maxElevationDeg).toBe(0);
    expect(empty.tallestBlockerId).toBeNull();
    expect(empty.blockingDistancesM[0]).toBe(Infinity);
    expect(empty.blockingOccluderIds[0]).toBeNull();

    const lowTown = [box("low-1", 20, -20, 40, 20, 20), box("low-2", -40, 20, -20, 40, 30)];
    const penthouse = computeSkylineProfile({ x: 0, y: 0 }, lowTown, { eyeHeightM: 40 });
    expect(penthouse.skyViewFactor).toBe(1);
    expect(penthouse.tallestBlockerId).toBeNull();

    // Observer on 80 m hill looking over 40 m building sitting at 10 m valley elevation (top 50 m < eye 81.7 m)
    const valleyBuilding = box("valley", -30, 40, 30, 60, 40, 10);
    const hilltop = computeSkylineProfile({ x: 0, y: 0 }, [valleyBuilding], {
      observerGroundElevationM: 80,
      eyeHeightM: 1.7,
    });
    expect(hilltop.skyViewFactor).toBe(1);
    expect(hilltop.tallestBlockerId).toBeNull();
  });

  it("resolves taller background towers rising behind shorter foreground buildings and supports index + radiusM overloads", () => {
    const fg = box("fg-low", -30, 45, 30, 55, 15);
    const bg = box("bg-tower", -25, 200, 25, 230, 220);
    const buildings = [fg, bg];

    const index = buildVisibilityIndex({ x: 0, y: 0 }, buildings, { farRadiusM: 400, eyeHeightM: 1.7 });
    const fromIndex = computeSkylineProfile(index);
    const fromRaw = computeSkylineProfile({ x: 0, y: 0 }, buildings, { radiusM: 400, eyeHeightM: 1.7 });

    // Both overloads match bit-for-bit
    expect(fromIndex.skyViewFactor).toBe(fromRaw.skyViewFactor);
    expect(Array.from(fromIndex.elevationAnglesDeg)).toEqual(Array.from(fromRaw.elevationAnglesDeg));
    expect(fromIndex.blockingOccluderIds).toEqual(fromRaw.blockingOccluderIds);

    // Due North (index 0, azimuth 0°) must pick bg-tower rising above fg-low
    const expectedBgAngle = (Math.atan2(220 - 1.7, 200) * 180) / Math.PI;
    expect(fromIndex.azimuthsDeg[0]).toBe(0);
    expect(fromIndex.blockingOccluderIds[0]).toBe("bg-tower");
    expect(fromIndex.blockingDistancesM[0]).toBeCloseTo(200, 4);
    expect(fromIndex.elevationAnglesDeg[0]).toBeCloseTo(expectedBgAngle, 6);
    expect(fromIndex.tallestBlockerId).toBe("bg-tower");

    // radiusM override to 120 m excludes bg-tower at 200 m -> fg-low defines the North skyline
    const nearOnly = computeSkylineProfile(index, { radiusM: 120 });
    const expectedFgAngle = (Math.atan2(15 - 1.7, 45) * 180) / Math.PI;
    expect(nearOnly.blockingOccluderIds[0]).toBe("fg-low");
    expect(nearOnly.elevationAnglesDeg[0]).toBeCloseTo(expectedFgAngle, 6);
    expect(nearOnly.skyViewFactor).toBeGreaterThan(fromIndex.skyViewFactor);
  });

  it("evaluates groundElevationAt lazily only for intersected buildings and caches across repeated skyline calls", () => {
    const northHill = box("north-hill", -20, 40, 20, 60, 20);
    const southValley = box("south-valley", -20, -60, 20, -40, 20);
    const farUnused = box("south-far", -20, -250, 20, -220, 50);

    const demSpy = vi.fn((_x: number, y: number) => (y > 0 ? 40 : -30));
    const index = buildVisibilityIndex({ x: 0, y: 0 }, [northHill, southValley, farUnused], {
      farRadiusM: 400,
      observerGroundElevationM: 0,
      eyeHeightM: 1.7,
      groundElevationAt: demSpy,
    });
    expect(demSpy).not.toHaveBeenCalled();

    // North-facing 90° FOV only intersects northHill -> 1 DEM call total (south blocks skipped!)
    const northFov = computeSkylineProfile(index, { fovDeg: 90, facingAzimuthDeg: 0 });
    expect(demSpy).toHaveBeenCalledTimes(1);
    expect(northFov.tallestBlockerId).toBe("north-hill");
    expect(northFov.maxElevationDeg).toBeCloseTo((Math.atan2(40 + 20 - 1.7, 40) * 180) / Math.PI, 4);

    // Repeating the same call reuses cached baseElevationM -> still 1 call
    const repeat = computeSkylineProfile(index, { fovDeg: 90, facingAzimuthDeg: 0 });
    expect(demSpy).toHaveBeenCalledTimes(1);
    expect(repeat.skyViewFactor).toBe(northFov.skyViewFactor);

    // Full 360° profile queries southValley (top = -30 + 20 = -10 < 1.7 -> early exit, 0° skyline) & farUnused
    const full = computeSkylineProfile(index);
    expect(demSpy).toHaveBeenCalledTimes(3);
    expect(full.blockingOccluderIds[180]).toBe("south-far");
  });

  it("matches independent brute-force computeReferenceSkylineProfile across 25 randomized dense scenes (360° & partial FOV)", () => {
    const fovVariants = [
      { fovDeg: 360, facingAzimuthDeg: undefined, rayCount: 360 },
      { fovDeg: 360, facingAzimuthDeg: undefined, rayCount: 50 }, // non-multiple-of-4 rayCount
      { fovDeg: 90, facingAzimuthDeg: 270, rayCount: 91 }, // crosses West -PI/+PI seam
      { fovDeg: 120, facingAzimuthDeg: 0, rayCount: 121 }, // crosses North 0°/360° seam
      { fovDeg: 270, facingAzimuthDeg: 180, rayCount: 136 }, // > 180° FOV
    ] as const;

    for (let seed = 1; seed <= 25; seed += 1) {
      const count = seed <= 10 ? 140 : 45; // exercises 2-pass 8-octant slope culling heavily
      const buildings = makeUrbanCity(seed * 613, count, 450);
      const observer = seed % 2 === 0 ? { x: 25, y: -18 } : { x: 0, y: 0 };
      const variant = fovVariants[seed % fovVariants.length]!;
      const groundElevationAt =
        seed % 3 === 0 ? (x: number, y: number) => 0.04 * x - 0.03 * y + 10 : undefined;

      const opts = {
        radiusM: 450,
        eyeHeightM: 1.7,
        observerGroundElevationM: 5,
        rayCount: variant.rayCount,
        fovDeg: variant.fovDeg,
        ...(variant.facingAzimuthDeg !== undefined ? { facingAzimuthDeg: variant.facingAzimuthDeg } : {}),
        ...(groundElevationAt ? { groundElevationAt } : {}),
      };

      const fast = computeSkylineProfile(observer, buildings, opts);
      const ref = computeReferenceSkylineProfile(observer, buildings, opts);

      expect(fast.skyViewFactor, `svf seed ${seed}`).toBeCloseTo(ref.skyViewFactor, 6);
      expect(fast.meanElevationDeg, `mean seed ${seed}`).toBeCloseTo(ref.meanElevationDeg, 5);
      expect(fast.maxElevationDeg, `max seed ${seed}`).toBeCloseTo(ref.maxElevationDeg, 5);

      for (let k = 0; k < fast.raysCast; k += 1) {
        expect(fast.azimuthsDeg[k], `az seed ${seed} k=${k}`).toBeCloseTo(ref.azimuthsDeg[k]!, 8);
        expect(fast.elevationAnglesDeg[k], `elev seed ${seed} k=${k}`).toBeCloseTo(ref.elevationAnglesDeg[k]!, 5);
        if (Number.isFinite(ref.blockingDistancesM[k]!)) {
          expect(fast.blockingDistancesM[k], `dist seed ${seed} k=${k}`).toBeCloseTo(ref.blockingDistancesM[k]!, 3);
        } else {
          expect(fast.blockingDistancesM[k]).toBe(Infinity);
        }
      }
    }
  });

  it("throws RangeError on invalid skyline options", () => {
    const idx = buildVisibilityIndex({ x: 0, y: 0 }, []);
    expect(() => computeSkylineProfile(idx, { radiusM: 0 })).toThrow(RangeError);
    expect(() => computeSkylineProfile(idx, { fovDeg: 90 })).toThrow(RangeError);
    expect(() => computeSkylineProfile(idx, { rayCount: 10 })).toThrow(RangeError);
    expect(() => computeSkylineProfile({ x: Number.NaN, y: 0 }, [])).toThrow(RangeError);
    expect(() => computeReferenceSkylineProfile({ x: 0, y: 0 }, [], { radiusM: -5 })).toThrow(RangeError);
  });
});
