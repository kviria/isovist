import { checkVisibility25D, computeDualIsovist, computeSkylineProfile } from "../dist/esm/index.js";

function seededRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function makeCity(seed, count, maxRadius = 500) {
  const rand = seededRng(seed);
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const angle = rand() * Math.PI * 2;
    const dist = 18 + rand() * (maxRadius - 18);
    const cx = Math.cos(angle) * dist;
    const cy = Math.sin(angle) * dist;
    const hw = 7 + rand() * 16;
    const hh = 7 + rand() * 16;
    const heightM = 6 + rand() * 75;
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

function makeTargets(seed, count) {
  const rand = seededRng(seed);
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const ang = rand() * Math.PI * 2;
    const dist = 40 + rand() * 440;
    out.push({
      x: Math.cos(ang) * dist,
      y: Math.sin(ang) * dist,
      heightM: 12 + rand() * 240,
    });
  }
  return out;
}

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const p50 = sorted[Math.floor(sorted.length * 0.5)];
  const p95 = sorted[Math.floor(sorted.length * 0.95)];
  const min = sorted[0];
  return { p50, p95, min };
}

const scenarios = [
  { label: "Medium neighborhood (200 bldgs)", count: 200, maxR: 500, iters: 80 },
  { label: "Dense urban district (500 bldgs)", count: 500, maxR: 500, iters: 60 },
  { label: "Manhattan-density core (1,500 bldgs)", count: 1500, maxR: 500, iters: 40 },
  { label: "Wide spatial tile (3,500 bldgs / 1.2km)", count: 3500, maxR: 1200, iters: 40 },
];

const targets50 = makeTargets(9001, 50);

console.log(
  `Node ${process.version} | Dual-Range 250m/500m (360 rays) + 360° Skyline/SVF + 50x 2.5D DDA\n`,
);
console.log(
  `${"Scenario".padEnd(40)} | ${"Dual 2D p50".padStart(11)} | ${"Dual 2D p95".padStart(11)} | ${"Skyline p50".padStart(11)} | ${"50x DDA p50".padStart(11)}`,
);
console.log("-".repeat(97));

for (const s of scenarios) {
  const buildings = makeCity(4242 + s.count, s.count, s.maxR);
  const observer = { x: 0, y: 0 };

  // Warm up JIT
  for (let w = 0; w < 5; w += 1) {
    const res = computeDualIsovist(observer, buildings);
    computeSkylineProfile(res.index);
    for (const t of targets50) checkVisibility25D(res.index, t);
  }

  const dualTimes = [];
  const skyTimes = [];
  const ddaTimes = [];

  for (let i = 0; i < s.iters; i += 1) {
    const t0 = performance.now();
    const res = computeDualIsovist(observer, buildings);
    const t1 = performance.now();
    computeSkylineProfile(res.index);
    const t2 = performance.now();
    for (const t of targets50) checkVisibility25D(res.index, t);
    const t3 = performance.now();
    dualTimes.push(t1 - t0);
    skyTimes.push(t2 - t1);
    ddaTimes.push(t3 - t2);
  }

  const dStats = stats(dualTimes);
  const sStats = stats(skyTimes);
  const vStats = stats(ddaTimes);

  console.log(
    `${s.label.padEnd(40)} | ${(dStats.p50.toFixed(2) + " ms").padStart(11)} | ${(dStats.p95.toFixed(2) + " ms").padStart(11)} | ${(sStats.p50.toFixed(2) + " ms").padStart(11)} | ${(vStats.p50.toFixed(2) + " ms").padStart(11)}`,
  );
}
