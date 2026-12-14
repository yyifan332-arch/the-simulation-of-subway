/* ============================================================================
 * 站台乘客行为展示 —— 前端核心（数据解码 + 布局 + 渲染 + 交互）
 * ----------------------------------------------------------------------------
 * 数据来源：web/data/platform_trace.js（由 web/tools/sf_trace_export.cpp 从
 *           本工程的社会力模型仿真中导出；坐标单位为厘米整数，pos 为增量编码）。
 * 设计要点：
 *   1) 只读展示：不改动、也不重新实现仿真，浏览器里播放的是**真实仿真轨迹**。
 *   2) 坐标约定：平台 x（横向，0=左侧/上行侧 … 12=右侧/下行侧）
 *                平台 y（纵向，0=上端   … 40=下端，即站台长度方向）
 *      屏幕映射：屏幕 X ← 平台 y（横向铺满），屏幕 Y ← 平台 x（纵向），即"把站台横过来画"，
 *      于是 40m 长的站台在宽屏上占满宽度、12m 宽在纵向只占三分之一，观感最好。
 *   3) 渲染函数 renderFrame(ctx, ...) 只依赖传入的 2D 上下文与数据（不读 DOM），
 *      因此可用 node 的 mock ctx 做无浏览器冒烟测试（见 web/tools/preview_png.js）。
 *   4) **当前口径（2026-10-26 起）**：`PS_WAITING_BOARDING`（候车，门旁队列列/3m 圆内）与
 *      `PS_BOARDING`（上车中·已预约：已扣车厢容量、正走进门洞到车厢侧）是两个不同的可视状态；
 *      画面上：半透明绿点 = 候车；土黄点 + 白心点 = 上车中(已预约)；虚线 = 列车侧一层（上车完成线）；
 *      打开"区域与门洞路径点"还会画出**垂直队列列条带**与**门洞开口面 3m 圆**两条判据。
 *      非 SF 站台（数据 meta.nonSF=1）没有空间运动，画面只剩逻辑状态，图例改为"固定时间"说明。
 * ========================================================================== */
(function (global) {
    'use strict';

    var VERSION = '1.0.0';

    // ---------------- 配色（深色主题） ----------------
    var COLORS = {
        bg: '#0e141c',
        outside: '#0a0f15',
        walkable: '#1c2937',
        walkableEdge: '#2f4256',
        concourse: '#20364b',
        wall: '#4a6076',
        doorBlocked: '#28323d',
        doorAlighting: '#b5651d',
        doorBoarding: '#1f7a4d',
        target: '#d9b23a',
        radius: 'rgba(217,178,58,0.28)',
        zoneCore: 'rgba(217,178,58,0.10)',
        zoneConcourse: 'rgba(120,200,255,0.14)',
        zoneDoor: 'rgba(120,230,160,0.16)',
        waypoint: 'rgba(255,255,255,0.75)',
        grid: 'rgba(120,150,180,0.10)',
        text: '#c8d6e5',
        textDim: '#7d8fa3',
        select: '#ffd34d',
        trail: 'rgba(255,211,77,0.55)',
        // ---- 本轮新增：状态转移判据与入队可视化的装饰色 ----
        circle3m: 'rgba(120,230,160,0.40)',   // 判据B：以门洞开口面为圆心、半径 3m 的圆
        queueLane: 'rgba(120,200,255,0.12)',  // 判据A：站台门旁垂直队列列的物理条带（很淡的底色）
        reservedRing: 'rgba(255,255,255,0.90)' // 上车中(已预约) 乘客的白心点
    };

    // 状态 → 颜色（按 statusCodes 里的**数值**取，避免依赖枚举顺序）
    function statusPalette(codes) {
        var p = {};
        p[codes.generated] = '#8899aa';
        p[codes.entering] = '#8899aa';
        p[codes.waiting] = '#4aa3ff';          // 前往候车中：走向车门（蓝）
        p[codes.waitingBoarding] = '#2ecc71';  // 候车（门旁队列/3m 圆内，可能仍按 0.15 倍速等待）：半透明
        p[codes.boarding] = '#f1c40f';         // 上车中(已预约)：已扣车厢容量、正走向车厢侧（实心+白心点）
        p[codes.inTransit] = '#5c6b7a';        // 列车中（过渡态：已上车，通常不在池内，仅采样偶现 1 刻）
        p[codes.alighting] = '#e67e22';
        p[codes.waitingLeaving] = '#b06cf0';   // 离站队列中
        p[codes.leaving] = '#7d8fa3';          // 离站中（过渡态：正走出出站闸机，通常一瞬）
        p[codes.toLeaving] = '#c084fc';        // 前往离站中：走向出站口
        p[codes.departed] = '#5a6b7d';
        p[codes.abandoned] = '#e74c3c';
        return p;
    }

    // ---------------- 数据解码 ----------------
    // pos 为增量编码（首点绝对，其后相对上一采样点，单位 cm）→ 还原为绝对 cm 序列
    function decodePos(pos) {
        var n = pos.length >> 1;
        var out = new Float64Array(pos.length);
        var px = 0, py = 0;
        for (var i = 0; i < n; i++) {
            if (i === 0) { px = pos[0]; py = pos[1]; }
            else { px += pos[2 * i]; py += pos[2 * i + 1]; }
            out[2 * i] = px;
            out[2 * i + 1] = py;
        }
        return out;
    }

    // 把导出的原始数据整理成便于逐帧访问的视图（只做一次）
    function prepare(trace) {
        var meta = trace.meta;
        var map = trace.map;
        var n = meta.endTick - meta.startTick + 1;
        var view = {
            trace: trace, meta: meta, map: map,
            startTick: meta.startTick, endTick: meta.endTick, step: meta.step || 1,
            palette: statusPalette(trace.statusCodes || {}),
            peds: [],
            doorLeft: new Int8Array(n),
            doorRight: new Int8Array(n),
            ticks: n
        };
        // 门洞三态：变化点 → 逐刻数组（两侧共用同一份变化点索引）
        var runs = trace.doorRuns || { tick: [], left: [], right: [] };
        view.hadLeft = new Int8Array(n);
        view.hadRight = new Int8Array(n);
        var li = 0;
        for (var t = 0; t < n; t++) {
            var abs = meta.startTick + t;
            while (li + 1 < runs.tick.length && runs.tick[li + 1] <= abs) li++;
            view.doorLeft[t] = runs.left.length ? runs.left[li] : 0;
            view.doorRight[t] = runs.right.length ? runs.right[li] : 0;
            // 本次停站该侧是否有下客（决定"可进后再等 2s"的冻结期是否生效）
            view.hadLeft[t] = (runs.hadL && runs.hadL.length) ? runs.hadL[li] : 0;
            view.hadRight[t] = (runs.hadR && runs.hadR.length) ? runs.hadR[li] : 0;
        }
        // 乘客：解码位置并预置命中判断所需字段
        for (var i = 0; i < trace.passengers.length; i++) {
            var p = trace.passengers[i];
            var pos = decodePos(p.pos);
            view.peds.push({
                id: p.id, tt: p.tt, slot: p.slot, ss: p.ss, ds: p.ds, mw: p.mw,
                rCm: p.r, v0Cm: p.v0, t0: p.t0, t1: p.t1,
                st: p.st || [], ar: p.ar || [], seq: (p.seq === undefined ? -1 : p.seq),
                pos: pos, n: p.pos.length >> 1, src: p
            });
        }
        return view;
    }

    // ---------------- 逐刻查询 ----------------
    // 门洞状态：0=封堵(无车) 1=下客(相对障碍) 2=上车(普通空间)
    function doorStateAt(view, side, tick) {
        var idx = Math.floor(tick) - view.startTick;
        if (idx < 0) idx = 0;
        if (idx >= view.ticks) idx = view.ticks - 1;
        return side === 0 ? view.doorLeft[idx] : view.doorRight[idx];
    }

    function doorStateName(st) {
        return st === 0 ? '封堵（无车）' : (st === 1 ? '下客（相对障碍）' : '上车（普通空间）');
    }

    // 该侧"本次停站有下客的门数"（0..8）：>0 表示这些门可进后还要冻结 2s（按门独立判定）
    function hadAlightAt(view, side, tick) {
        var idx = Math.floor(tick) - view.startTick;
        if (idx < 0) idx = 0;
        if (idx >= view.ticks) idx = view.ticks - 1;
        return side === 0 ? (view.hadLeft ? view.hadLeft[idx] : 0)
                          : (view.hadRight ? view.hadRight[idx] : 0);
    }

    // 乘客在某时刻的状态码（状态变化点里最后一个 <= tick 的）
    function pedStatusAt(ped, tick) {
        var st = ped.st;
        if (!st.length) return -1;
        var s = st[0][1];
        for (var i = 0; i < st.length; i++) {
            if (st[i][0] <= tick) s = st[i][1]; else break;
        }
        return s;
    }

    // 乘客在某时刻是否"上车中(已预约)"：直接看状态码（PS_BOARDING）。
    // 说明：旧数据里的"已入队(StationWaitingQueues)"概念在当前模型中只有非 SF 站台使用，
    //   前端不再依赖它，统一用状态判断（数据里也不再导出 ar 变化点）。
    function pedReservedAt(ped, tick, boardingCode) {
        return pedStatusAt(ped, tick) === boardingCode;
    }

    // 乘客在某时刻是否存在（**严格按采样区间**判定；不做"延长存活"的淡出平滑）
    function pedVisibleAt(view, ped, tick) {
        return tick >= ped.t0 - 1e-6 && tick <= ped.t1 + 1e-6;
    }

    // 把任意时刻**吸附到实际采样格**（startTick + k·step）：
    // 画面上显示的必须是导出数据本身（位置/门洞/人数/曲线同源），不引入任何加工。
    function snapTick(view, tick) {
        var k = Math.floor((tick - view.startTick) / view.step + 1e-6);
        if (k < 0) k = 0;
        var kMax = Math.floor((view.endTick - view.startTick) / view.step);   // 采样格数（注意与"逐刻数组长度"不同）
        if (k > kMax) k = kMax;
        return view.startTick + k * view.step;
    }

    // 乘客在某时刻的位置（cm）：**直接取该时刻实际采样点的数据**，不做插值/平滑/缓动。
    // 播放时前端把时间吸附到采样格（见 snapTick），因此每个画面帧 = 一个真实导出样本。
    function pedPosAt(view, ped, tick) {
        if (!pedVisibleAt(view, ped, tick)) return null;
        var k = Math.round((tick - ped.t0) / view.step);
        if (k < 0) k = 0;
        if (k >= ped.n) k = ped.n - 1;
        return { x: ped.pos[2 * k], y: ped.pos[2 * k + 1] };   // cm
    }

    // 某刻在场乘客（数组元素含 pos/status；供渲染与命中检测复用）
    function activePedsAt(view, tick) {
        var out = [];
        for (var i = 0; i < view.peds.length; i++) {
            var p = view.peds[i];
            if (!pedVisibleAt(view, p, tick)) continue;
            var q = pedPosAt(view, p, tick);
            if (!q) continue;
            out.push({ ped: p, x: q.x, y: q.y, status: pedStatusAt(p, tick) });
        }
        return out;
    }

    // ---------------- 布局：平台坐标（米） ↔ 画布像素 ----------------
    function computeLayout(canvasW, canvasH, map) {
        var pad = { left: 40, right: 40, top: 30, bottom: 34 };
        var lengthM = map.length / 100;      // 平台纵向长度（y）：40m
        var widthM = map.width / 100;        // 平台横向宽度（x）：12m
        var scale = Math.min((canvasW - pad.left - pad.right) / lengthM,
                             (canvasH - pad.top - pad.bottom) / widthM);
        var ox = pad.left + ((canvasW - pad.left - pad.right) - lengthM * scale) / 2;
        var oy = pad.top + ((canvasH - pad.top - pad.bottom) - widthM * scale) / 2;
        var L = {
            pad: pad, scale: scale, lengthM: lengthM, widthM: widthM,
            ox: ox, oy: oy,
            sx: function (yM) { return ox + yM * scale; },   // 平台 y → 屏幕 X
            sy: function (xM) { return oy + xM * scale; },   // 平台 x → 屏幕 Y
            sw: function (lenM) { return lenM * scale; }
        };
        return L;
    }

    // 把 [x0,y0,x1,y1]（cm，x 横向 / y 纵向）转成屏幕矩形
    function rectToScreen(L, r) {
        var x0 = L.sx(r[1] / 100), x1 = L.sx(r[3] / 100);
        var y0 = L.sy(r[0] / 100), y1 = L.sy(r[2] / 100);
        return { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
    }

    function segToScreen(L, s) {
        return { x0: L.sx(s[1] / 100), y0: L.sy(s[0] / 100), x1: L.sx(s[3] / 100), y1: L.sy(s[2] / 100) };
    }

    // ---------------- 渲染 ----------------
    // opts: { trail:bool, walls:bool, radius:bool, targets:bool, arrows:bool,
    //         queuedOnly:bool, selectedId:int|null, hoverId:int|null, dpr:number }
    function renderFrame(ctx, view, tickFloat, opts) {
        opts = opts || {};
        var W = ctx.canvas.width, H = ctx.canvas.height;
        // dp = 设备像素比：画布按 devicePixelRatio 放大以保证清晰，故**字号/线宽/最小半径**等
        // 固定尺寸装饰也要按 dp 放大，否则在高分屏上会显得过小（几何尺寸由 L.scale 决定，无需再乘）。
        var dp = opts.dpr || 1;
        var map = view.map;
        var L = computeLayout(W, H, map);

        // 背景
        ctx.fillStyle = COLORS.outside;
        ctx.fillRect(0, 0, W, H);

        var plat = rectToScreen(L, [0, 0, map.width, map.length]);

        // 站台底板（默认按"墙"色，再把可通行域刷亮）
        ctx.fillStyle = COLORS.doorBlocked;
        ctx.fillRect(plat.x, plat.y, plat.w, plat.h);

        // 核心区
        var core = rectToScreen(L, map.core);
        ctx.fillStyle = COLORS.walkable;
        ctx.fillRect(core.x, core.y, core.w, core.h);

        // 两端进出站厅（在核心区内，单独染色）
        var ex0 = rectToScreen(L, map.exitTop), ex1 = rectToScreen(L, map.exitBottom);
        ctx.fillStyle = COLORS.concourse;
        ctx.fillRect(ex0.x, ex0.y, ex0.w, ex0.h);
        ctx.fillRect(ex1.x, ex1.y, ex1.w, ex1.h);

        // 门洞槽位（按当前三态着色）
        var k;
        for (k = 0; k < map.doorCount; k++) {
            var st0 = doorStateAt(view, 0, tickFloat);
            var st1 = doorStateAt(view, 1, tickFloat);
            var up = rectToScreen(L, map.upSlots[k]);
            var dn = rectToScreen(L, map.downSlots[k]);
            ctx.fillStyle = st0 === 0 ? COLORS.doorBlocked : (st0 === 1 ? COLORS.doorAlighting : COLORS.doorBoarding);
            ctx.fillRect(up.x, up.y, up.w, up.h);
            ctx.fillStyle = st1 === 0 ? COLORS.doorBlocked : (st1 === 1 ? COLORS.doorAlighting : COLORS.doorBoarding);
            ctx.fillRect(dn.x, dn.y, dn.w, dn.h);
        }

        // 区域（Zone）与门洞路径点：核心区段 / 两端厅 / 门洞槽位；路径点 = 门洞开口内侧+外侧两个点
        if (opts.radius) {
            // 本轮新增的判据装饰（门洞开口面 3m 圆、队列列条带）会画到站台边界之外，
            // 这里统一裁剪到站台矩形内，避免圆/条带溢出到页面背景上。
            ctx.save();
            ctx.beginPath();
            ctx.rect(plat.x, plat.y, plat.w, plat.h);
            ctx.clip();
            var zones = map.zones || [];
            for (k = 0; k < zones.length; k++) {
                var zn = zones[k], ar = zn.area;                  // [x0,y0,x1,y1]（厘米）
                if (!ar || ar.length < 4) continue;
                ctx.fillStyle = (zn.kind === 2) ? COLORS.zoneDoor
                              : (zn.kind === 1 ? COLORS.zoneConcourse : COLORS.zoneCore);
                ctx.fillRect(L.sx(ar[1] / 100), L.sy(ar[0] / 100),
                             L.sw((ar[3] - ar[1]) / 100), L.sw((ar[2] - ar[0]) / 100));
            }
            ctx.fillStyle = COLORS.waypoint;
            var wpOut = (map.waypointOut || 80) / 100, wpIn = (map.waypointIn || 35) / 100;
            var trainX = (map.doorTrainX || 30) / 100;
            for (k = 0; k < map.doorCount; k++) {
                var yk = map.doorCentersY[k] / 100;
                var pr = Math.max(1.5 * dp, L.scale * 0.10);
                var pts = [
                    { x: map.core[0] / 100 - wpIn, y: yk },   // 左：进门洞路径点（开口内侧）
                    { x: map.core[0] / 100 + wpOut, y: yk },  // 左：出门洞路径点（开口外侧）
                    { x: map.core[2] / 100 + wpIn, y: yk },   // 右
                    { x: map.core[2] / 100 - wpOut, y: yk }
                ];
                for (var pi = 0; pi < pts.length; pi++) {
                    ctx.beginPath();
                    ctx.arc(L.sx(pts[pi].y), L.sy(pts[pi].x), pr, 0, Math.PI * 2);
                    ctx.fill();
                }
                // 4→5 "**完成上车判定区**"（与本工程 SocialForceMovement.h 同口径）：
                //   x ≤ boardDoneX（= 判达线 0.55 + SF_BOARD_ARRIVE_TOL 0.25 = 0.80m），
                //   y ∈ 门洞槽位带 ± boardBandTol（= 门中心 ±1.25m）。
                //   注：旧的 0.55"入队判定线"已不再对应任何判定（SF 路径不再写 StationWaitingQueues），
                //   这里改画**真正生效**的完成判定区，避免图上画线 ≠ 代码判据。
                ctx.save();
                ctx.setLineDash([4 * dp, 3 * dp]);
                ctx.strokeStyle = COLORS.doorBoarding; ctx.lineWidth = Math.max(1, L.scale * 0.04);
                var doneX = (map.boardDoneX || 80) / 100;
                var bandTol = (map.boardBandTol || 25) / 100;
                var halfBand = 1.0 + bandTol;
                ctx.beginPath();
                ctx.moveTo(L.sx(yk - halfBand), L.sy(doneX)); ctx.lineTo(L.sx(yk + halfBand), L.sy(doneX));
                ctx.moveTo(L.sx(yk - halfBand), L.sy(12 - doneX)); ctx.lineTo(L.sx(yk + halfBand), L.sy(12 - doneX));
                ctx.moveTo(L.sx(yk - halfBand), L.sy(0)); ctx.lineTo(L.sx(yk - halfBand), L.sy(doneX));
                ctx.moveTo(L.sx(yk + halfBand), L.sy(0)); ctx.lineTo(L.sx(yk + halfBand), L.sy(doneX));
                ctx.stroke();
                ctx.restore();

                // ---- 本轮两条**状态转移判据**的可视化（与本工程 SocialForceMovement.h 同步）----
                // (A) 站台门旁垂直队列列的物理条带：y = 门中心 ± 1.35m、列宽 ±SF_QUEUE_COL_HALF，
                //     纵深 ∈ [SF_QUEUE_LANE_X − SF_QUEUE_COL_HEAD_GAP, 列尾]；
                // (B) 以门洞开口面为圆心、半径 SF_BOARD_TRAIN_ARRIVE_R 的圆。
                var laneHead = (map.queueLaneX || 90) / 100;
                var headGap = (map.queueHeadGap || 35) / 100;
                var spacing = (map.queueSpacing || 55) / 100;
                var colHalf = (map.queueColHalf || 55) / 100;
                var colHead = (map.queueColHeadGap || 55) / 100;
                var maxLen = map.queueMaxLen || 15;
                var arriveR = (map.boardArriveRadius || 300) / 100;
                var offY = 1.0 + headGap;                 // 列中心线距门洞中心（门宽/2 + 队首净距 = 1.35m）
                var depth0 = laneHead - colHead;          // 列起点纵深（0.35m）
                var depth1 = laneHead + (maxLen - 1) * spacing + colHalf;
                // 条带只画"前 4 个槽位"这一段（≈2.2m），完整列长度由虚线中心线表示：
                // 若把 64 条 9m 长的条带全部铺满，会把整张站台画成条纹、盖住区域与墙段。
                var depthBand = laneHead + 3 * spacing + colHalf;
                var side, coreX, sgn, laneIdx;
                // 队列列的"物理条带"：只填很淡的底色（不描边），否则 16 门 × 2 侧 × 2 列 = 64 条边框
                // 会把整张站台画满；条带中心线再用虚线画出来，读起来就是"两条沿 x 后退的队列列"。
                for (side = 0; side < 2; side++) {
                    coreX = (side === 0) ? map.core[0] / 100 : map.core[2] / 100;
                    sgn = (side === 0) ? 1 : -1;
                    for (laneIdx = 0; laneIdx < 2; laneIdx++) {
                        var laneCy = yk + (laneIdx === 0 ? -offY : offY);
                        var ly0 = laneCy - colHalf, ly1 = laneCy + colHalf;
                        var lx0 = coreX + sgn * depth0, lx1 = coreX + sgn * depthBand;
                        var rsx = L.sx(Math.min(ly0, ly1)), rsy = L.sy(Math.min(lx0, lx1));
                        ctx.fillStyle = COLORS.queueLane;
                        ctx.fillRect(rsx, rsy, L.sw(Math.abs(ly1 - ly0)), L.sw(Math.abs(lx1 - lx0)));
                    }
                }
                ctx.save();
                ctx.setLineDash([3 * dp, 4 * dp]);
                ctx.strokeStyle = 'rgba(120,200,255,0.55)'; ctx.lineWidth = Math.max(1, L.scale * 0.018);
                for (side = 0; side < 2; side++) {
                    coreX = (side === 0) ? map.core[0] / 100 : map.core[2] / 100;
                    sgn = (side === 0) ? 1 : -1;
                    for (laneIdx = 0; laneIdx < 2; laneIdx++) {
                        var ccy = yk + (laneIdx === 0 ? -offY : offY);
                        ctx.beginPath();
                        ctx.moveTo(L.sx(ccy), L.sy(coreX + sgn * depth0));
                        ctx.lineTo(L.sx(ccy), L.sy(coreX + sgn * depth1));
                        ctx.stroke();
                    }
                }
                ctx.restore();
                ctx.strokeStyle = COLORS.circle3m; ctx.lineWidth = Math.max(1, L.scale * 0.03);
                for (side = 0; side < 2; side++) {
                    coreX = (side === 0) ? map.core[0] / 100 : map.core[2] / 100;
                    ctx.beginPath();
                    ctx.arc(L.sx(yk), L.sy(coreX), L.sw(arriveR), 0, Math.PI * 2);
                    ctx.stroke();
                }
                void trainX;
            }
            ctx.restore();   // 结束"判据装饰裁剪到站台矩形"
        }

        // 边界墙段（两端 + 按当前门洞状态选取两侧的"封堵/开放"墙集）
        if (opts.walls) {
            var walls = map.walls;
            ctx.strokeStyle = COLORS.wall;
            ctx.lineWidth = Math.max(1.5 * dp, L.scale * 0.06);
            ctx.lineCap = 'round';
            var sets = [];
            if (walls.ends) sets.push(walls.ends);
            var s0 = doorStateAt(view, 0, tickFloat) === 0 ? walls.side0.closed : walls.side0.open;
            var s1 = doorStateAt(view, 1, tickFloat) === 0 ? walls.side1.closed : walls.side1.open;
            sets.push(s0); sets.push(s1);
            for (var si = 0; si < sets.length; si++) {
                var arr = sets[si];
                for (var i2 = 0; i2 < arr.length; i2++) {
                    var g = segToScreen(L, arr[i2]);
                    ctx.beginPath();
                    ctx.moveTo(g.x0, g.y0);
                    ctx.lineTo(g.x1, g.y1);
                    ctx.stroke();
                }
            }
        }

        // 目标点（车门目标 / 出站目标 / 入池点）
        if (opts.targets) {
            ctx.fillStyle = COLORS.target;
            for (k = 0; k < map.doorCount; k++) {
                drawDot(ctx, L.sx(map.boardTargetsUp[k][1] / 100), L.sy(map.boardTargetsUp[k][0] / 100), 2.2 * dp);
                drawDot(ctx, L.sx(map.boardTargetsDown[k][1] / 100), L.sy(map.boardTargetsDown[k][0] / 100), 2.2 * dp);
            }
            ctx.fillStyle = '#7fd1c0';
            var et, i3;
            for (i3 = 0; i3 < map.exitTargetsTop.length; i3++) {
                et = map.exitTargetsTop[i3];
                drawDot(ctx, L.sx(et[1] / 100), L.sy(et[0] / 100), 2.0 * dp);
            }
            for (i3 = 0; i3 < map.exitTargetsBottom.length; i3++) {
                et = map.exitTargetsBottom[i3];
                drawDot(ctx, L.sx(et[1] / 100), L.sy(et[0] / 100), 2.0 * dp);
            }
            ctx.fillStyle = '#8fa8bd';
            for (i3 = 0; i3 < map.entrancesTop.length; i3++) {
                et = map.entrancesTop[i3];
                drawDot(ctx, L.sx(et[1] / 100), L.sy(et[0] / 100), 1.8 * dp);
            }
            for (i3 = 0; i3 < map.entrancesBottom.length; i3++) {
                et = map.entrancesBottom[i3];
                drawDot(ctx, L.sx(et[1] / 100), L.sy(et[0] / 100), 1.8 * dp);
            }
        }

        // 门洞编号（贴在两侧走廊外侧）
        ctx.fillStyle = COLORS.textDim;
        ctx.font = (10 * dp) + 'px ui-monospace, Consolas, monospace';
        for (k = 0; k < map.doorCount; k++) {
            var yc = L.sx(map.doorCentersY[k] / 100);
            ctx.fillText('门' + k, yc - 9 * dp, plat.y - 6 * dp);
            ctx.fillText('门' + k, yc - 9 * dp, plat.y + plat.h + 12 * dp);
        }
        // 端别与轴向标注
        ctx.fillStyle = COLORS.text;
        ctx.font = (11 * dp) + 'px system-ui, sans-serif';
        ctx.fillText('上端（进出站厅）', ex0.x + 4 * dp, ex0.y + ex0.h + 12 * dp);
        ctx.fillText('下端（进出站厅）', ex1.x + 4 * dp, ex1.y - 4 * dp);
        ctx.fillText('← 站台纵向 y (m) →', plat.x + 4 * dp, plat.y + plat.h + 26 * dp);
        ctx.save();
        ctx.translate(plat.x - 8 * dp, plat.y + 8 * dp);
        ctx.rotate(-Math.PI / 2);
        ctx.fillStyle = COLORS.textDim;
        ctx.fillText('x (m) 上行侧 0 → 12 下行侧', 0, 0);
        ctx.restore();

        // 乘客
        var act = activePedsAt(view, tickFloat);
        var sel = opts.selectedId, hov = opts.hoverId;
        var waitBoarding = (view.trace.statusCodes || {}).waitingBoarding;
        var boardingCode = (view.trace.statusCodes || {}).boarding;
        var reservedCount = 0;
        for (var i4 = 0; i4 < act.length; i4++) {
            var a = act[i4];
            if (opts.queuedOnly && a.status !== waitBoarding) continue;
            var cx = L.sx(a.y / 100), cy = L.sy(a.x / 100);
            var r = Math.max(2.0 * dp, L.sw(a.ped.rCm / 100));
            // 候车（门旁队列/3m 圆内）= 半透明；**上车中(已预约)** = 实心 + 白心点（已扣车厢容量、正走进门洞）
            var reserved = (a.status === boardingCode);
            if (reserved) reservedCount++;
            ctx.globalAlpha = (a.status === waitBoarding) ? 0.55 : 1.0;
            ctx.fillStyle = view.palette[a.status] || '#cccccc';
            ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
            ctx.strokeStyle = 'rgba(0,0,0,0.45)'; ctx.lineWidth = 0.8 * dp; ctx.stroke();
            ctx.globalAlpha = 1.0;
            if (reserved) {
                ctx.fillStyle = COLORS.reservedRing;
                ctx.beginPath(); ctx.arc(cx, cy, Math.max(0.9 * dp, r * 0.38), 0, Math.PI * 2); ctx.fill();
            }
        }
        // 选中乘客：拖尾 + 高亮环 + 速度箭头
        if (sel !== null && sel !== undefined) {
            var sp = null;
            for (var i5 = 0; i5 < view.peds.length; i5++) if (view.peds[i5].id === sel) { sp = view.peds[i5]; break; }
            if (sp) {
                if (opts.trail) {
                    ctx.strokeStyle = COLORS.trail; ctx.lineWidth = 1.6 * dp;
                    ctx.beginPath();
                    var started = false;
                    for (var t2 = Math.max(sp.t0, tickFloat - 60); t2 <= tickFloat; t2 += view.step) {
                        var q2 = pedPosAt(view, sp, t2);
                        if (!q2) continue;
                        var qx = L.sx(q2.y / 100), qy = L.sy(q2.x / 100);
                        if (!started) { ctx.moveTo(qx, qy); started = true; } else ctx.lineTo(qx, qy);
                    }
                    ctx.stroke();
                }
                var q3 = pedPosAt(view, sp, tickFloat);
                if (q3) {
                    var px3 = L.sx(q3.y / 100), py3 = L.sy(q3.x / 100);
                    // 速度（由相邻采样点差分得到，cm/s → m/s）
                    var vx = 0, vy = 0;
                    var qA = pedPosAt(view, sp, tickFloat - view.step);
                    if (qA) {
                        vx = (q3.y - qA.y) / view.step / 100;   // 注意：屏幕横向对应平台 y
                        vy = (q3.x - qA.x) / view.step / 100;   // 屏幕纵向对应平台 x
                    }
                    if (opts.arrows && (Math.abs(vx) + Math.abs(vy) > 0.02)) {
                        var vlen = Math.sqrt(vx * vx + vy * vy);
                        var k2 = Math.min(3.2, 0.9 + vlen) * L.scale;
                        ctx.strokeStyle = '#ffd34d'; ctx.lineWidth = 2 * dp;
                        ctx.beginPath(); ctx.moveTo(px3, py3);
                        ctx.lineTo(px3 + (vx / vlen) * k2, py3 + (vy / vlen) * k2);
                        ctx.stroke();
                    }
                    ctx.strokeStyle = COLORS.select; ctx.lineWidth = 2.2 * dp;
                    ctx.beginPath(); ctx.arc(px3, py3, Math.max(4 * dp, L.sw(sp.rCm / 100) + 3 * dp), 0, Math.PI * 2); ctx.stroke();
                }
            }
        }
        if (hov !== null && hov !== undefined) {
            for (var i6 = 0; i6 < act.length; i6++) if (act[i6].ped.id === hov) {
                ctx.strokeStyle = 'rgba(255,255,255,0.75)'; ctx.lineWidth = 1.4 * dp;
                ctx.beginPath();
                ctx.arc(L.sx(act[i6].y / 100), L.sy(act[i6].x / 100), Math.max(4 * dp, L.sw(act[i6].ped.rCm / 100) + 2 * dp), 0, Math.PI * 2);
                ctx.stroke();
                break;
            }
        }

        // 左上角信息：时刻 / 人数 / 两侧门洞三态
        var sL = doorStateAt(view, 0, tickFloat), sR = doorStateAt(view, 1, tickFloat);
        // 【弃乘提示】导出数据带"因拥挤未上车"的弃乘事件（meta.congestionAbandon = [[tick,n],...]）：
        //   事件后 8 秒内显示红色横幅，让"挤不上车 → 等待超时 → 弃乘"在画面上可见。
        var cong = view.meta.congestionAbandon;
        // 【挤不上车提示】meta.leftBehind = [[tick,n],...]：列车开出时仍有 n 人没上去（继续等下一班）。
        var lb = view.meta.leftBehind;
        if (lb && lb.length)
        {
            var lN = 0, lT = -1;
            for (var li = 0; li < lb.length; li++)
            {
                if (tickFloat >= lb[li][0] - 0.5 && tickFloat <= lb[li][0] + 6)
                { lN += lb[li][1]; lT = lb[li][0]; }
            }
            if (lN > 0)
            {
                var lx = plat.x + 2 * dp, ly = 66 * dp;
                ctx.fillStyle = "rgba(241,196,15,0.92)";
                ctx.fillRect(lx, ly, 340 * dp, 20 * dp);
                ctx.fillStyle = "#1b2531";
                ctx.font = (11 * dp) + "px ui-monospace, Consolas, monospace";
                ctx.fillText("T=" + lT + " 列车开出，" + lN + " 人没上去（继续等下一班）", lx + 6 * dp, ly + 14 * dp);
            }
        }

        if (cong && cong.length)
        {
            var showN = 0, showT = -1;
            for (var ci = 0; ci < cong.length; ci++)
            {
                if (tickFloat >= cong[ci][0] - 0.5 && tickFloat <= cong[ci][0] + 8)
                { showN += cong[ci][1]; showT = cong[ci][0]; }
            }
            if (showN > 0)
            {
                var bx = plat.x + 2 * dp, by = 44 * dp;
                ctx.fillStyle = 'rgba(231,76,60,0.92)';
                ctx.fillRect(bx, by, 360 * dp, 20 * dp);
                ctx.fillStyle = '#ffffff';
                ctx.font = (11 * dp) + 'px ui-monospace, Consolas, monospace';
                ctx.fillText('T=' + showT + '  ' + showN + ' 人因拥挤未上车 -> 弃乘（走向出站口）',
                             bx + 6 * dp, by + 14 * dp);
            }
        }
        ctx.fillStyle = COLORS.text;
        ctx.font = (12 * dp) + 'px ui-monospace, Consolas, monospace';
        ctx.fillText('T = ' + tickFloat.toFixed(1) + ' s   站台 ' + view.meta.stationID +
            '   在场 ' + act.length + ' 人   上车中(已预约) ' + reservedCount + ' 人', plat.x + 2 * dp, 16 * dp);
        ctx.fillStyle = sL === 0 ? COLORS.textDim : (sL === 1 ? COLORS.doorAlighting : COLORS.doorBoarding);
        ctx.fillText('上行侧门洞: ' + doorStateName(sL), plat.x + 2 * dp, 30 * dp);
        ctx.fillStyle = sR === 0 ? COLORS.textDim : (sR === 1 ? COLORS.doorAlighting : COLORS.doorBoarding);
        ctx.fillText('下行侧门洞: ' + doorStateName(sR), plat.x + 210 * dp, 30 * dp);

        return { layout: L, active: act };
    }

    function drawDot(ctx, x, y, r) {
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
    }

    // ---------------- 时间序列图（人数曲线） ----------------
    // 图表内边距（**CSS 像素**基准；实际绘制与命中检测都要乘 dp，两处必须用同一份常量）
    var CHART_PAD = { l: 34, r: 8, t: 10, b: 16 };

    function renderChart(ctx, view, tickFloat, opts) {
        opts = opts || {};
        var W = ctx.canvas.width, H = ctx.canvas.height;
        var dp = opts.dpr || 1;
        var padL = CHART_PAD.l * dp, padR = CHART_PAD.r * dp, padT = CHART_PAD.t * dp, padB = CHART_PAD.b * dp;
        ctx.fillStyle = COLORS.outside;
        ctx.fillRect(0, 0, W, H);

        var c = view.trace.counts;
        // 注意："候车"= 状态 PS_WAITING_BOARDING（门旁队列/3m 圆内）；"上车中(已预约)"= 状态 PS_BOARDING（正走进门洞）
        //     两者不再等价，故分成两条曲线。
        var series = [
            { name: '在场', data: c.pool, color: '#7fb2ff' },
            { name: '上车中(已预约)', data: c.boarding || [], color: '#f1c40f' },
            { name: '候车(门旁队列)', data: c.queued, color: '#2ecc71' },
            { name: '走向车门', data: c.walking, color: '#4aa3ff' },
            { name: '离站等待', data: c.leaving, color: '#b06cf0' }
        ].filter(function (s) { return s.data && s.data.length; });
        var maxV = 1;
        for (var s = 0; s < series.length; s++)
            for (var i = 0; i < series[s].data.length; i++)
                if (series[s].data[i] > maxV) maxV = series[s].data[i];

        var n = view.ticks;
        var xOf = function (t) { return padL + (W - padL - padR) * (t / Math.max(1, n - 1)); };
        var yOf = function (v) { return H - padB - (H - padT - padB) * (v / maxV); };

        // 网格 + 纵轴刻度
        ctx.strokeStyle = COLORS.grid; ctx.lineWidth = 1 * dp;
        ctx.fillStyle = COLORS.textDim; ctx.font = (10 * dp) + 'px ui-monospace, monospace';
        for (var g = 0; g <= 2; g++) {
            var v = Math.round(maxV * g / 2);
            var yy = yOf(v);
            ctx.beginPath(); ctx.moveTo(padL, yy); ctx.lineTo(W - padR, yy); ctx.stroke();
            ctx.fillText(String(v), 4 * dp, yy + 3 * dp);
        }
        // 门洞开放区间（列车停站窗口）底色
        for (var t = 0; t < n; t++) {
            var openL = view.doorLeft[t] !== 0, openR = view.doorRight[t] !== 0;
            if (!openL && !openR) continue;
            ctx.fillStyle = openL && openR ? 'rgba(46,204,113,0.18)' : (openL ? 'rgba(46,204,113,0.12)' : 'rgba(230,126,34,0.12)');
            ctx.fillRect(xOf(t), padT, Math.max(1 * dp, (W - padL - padR) / n), H - padT - padB);
        }
        // 曲线
        for (var s2 = 0; s2 < series.length; s2++) {
            ctx.strokeStyle = series[s2].color; ctx.lineWidth = 1.6 * dp;
            ctx.beginPath();
            for (var i2 = 0; i2 < series[s2].data.length; i2++) {
                var x = xOf(i2), y = yOf(series[s2].data[i2]);
                if (i2 === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
            }
            ctx.stroke();
        }
        // 播放头
        var hx = xOf(Math.floor(tickFloat) - view.startTick);
        ctx.strokeStyle = '#ffd34d'; ctx.lineWidth = 1.4 * dp;
        ctx.beginPath(); ctx.moveTo(hx, padT); ctx.lineTo(hx, H - padB); ctx.stroke();
        // 图例
        ctx.font = (10 * dp) + 'px system-ui, sans-serif';
        var lx = padL + 4 * dp;
        for (var s3 = 0; s3 < series.length; s3++) {
            ctx.fillStyle = series[s3].color;
            ctx.fillRect(lx, 2 * dp, 8 * dp, 3 * dp);
            ctx.fillStyle = COLORS.text;
            ctx.fillText(series[s3].name, lx + 11 * dp, 6 * dp);
            lx += (11 + ctx.measureText(series[s3].name).width + 12) * dp;
        }
        return { xOfTick: xOf, maxV: maxV, pad: CHART_PAD, dpr: dp };
    }

    global.PlatformViewer = {
        version: VERSION,
        COLORS: COLORS,
        CHART_PAD: CHART_PAD,
        decodePos: decodePos,
        prepare: prepare,
        doorStateAt: doorStateAt,
        doorStateName: doorStateName,
        hadAlightAt: hadAlightAt,
        pedStatusAt: pedStatusAt,
        pedReservedAt: pedReservedAt,
        pedVisibleAt: pedVisibleAt,
        pedPosAt: pedPosAt,
        snapTick: snapTick,
        activePedsAt: activePedsAt,
        computeLayout: computeLayout,
        rectToScreen: rectToScreen,
        segToScreen: segToScreen,
        renderFrame: renderFrame,
        renderChart: renderChart
    };
})(typeof window !== 'undefined' ? window : globalThis);
