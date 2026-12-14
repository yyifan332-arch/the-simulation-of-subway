/* ============================================================================
 * 站台乘客行为展示 —— 页面交互（播放控制 / 信息面板 / 命中检测 / 图表）
 * ----------------------------------------------------------------------------
 * 依赖：js/viewer.js（纯逻辑与渲染）、data/platform_trace.js（数据，由
 *       web/tools/sf_trace_export.cpp 生成）。本文件只做 DOM 绑定，不含仿真逻辑。
 * ========================================================================== */
(function () {
    'use strict';

    var V = window.PlatformViewer;

    // ---------------- 无数据时的提示（含重新生成命令） ----------------
    function showNoData() {
        var el = document.getElementById('noData');
        if (el) el.hidden = false;
        // 数据缺失时隐藏主区，避免出现空白画布与控制条
        ['stage', 'chart'].forEach(function (id) {
            var c = document.getElementById(id);
            if (c) c.style.display = 'none';
        });
        var nodes = document.querySelectorAll ? document.querySelectorAll('.layout, .chartwrap, .controls') : [];
        for (var i = 0; i < nodes.length; i++) nodes[i].style.display = 'none';
    }

    if (!window.PLATFORM_TRACE || !V) { showNoData(); return; }
    var trace = window.PLATFORM_TRACE;
    var view = V.prepare(trace);
    var codes = trace.statusCodes || {};

    // ---------------- DOM ----------------
    var stage = document.getElementById('stage');
    var chart = document.getElementById('chart');
    var sctx = stage.getContext('2d');
    var cctx = chart.getContext('2d');

    var ui = {
        meta: document.getElementById('meta'),
        stats: document.getElementById('statsCard'),
        inspector: document.getElementById('inspectorCard'),
        btnPlay: document.getElementById('btnPlay'),
        btnPrev: document.getElementById('btnPrev'),
        btnNext: document.getElementById('btnNext'),
        btnEvent: document.getElementById('btnEvent'),
        speed: document.getElementById('speed'),
        seek: document.getElementById('seek'),
        tickLabel: document.getElementById('tickLabel'),
        tgTrail: document.getElementById('tgTrail'),
        tgWalls: document.getElementById('tgWalls'),
        tgRadius: document.getElementById('tgRadius'),
        tgTargets: document.getElementById('tgTargets'),
        tgArrows: document.getElementById('tgArrows'),
        tgQueued: document.getElementById('tgQueued')
    };

    // ---------------- 状态 ----------------
    var state = {
        tick: view.startTick,
        playing: true,
        speed: 2,               // 1 = 1 仿真秒 / 真实秒
        selectedId: null,
        hoverId: null
    };

    // ---------------- 画布尺寸（按设备像素比放大，保证清晰） ----------------
    // 注意：画布内部分辨率 = CSS 尺寸 × dp，因此绘图里的字号/线宽等固定尺寸都要按 dp 放大
    //（viewer.js 通过 opts.dpr 接收），命中检测也要做同样的换算。
    function dprOf(canvas) {
        var r = canvas.getBoundingClientRect();
        return canvas.width / Math.max(1, r.width);
    }
    function fit(canvas, minH) {
        var dpr = Math.min(2, window.devicePixelRatio || 1);
        var r = canvas.getBoundingClientRect();
        var w = Math.max(320, Math.round((r.width || canvas.clientWidth || 800) * dpr));
        var h = Math.max(minH, Math.round((r.height || canvas.clientHeight || minH) * dpr));
        canvas.width = w;
        canvas.height = h;
    }
    function fitAll() { fit(stage, 240); fit(chart, 96); }

    function currentOpts() {
        return {
            trail: ui.tgTrail.checked,
            walls: ui.tgWalls.checked,
            radius: ui.tgRadius.checked,
            targets: ui.tgTargets.checked,
            arrows: ui.tgArrows.checked,
            queuedOnly: ui.tgQueued.checked,
            selectedId: state.selectedId,
            hoverId: state.hoverId,
            dpr: dprOf(stage)
        };
    }

    // ---------------- 渲染 ----------------
    // 统计面板的 DOM 较大（每位乘客/每个车门若干节点），只在**整数刻变化**时重建，
    // 避免 60fps 下每帧重排（播放时 1×~8× 也就每秒 1~8 次重建）。
    var lastStatsTick = -1;
    function render() {
        // **按实际数据输出**：把播放时间吸附到导出采样格，画面/曲线/面板都取该采样点的真实数据，
        // 前端不做任何位置插值或平滑（运动观感即仿真的真实逐刻位移）。
        var tShow = V.snapTick(view, state.tick);
        var res = V.renderFrame(sctx, view, tShow, currentOpts());
        V.renderChart(cctx, view, tShow, { dpr: dprOf(chart) });
        var tk = tShow;
        if (tk !== lastStatsTick) {
            updateStats(res.active);
            lastStatsTick = tk;
        }
        updateSeek(tShow);
        return res;
    }

    function updateSeek(tShow) {
        var t = Math.floor(tShow !== undefined ? tShow : state.tick);
        ui.seek.value = String(t);
        ui.tickLabel.textContent = 'T = ' + (tShow !== undefined ? tShow : state.tick).toFixed(0) + ' s（采样间隔 ' +
                                   view.step + ' s）';
    }

    // ---------------- 信息面板 ----------------
    function statusCounts(active) {
        var m = {};
        for (var i = 0; i < active.length; i++) {
            var s = active[i].status;
            m[s] = (m[s] || 0) + 1;
        }
        return m;
    }

    // 上车中(已预约) 人数（状态 PS_BOARDING：已扣车厢容量、正走进门洞到车厢侧）。
    // 注：旧口径的"已入队(StationWaitingQueues)"在当前模型中只有非 SF 站台使用，前端不再依赖它。
    function boardingCount(active, tick) {
        var codes = (view.trace && view.trace.statusCodes) || {};
        var n = 0;
        for (var i = 0; i < active.length; i++) {
            if (active[i].ped.tt === 0 && active[i].status === codes.boarding) n++;
        }
        return n;
    }

    function doorLoads(active) {
        // 按车门槽位统计（槽位 = 侧别*8 + 门序）：上车负载 / 下车负载
        var upB = new Array(view.map.doorCount).fill(0), dnB = new Array(view.map.doorCount).fill(0);
        var upA = new Array(view.map.doorCount).fill(0), dnA = new Array(view.map.doorCount).fill(0);
        for (var i = 0; i < active.length; i++) {
            var p = active[i].ped;
            if (p.slot === null || p.slot === undefined || p.slot < 0) continue;
            var side = Math.floor(p.slot / view.map.doorCount);
            var k = p.slot % view.map.doorCount;
            var isBoarding = (p.tt === 0);
            if (side === 0) { if (isBoarding) upB[k]++; else upA[k]++; }
            else { if (isBoarding) dnB[k]++; else dnA[k]++; }
        }
        return { upB: upB, dnB: dnB, upA: upA, dnA: dnA };
    }

    function bar(label, n, max, color) {
        var w = max > 0 ? Math.round(100 * n / max) : 0;
        return '<div class="loadrow"><span class="lk">' + label + '</span>' +
            '<span class="lbar"><i style="width:' + w + '%;background:' + color + '"></i></span>' +
            '<span class="lv">' + n + '</span></div>';
    }

    function updateStats(active) {
        var tSnap2 = V.snapTick(view, state.tick);          // 面板与画面同源：都用实际采样点
        var t = Math.floor(tSnap2);
        var idx = Math.min(view.ticks - 1, Math.max(0, t - view.startTick));   // counts 是**逐刻**数组
        var c = trace.counts;
        var sL = V.doorStateAt(view, 0, tSnap2), sR = V.doorStateAt(view, 1, tSnap2);
        var cnt = statusCounts(active);
        var reserved = boardingCount(active, tSnap2);
        var L = doorLoads(active);
        var maxDoor = 1;
        for (var k = 0; k < view.map.doorCount; k++) {
            maxDoor = Math.max(maxDoor, L.upB[k], L.dnB[k], L.upA[k], L.dnA[k]);
        }

        var html = '';
        html += '<div class="kv"><b>T</b><span>' + tSnap2.toFixed(0) + ' s（采样点）</span></div>';
        html += '<div class="kv"><b>在场乘客</b><span>' + active.length + ' 人</span></div>';
        html += '<div class="kv"><b>池内计数(导出)</b><span>' + c.pool[idx] + ' 人</span></div>';
        html += '<div class="kv"><b>上车中(已预约,导出)</b><span>' +
            ((c.boarding && c.boarding[idx] !== undefined) ? c.boarding[idx] : reserved) + ' 人（已扣车厢容量）</span></div>';
        html += '<div class="badges">' +
            badge('走向车门', cnt[codes.waiting] || 0, '#4aa3ff') +
            badge('候车(门旁队列)', cnt[codes.waitingBoarding] || 0, '#2ecc71') +
            badge('走向出站', cnt[codes.toLeaving] || 0, '#c084fc') +
            badge('离站等待', cnt[codes.waitingLeaving] || 0, '#f1c40f') +
            '</div>';
        html += '<div class="doors">';
        var hadL = V.hadAlightAt(view, 0, tSnap2), hadR = V.hadAlightAt(view, 1, tSnap2);
        function freezeHint(st, had) {
            if (st === 0) return '';
            return had ? ' · 本次停站该侧 ' + had + ' 个门有下客 → 这些门可进后冻结 2s'
                       : ' · 本次停站该侧无下客 → 不冻结';
        }
        html += '<div class="doorstate ' + (sL === 0 ? 'd0' : (sL === 1 ? 'd1' : 'd2')) + '">上行侧门洞：' + V.doorStateName(sL) + freezeHint(sL, hadL) + '</div>';
        html += '<div class="doorstate ' + (sR === 0 ? 'd0' : (sR === 1 ? 'd1' : 'd2')) + '">下行侧门洞：' + V.doorStateName(sR) + freezeHint(sR, hadR) + '</div>';
        if (sL !== 0 || sR !== 0) html += '<div class="hintline">列车停站窗口内：门洞开放，可上下车</div>';
        html += '</div>';
        html += '<div class="sub">各车门负载（上车 / 下车）</div>';
        for (var k2 = 0; k2 < view.map.doorCount; k2++) {
            html += '<div class="doorpair">' +
                bar('门' + k2 + ' 上(上行)', L.upB[k2], maxDoor, '#2ecc71') +
                bar('门' + k2 + ' 下(下行)', L.dnB[k2], maxDoor, '#2ecc71') +
                bar('门' + k2 + ' 下客(上行)', L.upA[k2], maxDoor, '#e67e22') +
                bar('门' + k2 + ' 下客(下行)', L.dnA[k2], maxDoor, '#e67e22') +
                '</div>';
        }
        ui.stats.innerHTML = html;
    }

    function badge(name, n, color) {
        return '<span class="badge" style="border-color:' + color + '"><i style="background:' + color + '"></i>' + name + ' <b>' + n + '</b></span>';
    }

    // ---------------- 图例 ----------------
    // 颜色与 viewer.js 的调色板同源（按 statusCodes 数值取色），避免两处不一致
    function initLegend() {
        var el = document.getElementById('legendCard');
        if (!el) return;
        function dot(color, text) {
            return '<div class="li"><span class="sw" style="background:' + color + '"></span>' + text + '</div>';
        }
        function sq(color, text) {
            return '<div class="li"><span class="sw sq" style="background:' + color + '"></span>' + text + '</div>';
        }
        var p = view.palette;
        var h = '';
        h += dot(p[codes.waiting], '走向车门（前往候车中）');
        h += '<div class="li"><span class="sw" style="background:' + p[codes.waitingBoarding] + ';opacity:.55"></span>' +
            '候车（门旁队列列内 / 门洞 3m 圆内；门洞可进后仍按 0.15 倍速等待，直到冻结期结束）</div>';
        h += '<div class="li"><span class="sw" style="background:' + p[codes.boarding] +
            ';box-shadow:inset 0 0 0 2px rgba(255,255,255,.90)"></span><b>上车中(已预约)</b>（已扣该车厢容量、正走进门洞到车厢侧；到达车厢侧即完成上车）</div>';
        h += '<div class="li"><span class="sw sq" style="background:' + p[codes.boarding] + '"></span>上车中(已预约) 人数曲线</div>';
        h += dot(p[codes.toLeaving], '走向出站口（前往离站中）');
        h += dot(p[codes.waitingLeaving], '离站等待（离站队列中）');
        h += dot(p[codes.alighting], '下车中（过渡态，通常一瞬）');
        h += dot(p[codes.inTransit], '列车中 / 离站中（过渡态：采样偶现 1 刻，不属站台状态）');
        h += sq(V.COLORS.doorBoarding, '门洞槽位：列车处理上车（普通空间）');
        h += sq(V.COLORS.doorAlighting, '门洞槽位：列车处理下车（相对障碍，排斥上车乘客）');
        h += sq(V.COLORS.doorBlocked, '门洞槽位：无列车停靠（封堵，等同侧墙）');
        h += dot('#d9b23a', '车门目标点（每个门洞中心 = 列车侧一层 0.30/11.70）');
        h += dot('#7fd1c0', '出站目标点（两端进出站厅内）');
        h += dot('#8fa8bd', '进站入池点（两端进出站厅内）');
        h += '<div class="note">圆点直径 ≈ 个体半径（0.22m）。灰色线 = 可通行域边界墙段（随门洞三态重建）。' +
            '打开“区域与门洞路径点”可看到 22 个区域、门洞内外路径点、' +
            '<b>完成上车判定区（绿色虚线框：x ≤ 0.80/11.20，y = 门中心 ±1.25m）</b>、' +
            '<b>站台门旁垂直队列列条带（判据A：站进列内即状态转移）</b> 与 ' +
            '<b>门洞开口面 3m 圆（判据B：进入即状态转移）</b>。<br>' +
            '口径：<b>候车(3) → 上车中·已预约(4，扣车厢容量) → 列车中(5)</b>；SF 站台由运动层驱动，' +
            '非 SF 站台（数据 meta.nonSF=1）由事件44/45 + 固定时间完成（走到车门/出站口各 ' +
            '(<code>meta.walkToDoor</code>/<code>walkToExit</code>) 秒）。<br>' +
            '数据来源：本工程社会力模型仿真的**真实轨迹**（非前端重算），由 ' +
            '<code>web/tools/sf_trace_export.cpp</code> 导出。</div>';
        el.innerHTML = h;
    }

    function updateInspector() {
        var html = '';
        if (state.selectedId === null) {
            html = '<div class="sub">点击站台上的乘客可查看个体详情</div>' +
                '<div class="hintline">提示：圆点颜色 = 乘客状态；拖动下方时间轴或点“跳到门洞变化”可快速定位列车到发。</div>';
            ui.inspector.innerHTML = html;
            return;
        }
        var ped = null;
        for (var i = 0; i < view.peds.length; i++) if (view.peds[i].id === state.selectedId) { ped = view.peds[i]; break; }
        if (!ped) { ui.inspector.innerHTML = '<div class="sub">该乘客不在导出窗口内</div>'; return; }
        var tSel = V.snapTick(view, state.tick);            // 个体详情同样取实际采样点
        var pos = V.pedPosAt(view, ped, tSel);
        var prev = V.pedPosAt(view, ped, tSel - view.step);
        var sp = 0;
        if (pos && prev) sp = Math.sqrt(Math.pow(pos.x - prev.x, 2) + Math.pow(pos.y - prev.y, 2)) / view.step / 100;
        var st = V.pedStatusAt(ped, tSel);
        var slotTxt = ped.slot >= 0 ? ('侧别 ' + (Math.floor(ped.slot / view.map.doorCount) === 0 ? '上行(左)' : '下行(右)') +
            ' / 门序 ' + (ped.slot % view.map.doorCount) + '（车厢 ' + Math.floor((ped.slot % view.map.doorCount) / 2) + '）') : '未分配';
        html += '<div class="kv"><b>乘客ID</b><span>' + ped.id + '</span></div>';
        html += '<div class="kv"><b>状态</b><span style="color:' + (view.palette[st] || '#ccc') + '">' +
            ((trace.statusNames && trace.statusNames[st]) || ('状态' + st)) + '</span></div>';
        html += '<div class="kv"><b>运动目标</b><span>' + (ped.tt === 0 ? '候车区（上车）' : '出站口（离站）') + '</span></div>';
        html += '<div class="kv"><b>是否上车中(已预约)</b><span>' +
            (ped.tt === 0
                ? (st === codes.boarding
                    ? '<b style="color:#f1c40f">是（已扣车厢容量，正走向车厢侧）</b>'
                    : (st === codes.waitingBoarding ? '候车中（门旁队列/3m 圆内，尚未预约）' : '未到候车/上车阶段'))
                : '—（离站流程）') + '</span></div>';
        html += '<div class="kv"><b>队内序号</b><span>' +
            (ped.seq >= 0 ? (ped.seq + '（先到先排：越小越靠前）') : '未进入目的点范围') + '</span></div>';
        html += '<div class="kv"><b>车门槽位</b><span>' + slotTxt + '</span></div>';
        html += '<div class="kv"><b>位置 (m)</b><span>' + (pos ? (pos.x / 100).toFixed(2) + ', ' + (pos.y / 100).toFixed(2) : '—') + '</span></div>';
        html += '<div class="kv"><b>速度 (m/s)</b><span>' + sp.toFixed(2) + '</span></div>';
        html += '<div class="kv"><b>期望速率 (m/s)</b><span>' + (ped.v0Cm / 100).toFixed(2) + '</span></div>';
        html += '<div class="kv"><b>个体半径 (m)</b><span>' + (ped.rCm / 100).toFixed(2) + '</span></div>';
        html += '<div class="kv"><b>行程</b><span>' + ped.ss + ' → ' + ped.ds + '（最大等待 ' + ped.mw + 's）</span></div>';
        html += '<div class="kv"><b>窗口内出现</b><span>T=' + ped.t0 + ' … ' + ped.t1 + '（' + Math.round((ped.t1 - ped.t0) / 1) + ' s）</span></div>';
        html += '<div class="kv"><b>状态轨迹</b><span>' + ped.st.map(function (r) {
            var nm = (trace.statusNames && trace.statusNames[r[1]]) || r[1];
            return 'T' + r[0] + ' ' + nm;
        }).join(' → ') + '</span></div>';
        ui.inspector.innerHTML = html;
    }

    // ---------------- 播放循环 ----------------
    var lastTs = 0;
    function loop(ts) {
        if (!lastTs) lastTs = ts;
        var dt = Math.min(0.25, (ts - lastTs) / 1000);
        lastTs = ts;
        if (state.playing) {
            state.tick += dt * state.speed;         // speed=1 → 1 仿真秒 / 真实秒
            if (state.tick >= view.endTick) { state.tick = view.endTick; state.playing = false; updatePlayBtn(); }
            render();
        }
        requestAnimationFrame(loop);
    }

    function updatePlayBtn() {
        ui.btnPlay.textContent = state.playing ? '⏸ 暂停' : '▶ 播放';
    }

    // ---------------- 命中检测（点击 / 悬停选人） ----------------
    function pickPed(clientX, clientY) {
        var r = stage.getBoundingClientRect();
        var dpr = stage.width / Math.max(1, r.width);
        var px = (clientX - r.left) * dpr, py = (clientY - r.top) * dpr;
        var L = V.computeLayout(stage.width, stage.height, view.map);
        var active = V.activePedsAt(view, V.snapTick(view, state.tick));
        var best = null, bestD = 1e9;
        for (var i = 0; i < active.length; i++) {
            var a = active[i];
            var dx = L.sx(a.y / 100) - px, dy = L.sy(a.x / 100) - py;
            var d = dx * dx + dy * dy;
            if (d < bestD) { bestD = d; best = a.ped.id; }
        }
        return (Math.sqrt(bestD) <= Math.max(9 * dpr, L.scale * 0.45)) ? best : null;   // 命中半径（按 dp 放大）
    }

    // ---------------- 事件绑定 ----------------
    function bind() {
        ui.btnPlay.addEventListener('click', function () { state.playing = !state.playing; updatePlayBtn(); });
        ui.btnPrev.addEventListener('click', function () { state.tick = Math.max(view.startTick, Math.floor(state.tick) - 1); render(); });
        ui.btnNext.addEventListener('click', function () { state.tick = Math.min(view.endTick, Math.floor(state.tick) + 1); render(); });
        ui.btnEvent.addEventListener('click', function () {
            var runs = trace.doorRuns.tick;
            for (var i = 0; i < runs.length; i++) {
                if (runs[i] > Math.floor(state.tick) + 0.001) { state.tick = runs[i]; render(); return; }
            }
            state.tick = runs.length ? runs[runs.length - 1] : state.tick;   // 已是最后一次变化
            render();
        });
        ui.speed.addEventListener('change', function () { state.speed = parseFloat(ui.speed.value); });
        ui.seek.addEventListener('input', function () { state.tick = parseFloat(ui.seek.value); render(); });
        ['tgTrail', 'tgWalls', 'tgRadius', 'tgTargets', 'tgArrows', 'tgQueued'].forEach(function (id) {
            ui[id].addEventListener('change', render);
        });
        stage.addEventListener('click', function (e) {
            state.selectedId = pickPed(e.clientX, e.clientY);
            updateInspector();
            render();
        });
        stage.addEventListener('mousemove', function (e) {
            var id = pickPed(e.clientX, e.clientY);
            if (id !== state.hoverId) { state.hoverId = id; stage.style.cursor = id ? 'pointer' : 'default'; if (!state.playing) render(); }
        });
        stage.addEventListener('mouseleave', function () { state.hoverId = null; if (!state.playing) render(); });
        chart.addEventListener('click', function (e) {
            var r = chart.getBoundingClientRect();
            var dpr = chart.width / Math.max(1, r.width);
            var padL = V.CHART_PAD.l * dpr, padR = V.CHART_PAD.r * dpr;   // 与 renderChart 用同一份内边距常量
            var x = (e.clientX - r.left) * dpr;
            var frac = (x - padL) / Math.max(1, (chart.width - padL - padR));
            frac = Math.max(0, Math.min(1, frac));
            state.tick = view.startTick + frac * (view.ticks - 1);
            render();
        });
        document.addEventListener('keydown', function (e) {
            if (e.code === 'Space') { e.preventDefault(); state.playing = !state.playing; updatePlayBtn(); }
            else if (e.code === 'ArrowRight') { state.tick = Math.min(view.endTick, Math.floor(state.tick) + 1); render(); }
            else if (e.code === 'ArrowLeft') { state.tick = Math.max(view.startTick, Math.floor(state.tick) - 1); render(); }
            else if (e.code === 'Home') { state.tick = view.startTick; render(); }
            else if (e.code === 'End') { state.tick = view.endTick; render(); }
            else if (e.key === '+' || e.key === '=') { ui.speed.selectedIndex = Math.min(ui.speed.options.length - 1, ui.speed.selectedIndex + 1); state.speed = parseFloat(ui.speed.value); }
            else if (e.key === '-' || e.key === '_') { ui.speed.selectedIndex = Math.max(0, ui.speed.selectedIndex - 1); state.speed = parseFloat(ui.speed.value); }
        });
        window.addEventListener('resize', function () { fitAll(); render(); });
    }

    // ---------------- 初始化 ----------------
    function initMeta() {
        var m = trace.meta;
        ui.meta.innerHTML =
            '站台 <b>' + m.stationID + '</b> · 窗口 T=' + m.startTick + '…' + m.endTick + ' s（' +
            m.passengerCount + ' 位乘客 · ' + m.samples + ' 个采样点 · 池峰值 ' + m.poolPeak + ' 人）' +
            '<br>地图 12m × 40m 连续坐标 · 1 tick = 1s · 位置采样间隔 ' + m.step + ' tick' +
            '<br><span class="dim">' + m.generatedBy + '</span>' +
            '<br><span class="dim">口径：候车=门旁垂直队列列内 / 门洞开口面 3m 圆；' +
            '上车中(已预约)=已扣该车厢容量、正走进门洞到车厢侧，到达即完成上车；队内序号=先到先排。' +
            '站台模式：' + (m.nonSF ? '非 SF（无空间运动，走到车门/出站口各 ' +
                       m.walkToDoor + 's/' + m.walkToExit + 's）' : 'SF 社会力') + '</span>';
    }

    fitAll();
    ui.seek.min = String(view.startTick);
    ui.seek.max = String(view.endTick);
    ui.seek.step = '1';
    ui.seek.value = String(view.startTick);
    state.tick = view.startTick;
    // 可选 URL 参数：?t=1698&select=6057 → 直接跳到某刻并选中某乘客（用于展示/排查轨迹）
    try {
        if (window.location && window.location.search) {
            var params = new URLSearchParams(window.location.search);
            var qt = parseFloat(params.get('t'));
            var qs = parseInt(params.get('select'), 10);
            if (isFinite(qt)) state.tick = Math.max(view.startTick, Math.min(view.endTick, qt));
            if (isFinite(qs)) state.selectedId = qs;
            ui.seek.value = String(state.tick);
        }
    } catch (e) { /* file:// 或旧浏览器不支持 URLSearchParams：忽略 */ }
    updatePlayBtn();
    initMeta();
    initLegend();
    bind();
    updateInspector();
    render();
    requestAnimationFrame(loop);
})();
