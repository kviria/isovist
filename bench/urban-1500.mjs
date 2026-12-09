import { checkVisibility25D, computeDualIsovist } from "../dist/esm/index.js";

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
  { label: "Medium neighborhood (200 buildings)", count: 200, iters: 80 },
  { label: "Dense urban district (500 buildings)", count: 500, iters: 60 },
  { label: "Manhattan-density core (1,500 buildings)", count: 1500, iters: 40 },
];

const targets50 = makeTargets(9001, 50);

console.log(`Node ${process.version} | Dual-Range 250m/500m (360 rays) + 50x 2.5D DDA skyline queries\n`);
console.log(
  `${"Scenario".padEnd(42)} | ${"Dual 2D p50".padStart(11)} | ${"Dual 2D p95".padStart(11)} | ${"50x 2.5D p50".padStart(12)}`,
);
console.log("-".repeat(86));

for (const s of scenarios) {
  const buildings = makeCity(4242 + s.count, s.count, 500);
  const observer = { x: 0, y: 0 };

  // Warm up JIT
  for (let w = 0; w < 5; w += 1) {
    const res = computeDualIsovist(observer, buildings);
    for (const t of targets50) checkVisibility25D(res.index, t);
  }

  const dualTimes = [];
  const ddaTimes = [];

  for (let i = 0; i < s.iters; i += 1) {
    const t0 = performance.now();
    const res = computeDualIsovist(observer, buildings);
    const t1 = performance.now();
    for (const t of targets50) checkVisibility25D(res.index, t);
    const t2 = performance.now();
    dualTimes.push(t1 - t0);
    ddaTimes.push(t2 - t1);
  }

  const dStats = stats(dualTimes);
  const vStats = stats(ddaTimes);

  console.log(
    `${s.label.padEnd(42)} | ${(dStats.p50.toFixed(2) + " ms").padStart(11)} | ${(dStats.p95.toFixed(2) + " ms").padStart(11)} | ${(vStats.p50.toFixed(2) + " ms").padStart(12)}`,
  );
}
