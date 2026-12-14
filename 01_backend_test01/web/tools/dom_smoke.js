/* ============================================================================
 * 无浏览器 DOM 冒烟测试（node）
 * ----------------------------------------------------------------------------
 * 目的：在没有浏览器的情况下，验证"页面能不能跑起来"以及"index.html 与 app.js 是否对得上"。
 *   1) 从 index.html 里正则抓出全部 id="..."，据此构造 mock DOM：
 *      app.js 若访问了**页面上不存在的 id**，getElementById 返回 null → 立刻抛错（能抓到拼写不一致）；
 *   2) 用真实数据文件 + js/viewer.js + js/app.js 完整跑一遍启动流程（prepare → render → 绑定事件）；
 *   3) 模拟交互：播放/暂停、时间轴跳转、勾选开关、点选乘客、键盘快捷键、窗口 resize、rAF 播放若干帧；
 *   4) 断言渲染调用次数、面板内容、指针钳制等，并打印结论。
 *
 * 用法：node web/tools/dom_smoke.js [数据文件] [index.html]
 * ========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const dataPath = process.argv[2] || path.join(root, 'data', 'platform_trace.js');
const htmlPath = process.argv[3] || path.join(root, 'index.html');

// ---------------- 从 index.html 提取 id（保证 app.js 与页面一致） ----------------
const html = fs.readFileSync(htmlPath, 'utf8');
const ids = [];
const re = /id="([^"]+)"/g;
let m;
while ((m = re.exec(html)) !== null) ids.push(m[1]);
console.log('index.html 中的 id (' + ids.length + ')：' + ids.join(', '));

// ---------------- mock 2D 上下文（只统计调用，不做像素） ----------------
function makeCtx(canvas) {
    const c = {
        canvas, fillStyle: '#000', strokeStyle: '#000', lineWidth: 1, font: '', lineCap: 'butt',
        calls: { fillRect: 0, arc: 0, fill: 0, stroke: 0, line: 0, text: 0, save: 0 },
        save() { this.calls.save++; }, restore() {}, translate() {}, rotate() {}, setLineDash() {},
        beginPath() { this._n = 0; }, moveTo() {}, lineTo() { this.calls.line++; },
        closePath() {},
        rect() {}, clip() {},          // 判据装饰裁剪到站台矩形（mock 只需支持调用，不做像素）
        arc() { this.calls.arc++; },
        fill() { this.calls.fill++; },
        stroke() { this.calls.stroke++; },
        fillRect() { this.calls.fillRect++; },
        strokeRect() { this.calls.fillRect++; },
        fillText() { this.calls.text++; },
        measureText(t) { return { width: String(t).length * 6 }; }
    };
    return c;
}

// ---------------- mock DOM ----------------
const registry = {};
let rafQueue = [];
function makeEl(id) {
    const el = {
        id, innerHTML: '', textContent: '', hidden: false, style: {}, value: '0', min: '0', max: '1',
        checked: true, selectedIndex: 0, options: [], width: 300, height: 150, clientWidth: 900, clientHeight: 400,
        _rect: { left: 0, top: 0, width: 900, height: 400 },
        _l: {},
        addEventListener(t, fn) { (this._l[t] = this._l[t] || []).push(fn); },
        dispatch(t, ev) { (this._l[t] || []).forEach(fn => fn(ev || {})); },
        getBoundingClientRect() { return this._rect; },
        getContext() { if (!this._ctx) this._ctx = makeCtx(this); return this._ctx; }
    };
    return el;
}
ids.forEach(id => { registry[id] = makeEl(id); });
// 速度下拉框：模拟 options / value / selectedIndex 联动
{
    const sp = registry['speed'];
    if (sp) {
        sp.options = ['0.25', '0.5', '1', '2', '4', '8'].map(v => ({ value: v }));
        let si = 3;                                    // 默认 2×（与 index.html 的 selected 一致）
        Object.defineProperty(sp, 'selectedIndex', {
            get() { return si; },
            set(v) { si = Math.max(0, Math.min(sp.options.length - 1, v)); }
        });
        Object.defineProperty(sp, 'value', {
            get() { return sp.options[si].value; },
            set(v) { const i = sp.options.findIndex(o => o.value === String(v)); if (i >= 0) si = i; }
        });
    }
}
const documentMock = {
    getElementById(id) { return registry[id] || null; },      // 页面上没有的 id → null（会立刻抛错，便于抓不一致）
    addEventListener(t, fn) { (documentMock._l = documentMock._l || {}), (documentMock._l[t] = documentMock._l[t] || []).push(fn); },
    dispatch(t, ev) { (documentMock._l && documentMock._l[t] || []).forEach(fn => fn(ev || {})); }
};
const windowMock = {
    devicePixelRatio: 1,
    addEventListener(t, fn) { (windowMock._l = windowMock._l || {}), (windowMock._l[t] = windowMock._l[t] || []).push(fn); },
    dispatch(t, ev) { (windowMock._l && windowMock._l[t] || []).forEach(fn => fn(ev || {})); },
    requestAnimationFrame(fn) { rafQueue.push(fn); return rafQueue.length; },
    getComputedStyle() { return {}; }
};
// 让 <script> 里的 window.PLATFORM_TRACE / PlatformViewer 生效
windowMock.window = windowMock;
windowMock.globalThis = windowMock;

// ---------------- 载入数据 + viewer（真实代码） ----------------
// --nodata：故意不加载数据，用于验证"打开页面时数据还没生成"的提示路径
const nodataMode = process.argv.indexOf('--nodata') >= 0;
if (!nodataMode) {
    const dataCode = fs.readFileSync(dataPath, 'utf8');
    new Function('window', 'globalThis', dataCode)(windowMock, windowMock);
} else {
    console.log('（--nodata：跳过数据加载，只验证无数据提示路径）');
}
const viewerCode = fs.readFileSync(path.join(root, 'js', 'viewer.js'), 'utf8');
new Function('window', 'globalThis', viewerCode)(windowMock, windowMock);

// ---------------- 跑 app.js（真实代码） ----------------
const appCode = fs.readFileSync(path.join(root, 'js', 'app.js'), 'utf8');
let bootError = null;
try {
    new Function('window', 'document', 'requestAnimationFrame', appCode)(windowMock, documentMock, windowMock.requestAnimationFrame);
} catch (e) {
    bootError = e;
}

// ---------------- 断言 ----------------
let fails = 0;
function check(name, ok, extra) {
    console.log((ok ? '  [OK]   ' : '  [FAIL] ') + name + (extra ? '  ' + extra : ''));
    if (!ok) fails++;
}
const stage = registry['stage'], chart = registry['chart'];
const sctx = stage.getContext(), cctx = chart.getContext();
const V = windowMock.PlatformViewer, trace = windowMock.PLATFORM_TRACE;

console.log('\n=== 启动与渲染 ===');
check('app.js 启动无异常', !bootError, bootError ? String(bootError && bootError.stack || bootError) : '');
if (bootError) { process.exit(1); }

// 无数据模式：只验证提示路径（用户先打开页面、后生成数据的常见情形）
if (nodataMode) {
    check('显示"未找到数据文件"提示面板', registry['noData'].hidden === false);
    check('隐藏主画布与控制区', registry['stage'].style.display === 'none');
    check('未误报数据已加载', !windowMock.PLATFORM_TRACE);
    console.log('\n结论：' + (fails === 0 ? '全部通过（无数据提示路径正常）' : fails + ' 项失败'));
    process.exit(fails === 0 ? 0 : 1);
}
check('数据已加载', !!trace && !!V);
check('画布已按容器尺寸设置', stage.width > 300 && stage.height > 100, 'stage=' + stage.width + 'x' + stage.height);
// 站台层：底色 + 核心区 + 两端站厅 + 16 个门洞槽位（含开启半径时的圆）= 约 20 次 fillRect
check('站台层已绘制', sctx.calls.fillRect >= 15, 'fillRect=' + sctx.calls.fillRect + ' arc=' + sctx.calls.arc + ' line=' + sctx.calls.line);
check('乘客圆点已绘制', sctx.calls.arc > 10, 'arc=' + sctx.calls.arc);
check('文字标签已绘制', sctx.calls.text > 5, 'text=' + sctx.calls.text);
check('时间轴范围已设置', registry['seek'].min === String(trace.meta.startTick) && registry['seek'].max === String(trace.meta.endTick),
    'seek=[' + registry['seek'].min + ',' + registry['seek'].max + ']');
check('顶部信息已填充', /站台/.test(registry['meta'].innerHTML));
check('统计面板已填充', /门0/.test(registry['statsCard'].innerHTML), 'len=' + registry['statsCard'].innerHTML.length);
check('图例已填充', /走向车门/.test(registry['legendCard'].innerHTML));
check('详情面板有初始提示', /点击站台/.test(registry['inspectorCard'].innerHTML));
check('曲线图已绘制', cctx.calls.stroke > 3, 'stroke=' + cctx.calls.stroke);

console.log('\n=== 交互 ===');
// 1) 播放 / 暂停
registry['btnPlay'].dispatch('click');
check('暂停后按钮文案变化', /播放/.test(registry['btnPlay'].textContent), registry['btnPlay'].textContent);
registry['btnPlay'].dispatch('click');
check('恢复后按钮文案变化', /暂停/.test(registry['btnPlay'].textContent), registry['btnPlay'].textContent);

// 2) rAF 播放若干帧（speed=2×）
const before = parseFloat(registry['seek'].value);
let ts = 0;
for (let i = 0; i < 40; i++) {
    const q = rafQueue; rafQueue = [];
    ts += 33;
    q.forEach(fn => fn(ts));
}
const after = parseFloat(registry['seek'].value);
check('播放推进了时间', after > before, 'T ' + before + ' → ' + after);
check('播放被钳制在窗口内', after <= trace.meta.endTick);

// 3) 跳到门洞变化
registry['btnPlay'].dispatch('click');                  // 暂停
registry['btnEvent'].dispatch('click');
const tEv = parseFloat(registry['seek'].value);
const runs = trace.doorRuns.tick;
check('跳到门洞变化：落在变化点上', runs.indexOf(tEv) >= 0 || tEv === runs[runs.length - 1], 'T=' + tEv + ' 变化点=' + runs.join(','));

// 4) 时间轴拖拽
registry['seek'].value = String(trace.meta.startTick + 10);
registry['seek'].dispatch('input');
check('时间轴跳转生效', registry['tickLabel'].textContent.indexOf('T = ' + (trace.meta.startTick + 10)) === 0,
    registry['tickLabel'].textContent);

// 5) 勾选开关
['tgTrail', 'tgWalls', 'tgRadius', 'tgTargets', 'tgArrows', 'tgQueued'].forEach(id => {
    registry[id].checked = !registry[id].checked;
    registry[id].dispatch('change');
});
check('开关切换后仍能渲染', sctx.calls.arc > 10);
registry['tgQueued'].checked = false; registry['tgQueued'].dispatch('change');

// 6) 点选乘客：按真实布局算出某乘客的屏幕坐标，再派发 click
{
    const t = trace.meta.startTick + 10;
    const L = V.computeLayout(stage.width, stage.height, trace.map);
    const act = V.activePedsAt(V.prepare(trace), t);
    if (act.length) {
        const a = act[0];
        const cx = L.sx(a.y / 100), cy = L.sy(a.x / 100);
        // 把设备像素换算回 CSS 像素（mock 里两者一致：rect 与 canvas 同尺寸）
        stage._rect = { left: 0, top: 0, width: stage.width, height: stage.height };
        stage.dispatch('click', { clientX: cx, clientY: cy });
        check('点选乘客：详情面板显示该 ID', registry['inspectorCard'].innerHTML.indexOf('乘客ID') >= 0 &&
            registry['inspectorCard'].innerHTML.indexOf('>' + a.ped.id + '<') >= 0, '点击 T=' + t + ' ID=' + a.ped.id);
    } else {
        check('点选乘客（该刻无在场乘客，跳过）', true);
    }
}

// 7) 键盘与 resize
documentMock.dispatch('keydown', { code: 'Space', preventDefault() {} });
documentMock.dispatch('keydown', { code: 'ArrowRight' });
documentMock.dispatch('keydown', { code: 'End' });
windowMock.dispatch('resize');
check('键盘/缩放事件无异常', true, 'T=' + registry['seek'].value);

// 8) 端到端一致性：逐刻比对"在场人数"与导出计数（抽样 20 刻）
{
    const view = V.prepare(trace);
    let mismatch = 0, worst = 0;
    for (let t = view.startTick; t <= view.endTick; t += Math.max(1, Math.floor(view.ticks / 20))) {
        const idx = t - view.startTick;
        const n = V.activePedsAt(view, t).length;
        const d = Math.abs(n - trace.counts.pool[idx]);
        if (d > 0) mismatch++;
        worst = Math.max(worst, d);
    }
    check('抽样 20 刻：在场人数与导出的池计数一致', mismatch === 0, '不一致刻数=' + mismatch + '，最大偏差=' + worst);
}

console.log('\n结论：' + (fails === 0 ? '全部通过（' + ids.length + ' 个 DOM 元素、渲染与交互均正常）' : fails + ' 项失败'));
process.exit(fails === 0 ? 0 : 1);
