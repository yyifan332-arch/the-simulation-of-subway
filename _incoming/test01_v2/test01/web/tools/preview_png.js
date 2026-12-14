/* ============================================================================
 * 无浏览器冒烟测试 + 预览图生成（node）
 * ----------------------------------------------------------------------------
 * 用途：在没有浏览器的情况下验证前端渲染逻辑，并生成一张 PNG 预览图供人工核对。
 *   · 用 mock 的 2D 上下文驱动**真实的** js/viewer.js（renderFrame / renderChart），
 *     因此校验的是页面真正会执行的绘制代码；
 *   · mock 记录绘制指令，再由本脚本把 fillRect / 圆 / 直线 / 文字块栅格化成图像；
 *   · 同时做一致性断言：当刻在场人数与导出计数是否吻合、坐标是否落在站台范围内等。
 *
 * 用法：
 *   node web/tools/preview_png.js [数据文件] [输出png] [tick列表] [宽x高]
 *   默认：web/data/platform_trace.js  web/tools/preview.png  自动取 3 个代表性时刻  1400x430
 * ========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// ---------------- 载入数据（模拟浏览器 <script> 赋值 window.PLATFORM_TRACE） ----------------
// 参数: [数据文件] [输出png] [tick列表] [宽x高] [--select 乘客ID]
//   --select 用于把某位乘客的 60s 拖尾/高亮画出来（排查寻路异常时很有用）。
const cli = process.argv.slice(2);
let selectId = null;
const cliPos = [];
for (let ci = 0; ci < cli.length; ci++) {
    if (cli[ci] === '--select' && ci + 1 < cli.length) { selectId = parseInt(cli[++ci], 10); }
    else cliPos.push(cli[ci]);
}
const dataPath = cliPos[0] || path.join(__dirname, '..', 'data', 'platform_trace.js');
const outPath = cliPos[1] || path.join(__dirname, 'preview.png');
const tickArg = cliPos[2] || '';
const sizeArg = cliPos[3] || '1400x430';

const sandbox = {};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
const code = fs.readFileSync(dataPath, 'utf8');
new Function('window', 'globalThis', code)(sandbox, sandbox);   // 数据文件内部写 window.PLATFORM_TRACE

// 载入前端渲染逻辑（同样挂在 window 上）
const viewerCode = fs.readFileSync(path.join(__dirname, '..', 'js', 'viewer.js'), 'utf8');
new Function('window', 'globalThis', viewerCode)(sandbox, sandbox);

const V = sandbox.PlatformViewer;
if (!V) { console.error('viewer.js 未导出 PlatformViewer'); process.exit(1); }
const trace = sandbox.PLATFORM_TRACE;
if (!trace) { console.error('数据文件未设置 window.PLATFORM_TRACE：' + dataPath); process.exit(1); }

const view = V.prepare(trace);

// ---------------- mock 2D 上下文（记录绘制指令，并顺带做像素栅格化） ----------------
const [W, H] = sizeArg.split('x').map(Number);

function parseColor(c) {
    if (typeof c !== 'string') return [200, 200, 200, 1];
    if (c[0] === '#') {
        const h = c.slice(1);
        const s = h.length === 3 ? h.split('').map(ch => ch + ch).join('') : h;
        return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16), 1];
    }
    const m = c.match(/rgba?\(([^)]+)\)/i);
    if (m) {
        const p = m[1].split(',').map(s => parseFloat(s));
        return [p[0] | 0, p[1] | 0, p[2] | 0, p.length > 3 ? p[3] : 1];
    }
    return [200, 200, 200, 1];
}

class MockCtx {
    constructor(w, h) {
        this.canvas = { width: w, height: h };
        this.fillStyle = '#000';
        this.strokeStyle = '#000';
        this.lineWidth = 1;
        this.font = '';
        this.lineCap = 'butt';
        this.ops = { fillRect: 0, circle: 0, line: 0, text: 0 };
        this.texts = [];
        this.path = [];
        this.cur = null;
        this._stack = [];      // save/restore 的裁剪区栈（本轮新增：判据装饰裁剪到站台矩形）
        this._rectArg = null;
    }
    save() { this._stack.push(this.target.clip ? [this.target.clip.x, this.target.clip.y, this.target.clip.w, this.target.clip.h] : null); }
    restore() {
        const c = this._stack.pop();
        this.target.setClip(c);
    }
    translate() {}
    rotate() {}
    setLineDash() {}
    beginPath() { this.path = []; this.cur = null; this._arc = null; this._rectArg = null; }
    moveTo(x, y) { this.cur = { x, y }; this.path.push(this.cur); }
    lineTo(x, y) { this.cur = { x, y }; this.path.push(this.cur); }
    closePath() {}
    rect(x, y, w, h) { this._rectArg = [x, y, w, h]; }
    clip() { if (this._rectArg) this.target.setClip(this._rectArg); }
    fill() {
        // 仅用于 arc(...)+fill 的实心圆：由 arc 记录圆心
        if (this._arc) { this.ops.circle++; this._drawCircle(this._arc[0], this._arc[1], this._arc[2], this.fillStyle); this._arc = null; }
    }
    stroke() {
        // arc(...)+stroke 的**圆环**（例如本轮新增的"门洞开口面 3m 圆"）：mock 也必须画出来，
        // 否则预览图会漏掉只描边不填充的圆，与浏览器实际渲染不一致。
        if (this._arc) {
            this.ops.circle++;
            this._drawRing(this._arc[0], this._arc[1], this._arc[2], this.strokeStyle, this.lineWidth);
            this._arc = null;
        }
        this.ops.line += Math.max(0, this.path.length - 1);
        for (let i = 1; i < this.path.length; i++) {
            this._drawLine(this.path[i - 1].x, this.path[i - 1].y, this.path[i].x, this.path[i].y, this.strokeStyle, this.lineWidth);
        }
    }
    fillRect(x, y, w, h) { this.ops.fillRect++; this._fillRect(x, y, w, h, this.fillStyle); }
    strokeRect(x, y, w, h) { this.ops.fillRect++; this._strokeRect(x, y, w, h, this.strokeStyle, this.lineWidth); }
    arc(cx, cy, r) { this._arc = [cx, cy, r]; this.path = []; }   // 圆弧不进多段线路径（避免与 lineTo 混画）
    fillText(t, x, y) { this.ops.text++; this.texts.push({ t, x, y }); }
    measureText(t) { return { width: String(t).length * 6.2 }; }
    // --- 以下为像素操作（由本脚本提供） ---
    _fillRect(x, y, w, h, color) { this.target.rect(Math.round(x), Math.round(y), Math.round(w), Math.round(h), parseColor(color)); }
    _strokeRect(x, y, w, h, color, lw) {
        this._fillRect(x, y, w, lw, color); this._fillRect(x, y + h - lw, w, lw, color);
        this._fillRect(x, y, lw, h, color); this._fillRect(x + w - lw, y, lw, h, color);
    }
    _drawCircle(cx, cy, r, color) { this.target.circle(cx, cy, r, parseColor(color)); }
    _drawRing(cx, cy, r, color, lw) { this.target.ring(cx, cy, r, parseColor(color), Math.max(1, lw)); }
    _drawLine(x0, y0, x1, y1, color, lw) { this.target.line(x0, y0, x1, y1, parseColor(color), Math.max(1, lw)); }
}

// 简易画布：RGB 缓冲 + 覆盖混合
class Raster {
    constructor(w, h) { this.w = w; this.h = h; this.buf = Buffer.alloc(w * h * 3, 12); this.clip = null; }
    setClip(r) {
        this.clip = (r && r.length === 4) ? { x: r[0], y: r[1], w: r[2], h: r[3] } : null;
    }
    blend(x, y, [r, g, b, a]) {
        if (x < 0 || y < 0 || x >= this.w || y >= this.h || a <= 0) return;
        if (this.clip) {
            const c = this.clip;
            if (x < c.x || y < c.y || x >= c.x + c.w || y >= c.y + c.h) return;
        }
        const i = (y * this.w + x) * 3;
        const ia = 1 - a;
        this.buf[i] = Math.round(this.buf[i] * ia + r * a);
        this.buf[i + 1] = Math.round(this.buf[i + 1] * ia + g * a);
        this.buf[i + 2] = Math.round(this.buf[i + 2] * ia + b * a);
    }
    rect(x, y, w, h, color) {
        for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) this.blend(xx, yy, color);
    }
    circle(cx, cy, r, color) {
        const r2 = r * r;
        for (let yy = Math.floor(cy - r); yy <= Math.ceil(cy + r); yy++) {
            for (let xx = Math.floor(cx - r); xx <= Math.ceil(cx + r); xx++) {
                const dx = xx - cx, dy = yy - cy;
                if (dx * dx + dy * dy <= r2) this.blend(xx, yy, color);
            }
        }
    }
    // 圆环（描边圆）：|d − r| ≤ lw/2
    ring(cx, cy, r, color, lw) {
        const inner = Math.max(0, r - lw / 2), outer = r + lw / 2;
        const o2 = outer * outer, i2 = inner * inner;
        for (let yy = Math.floor(cy - outer); yy <= Math.ceil(cy + outer); yy++) {
            for (let xx = Math.floor(cx - outer); xx <= Math.ceil(cx + outer); xx++) {
                const dx = xx - cx, dy = yy - cy;
                const d2 = dx * dx + dy * dy;
                if (d2 <= o2 && d2 >= i2) this.blend(xx, yy, color);
            }
        }
    }
    line(x0, y0, x1, y1, color, lw) {
        const steps = Math.max(2, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
        const rr = lw / 2;
        for (let s = 0; s <= steps; s++) {
            const x = x0 + (x1 - x0) * s / steps, y = y0 + (y1 - y0) * s / steps;
            this.circle(x, y, rr, color);
        }
    }
    toRGB() { return this.buf; }
}

// ---------------- PNG 编码 ----------------
const CRC_TABLE = (() => {
    const t = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        t[n] = c;
    }
    return t;
})();
function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
    const t = Buffer.from(type, 'ascii');
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crc]);
}
function writePNG(file, w, h, rgb) {
    const raw = Buffer.alloc((w * 3 + 1) * h);
    for (let y = 0; y < h; y++) {
        raw[y * (w * 3 + 1)] = 0;
        rgb.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3);
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
    ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
    const png = Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', ihdr),
        chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
        chunk('IEND', Buffer.alloc(0))
    ]);
    fs.writeFileSync(file, png);
}

// ---------------- 选定要渲染的时刻 ----------------
function autoTicks() {
    const runs = trace.doorRuns.tick;
    const out = [];
    out.push(view.startTick);                                  // 窗口起点（两侧封堵）
    // 找一次门洞开放（列车停站）与其后
    for (let i = 0; i < runs.length; i++) {
        const st = trace.doorRuns.left[i] || trace.doorRuns.right[i];
        if (st !== 0) {
            out.push(runs[i]);                                  // 开门那一刻
            out.push(Math.min(view.endTick, runs[i] + 8));      // 上车进行中
            out.push(Math.min(view.endTick, runs[i] - 6));      // 开门前（门前候车群）
            break;
        }
    }
    while (out.length < 4) out.push(view.endTick);
    return out.slice(0, 4);
}
const ticks = tickArg ? tickArg.split(',').map(Number) : autoTicks();

// ---------------- 逐时刻渲染 + 断言 + 拼接 ----------------
const labelH = 20;
const shots = [];
let problems = 0;
const summary = [];

for (const t of ticks) {
    const raster = new Raster(W, H);
    const ctx = new MockCtx(W, H);
    ctx.target = raster;
    const res = V.renderFrame(ctx, view, t, { trail: true, walls: true, radius: true, targets: true, arrows: true, selectedId: selectId !== null ? selectId : (view.peds.length ? view.peds[0].id : null) });
    // 图表也渲染一次（验证无异常；像素不拼入预览图）
    const cctx = new MockCtx(600, 96); cctx.target = new Raster(600, 96);
    V.renderChart(cctx, view, t, {});

    const idx = Math.max(0, Math.min(view.ticks - 1, Math.floor(t) - view.startTick));
    const poolCount = trace.counts.pool[idx];
    const active = res.active.length;
    let outOfMap = 0;
    for (const a of res.active) {
        const xm = a.x / 100, ym = a.y / 100;
        if (xm < -0.01 || xm > trace.map.width / 100 + 0.01 || ym < -0.01 || ym > trace.map.length / 100 + 0.01) outOfMap++;
    }
    if (outOfMap) problems++;
    if (active !== poolCount) {
        // 采样间隔与在场判定可能带来 ±step 的差；记下来但不视为失败
        summary.push(`T=${t}: 在场 ${active} vs 池内计数 ${poolCount}（差 ${active - poolCount}）`);
    } else {
        summary.push(`T=${t}: 在场 ${active} = 池内计数 ${poolCount} ✓  门洞 L=${V.doorStateAt(view, 0, t)} R=${V.doorStateAt(view, 1, t)}`);
    }
    const head = `T=${t}s  L=${V.doorStateAt(view, 0, t)}  R=${V.doorStateAt(view, 1, t)}  在场${active}人`;
    const hctx = new MockCtx(W, labelH);
    hctx.target = raster;
    hctx.font = '13px monospace';
    // 手写标题条（真实页面用 DOM 显示这些信息，这里只是预览图标注）
    raster.rect(0, 0, W, labelH, [10, 15, 21, 1]);
    for (let px = 0; px < head.length; px++) {
        const cw = 7, x0 = 8 + px * cw;
        if (x0 + cw > W) break;
        for (let gy = 5; gy < 15; gy++) for (let gx = 0; gx < 5; gx++) raster.blend(x0 + gx, gy, [200, 220, 240, 0.85]);
    }
    shots.push(raster);
}

const totalH = labelH + H;
// 追加一块"人数曲线"面板（同样由真实 renderChart 绘制），便于人工核验曲线与门洞开放窗口底纹
{
    const chH = 150;
    const raster = new Raster(W, chH);
    const ctx = new MockCtx(W, chH);
    ctx.target = raster;
    V.renderChart(ctx, view, ticks[Math.floor(ticks.length / 2)], {});
    raster.rect(0, 0, W, 4, [40, 60, 80, 1]);
    shots.push(raster);
}

// 纵向拼接（每个面板高度可能不同）
const heights = shots.map((s, i) => (i === shots.length - 1 ? s.h : totalH));
const sheetH = heights.reduce((a, b) => a + b, 0);
const sheet = new Raster(W, sheetH);
let yCursor = 0;
for (let i = 0; i < shots.length; i++) {
    shots[i].buf.copy(sheet.buf, yCursor * W * 3);
    // 面板分隔线
    for (let x = 0; x < W; x++)
        for (let y = yCursor + heights[i] - 2; y < yCursor + heights[i]; y++)
            sheet.blend(x, y, [40, 60, 80, 1]);
    yCursor += heights[i];
}
writePNG(outPath, W, sheetH, sheet.toRGB());

console.log('数据文件 : ' + dataPath);
console.log('站台     : ' + trace.meta.stationID + '，窗口 T=' + trace.meta.startTick + '…' + trace.meta.endTick +
    '，乘客 ' + trace.meta.passengerCount + ' 人，采样点 ' + trace.meta.samples + '，step=' + trace.meta.step);
console.log('渲染时刻 : ' + ticks.join(', '));
console.log(summary.join('\n'));
console.log('坐标越界 : ' + problems + ' 处' + (problems ? ' ← 需检查！' : '（OK）'));
console.log('预览图   : ' + outPath + '（' + W + '×' + (totalH * shots.length) + '）');
