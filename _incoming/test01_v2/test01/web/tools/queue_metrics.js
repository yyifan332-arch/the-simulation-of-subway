// 队列几何体检（读 web/data/platform_trace.js，不依赖浏览器）
// 用法: node web/tools/queue_metrics.js web/data/platform_trace.js [tick]
// 输出: 指定 tick 的候车队列横向偏差、沿队列间距、逐刻位移；并扫描窗口内所有 tick 的汇总。
'use strict';
const fs = require('fs');

const file = process.argv[2] || 'web/data/platform_trace.js';
const onlyTick = process.argv[3] ? parseInt(process.argv[3], 10) : null;
const src = fs.readFileSync(file, 'utf8');
const sandbox = { window: {} };
require('vm').createContext(sandbox);
require('vm').runInContext(src, sandbox);
const tr = sandbox.window.PLATFORM_TRACE;
const doorCenters = tr.map.doorCentersY.map(v => v / 100);
const laneX = tr.map.queueLaneX / 100;
const headGap = tr.map.queueHeadGap / 100;
const doorW = tr.map.doorWidth / 100;
const spacing = tr.map.queueSpacing / 100;
const rowSplit = tr.map.queueRowSplit;
const rowGap = tr.map.queueRowGap / 100;
const colHalf = tr.map.queueColHalf / 100;
const enterHalf = tr.map.queueEnterHalf / 100;
const maxLen = tr.map.queueMaxLen;
const maxRows = Math.ceil((maxLen + 1) / rowSplit);
const coreX0 = tr.map.core[0] / 100, coreX1 = tr.map.core[2] / 100;
const upDoorX1 = tr.map.upStrip[2] / 100, downDoorX0 = tr.map.downStrip[0] / 100;

function queueSideOf(id) {
  let h = (Math.imul(id >>> 0, 2246822519) + 5) >>> 0;
  h = (h ^ (h >>> 15)) >>> 0;
  h = Math.imul(h, 2246822519) >>> 0;
  h = (h ^ (h >>> 13)) >>> 0;
  return (h & 0x10000) ? 1 : 0;
}
function baseLaneY(k, q) {
  const off = doorW / 2 + headGap;
  return doorCenters[k] + (q === 0 ? -off : off);
}
function queueRow(k, q, y) {
  const base = baseLaneY(k, q);
  const dir = q === 0 ? -1 : 1;
  let r = Math.round(((y - base) * dir) / rowGap);
  if (r < 0) r = 0;
  if (r > maxRows - 1) r = maxRows - 1;
  return r;
}
function rowLaneY(k, q, row) {
  const base = baseLaneY(k, q);
  const dir = q === 0 ? -1 : 1;
  return base + dir * row * rowGap;
}

// 解码每名乘客的位置（厘米增量）
const recs = [];
for (const p of tr.passengers) {
  const xs = [], ys = [];
  let x = 0, y = 0;
  for (let i = 0; i < p.pos.length; i += 2) {
    if (i === 0) { x = p.pos[0]; y = p.pos[1]; }
    else { x += p.pos[i]; y += p.pos[i + 1]; }
    xs.push(x / 100); ys.push(y / 100);
  }
  recs.push({ p, xs, ys, step: tr.meta.step, t0: p.t0, t1: p.t1 });
  p._xs = xs; p._ys = ys;
}
function statusAt(p, t) {
  let s = -1;
  for (const [tt, ss] of p.st) { if (tt <= t) s = ss; else break; }
  return s;
}
function posAt(p, t) {
  if (t < p.t0 || t > p.t1) return null;
  const i = Math.round((t - p.t0) / tr.meta.step);
  if (i < 0 || i >= p._xs.length) return null;
  return [p._xs[i], p._ys[i]];
}

function collectTick(t) {
  const items = [];
  for (const p of tr.passengers) {
    if (p.tt !== 0) continue;
    if (t < p.t0 || t > p.t1) continue;
    if (statusAt(p, t) !== tr.statusCodes.waitingBoarding) continue;
    const pos = posAt(p, t);
    if (!pos) continue;
    const [x, y] = pos;
    if (x <= upDoorX1 || x >= downDoorX0) continue;   // 只在核心区（门外）的队列
    const side = Math.floor(p.slot / 8), k = p.slot % 8;
    if (side < 0 || k < 0 || k >= 8) continue;
    const q = (p.qside === 0 || p.qside === 1) ? p.qside : queueSideOf(p.id);
    const row = queueRow(k, q, y);
    items.push({ p, id: p.id, side, k, x, y, q, row });
  }
  return items;
}

const mean = a => a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0;
const med = a => { const b = [...a].sort((x, y) => x - y); return b.length ? b[Math.floor(b.length / 2)] : 0; };
const pct = (a, p) => { const b = [...a].sort((x, y) => x - y); return b.length ? b[Math.floor((b.length - 1) * p)] : 0; };

function analyzeTick(t, verbose) {
  const items = collectTick(t);
  const groups = new Map();       // 门-侧（一个队列）
  const sideCount = new Map();    // 门（两侧人数，均衡性）
  for (const o of items) {
    const gkey = o.side + '-' + o.k + '-' + o.q;
    if (!groups.has(gkey)) groups.set(gkey, []);
    groups.get(gkey).push(o);
    const dkey = o.side + '-' + o.k;
    if (!sideCount.has(dkey)) sideCount.set(dkey, [0, 0]);
    sideCount.get(dkey)[o.q]++;
  }
  let devs = [], gaps = [], rows = [0, 0, 0, 0], devBands = [0, 0, 0, 0];
  let maxGroup = 0, maxCol = 0;
  const detail = [];
  for (const [key, arr] of groups) {
    const [side, k] = key.split('-').map(Number);
    arr.sort((a, b) => (a.x - b.x));
    maxGroup = Math.max(maxGroup, arr.length);
    const colBuckets = [[], [], [], []];
    for (const o of arr) {
      const base = rowLaneY(k, o.q, o.row);
      const dev = Math.abs(o.y - base);
      devs.push(dev);
      rows[o.row]++;
      colBuckets[o.row].push(o);
      if (dev <= 0.10) devBands[0]++;
      else if (dev <= 0.25) devBands[1]++;
      else if (dev <= 0.55) devBands[2]++;
      else devBands[3]++;
      if (verbose) detail.push(`门${side}-${k} 侧${o.q} 第${o.row}列 id=${o.id} x=${o.x.toFixed(2)} y=${o.y.toFixed(2)} 列心=${base.toFixed(2)} 偏差=${dev.toFixed(2)} seq=${o.p.seq}`);
    }
    for (let r = 0; r < colBuckets.length; r++) {
      maxCol = Math.max(maxCol, colBuckets[r].length);
      for (let i = 1; i < colBuckets[r].length; i++) gaps.push(colBuckets[r][i].x - colBuckets[r][i - 1].x);
    }
  }
  if (verbose) {
    console.log(`T=${t} 核心区候车(状态3) ${items.length} 人，队列 ${groups.size} 组`);
    console.log(detail.join('\n'));
    const sizes = [...groups.values()].map(a => a.length).sort((a, b) => a - b);
    console.log(`组大小(单侧队列): ${sizes.join(',')}`);
    const balance = [...sideCount.entries()].filter(([, c]) => c[0] + c[1] >= 2)
      .map(([key, c]) => `${key}:${c[0]}/${c[1]}`);
    console.log(`两侧人数(左/右): ${balance.join('  ')}`);
  }
  return { n: items.length, devs, gaps, rows, devBands, sideCount, maxGroup, maxCol };
}

const t0 = tr.meta.startTick, t1 = tr.meta.endTick;
if (onlyTick !== null) {
  analyzeTick(onlyTick, true);
} else {
  let all = { n: 0, devs: [], gaps: [], rows: [0, 0, 0, 0], devBands: [0, 0, 0, 0], maxGroup: 0, maxCol: 0 };
  let worst = { t: -1, med: -1, n: 0 };
  let dispX = 0, dispY = 0, dispN = 0, dispMax = 0;
  let imbalanceSum = 0, imbalanceN = 0, imbalanceMax = 0;
  const balanceAll = [0, 0];
  for (let t = t0; t <= t1; t++) {
    const r = analyzeTick(t, false);
    all.n += r.n; all.devs.push(...r.devs); all.gaps.push(...r.gaps);
    for (let i = 0; i < 4; i++) { all.rows[i] += r.rows[i]; all.devBands[i] += r.devBands[i]; }
    all.maxGroup = Math.max(all.maxGroup, r.maxGroup);
    all.maxCol = Math.max(all.maxCol, r.maxCol);
    for (const c of r.sideCount.values()) {
      balanceAll[0] += c[0]; balanceAll[1] += c[1];
      const tot = c[0] + c[1];
      if (tot >= 2) {
        const imb = Math.abs(c[0] - c[1]);
        imbalanceSum += imb; imbalanceN++;
        if (imb > imbalanceMax) imbalanceMax = imb;
      }
    }
    if (r.n >= 5 && med(r.devs) > worst.med) worst = { t, med: med(r.devs), n: r.n };
    if (t > t0) {
      const prev = collectTick(t - 1), cur = collectTick(t);
      const pm = new Map(prev.map(o => [o.id, o]));
      for (const o of cur) {
        const q = pm.get(o.id);
        if (!q) continue;
        const dx = Math.abs(o.x - q.x), dy = Math.abs(o.y - q.y);
        dispX += dx; dispY += dy; dispN++; dispMax = Math.max(dispMax, Math.hypot(dx, dy));
      }
    }
  }
  console.log(`窗口 ${t0}..${t1}：核心区候车状态3 共 ${all.n} 人·刻`);
  console.log(`  横向偏差 |y−列心|：均值 ${mean(all.devs).toFixed(3)} m，中位 ${pct(all.devs, 0.5).toFixed(3)}，90% ${pct(all.devs, 0.9).toFixed(3)}，最大 ${pct(all.devs, 1).toFixed(3)}`);
  console.log(`  同组沿 x 间距：均值 ${mean(all.gaps).toFixed(3)} m，中位 ${pct(all.gaps, 0.5).toFixed(3)}，90% ${pct(all.gaps, 0.9).toFixed(3)}`);
  console.log(`  偏差分档：≤0.10m ${all.devBands[0]}，0.10~0.25m ${all.devBands[1]}，0.25~0.55m ${all.devBands[2]}，>0.55m ${all.devBands[3]}`);
  console.log(`  列号分布：第0列 ${all.rows[0]}，第1列 ${all.rows[1]}，第2列 ${all.rows[2]}，第3列 ${all.rows[3]}`);
  console.log(`  单列人数上限：实测 ${all.maxCol} 人/列（目标 ≤ ${rowSplit}）；单组人数上限：${all.maxGroup}`);
  console.log(`  两侧均衡：全窗口累计 左 ${balanceAll[0]} / 右 ${balanceAll[1]}；每门|左−右| 均值 ${(imbalanceSum / Math.max(1, imbalanceN)).toFixed(2)}、最大 ${imbalanceMax}（仅统计 ≥2 人的门）`);
  console.log(`  逐刻位移均值：|dx| ${(dispX/Math.max(1,dispN)).toFixed(3)} m，|dy| ${(dispY/Math.max(1,dispN)).toFixed(3)} m，最大 ${dispMax.toFixed(2)} m（${dispN} 人·刻）`);
  console.log(`  最差中位偏差刻：T=${worst.t} 中位 ${worst.med.toFixed(3)} m（${worst.n} 人）`);
  console.log(`  期望间距 ${spacing.toFixed(2)}m，列半宽 ${colHalf.toFixed(2)}m，rowSplit=${rowSplit}，rowGap=${rowGap.toFixed(2)}m，laneX=${laneX.toFixed(2)}m`);
}
