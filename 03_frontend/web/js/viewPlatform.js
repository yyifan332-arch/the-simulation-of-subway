/* ============================================================================
   viewPlatform.js —— ② 站台微观回放（旗舰视图）
   ----------------------------------------------------------------------------
   【文件定位】
     本工作台最复杂、也是最能体现"前端忠实呈现引擎"的视图：
     把某一年站 16 个门洞的站台平面（45m × 12m）画成 SVG 地图，并在其上
     逐帧回放每一名乘客的连续坐标、门洞三态、在站人数曲线。

   【保真原则（沿用上一版前端的明确约定）】
     **前端不做任何模型近似，也不做位置插值/平滑/缓动。**
     每帧先把播放时间吸附到导出采样格（meta.step），再直接取该采样点的
     位置 / 门洞三态 / 池内计数 / 曲线值 —— 画面即引擎数据本身。
     因此"动画看起来跳"是引擎采样步长的真实反映，不是渲染缺陷。

   【数据来源与结构】
     test01 引擎（tf_export.cpp 逐刻采样 PedestrianPool）导出 trace_<站号>.json：
       meta        { stationID, startTick, endTick, step, ticks, passengerCount, poolPeak }
       map         站台几何：length/width（厘米）、upStrip/downStrip/core、exitTop/exitBottom、
                   upSlots/downSlots（各 8 个门洞槽位矩形）、zones（22 个功能区域）、
                   walls（ends 端墙 / side0 与 side1 的门洞墙段，各含 open/closed 两套）、
                   boardTargetsUp/Down、exitTargetsTop/Bottom、entrancesTop/Bottom、
                   doorTrainArriveX（上车判达线位置）
       passengers[] { id, pos（**增量编码**的两两坐标，见 decode()）, st（状态变化序列 [[tick,status],…]）,
                      tt 目标类型, slot 门洞槽位, ss 起点站, ds 终点站, mw 最大等待容忍,
                      r 半径(厘米), v0 期望速率(厘米/秒), t0/t1 出现区间, s0 首刻 }
       counts      { pool, walking, queued, leaving } —— 逐刻的池内人数
       doorRuns    { tick[], left[], right[] } —— 门洞三态变化点
       statusNames { 状态码 → 中文名 }

   【坐标旋转 90°（本视图最容易读错的一处）】
     屏幕 X ← 站台 y（长度方向 45m）；屏幕 Y ← 站台 x（宽度方向 12m）
     所以：顶部 = 上行侧车门走廊、底部 = 下行侧车门走廊、左端 = 站台上端厅。
     所有几何换算集中在 rectPx / ptPx / wallPx 三个函数里。

   【性能设计】
     · 坐标用 Int16Array 存解码后的绝对值（而不是每帧解析增量），
       每帧只做 O(可见人数) 的换算；
     · 播放**不再由本视图计时**：时钟与 rAF 已收归 playback.js 的 RSPlay 总线
       （改造前这里有一个 loop()，是四个各自计时的回放器之一）；
       本视图只提供 seek/sync；页内 speed 单位仍是"刻/秒"，由总线换算成"仿真秒/真实秒"；
     · 每个乘客的状态查询用二分（statusAt），因为状态变化序列是有序的。
   ============================================================================ */
var ViewPlatform = (function () {

  /**
   * 视图模块级状态（单例）。
   * 注意：这是"每个视图一份实例"的写法（不是工厂），因此 M 在整个会话中持续存在，
   *       切换视图不会丢失播放位置与选中乘客；onHide 只暂停播放。
   */
  var M = {
    tr: null,            // 原始轨迹 JSON（引擎导出，只读）
    pax: null,           // 解码后的乘客数组（decode() 的产物）
    pxPerM: 3,           // 米 → 像素的比例（随容器宽度自适应，见 renderSvg）
    W: 900, H: 300,      // 当前画布尺寸（像素）
    tick: 0,             // 当前回放时刻（仿真刻，**整数**；渲染与文案都用它）
    tickF: 0,            // 同一时刻的**小数**版本（播放累加器，见 setTick 的注释）
    speed: 4,            // 页内速度下拉的默认档，单位：刻/秒（推进由总线按 tickSeconds 换算）
    sel: null,           // 当前选中乘客 id
    // 图层开关：对应界面上的 6 个复选框
    toggles: { zones: true, walls: true, targets: false, trail: false, queuedOnly: false, labels: false },
    PAD_L: 40, PAD_T: 18, PAD_B: 26, PAD_R: 12   // SVG 内边距（左留给轴注，下留给轴注）
  };

  /**
   * 「宏观 → 微观交接参数只生效一次」的标记（§6 / §19.2 修正 7）。
   *
   * 为什么不写 app.handoff.__used：
   *   app.handoff 是交接卡（renderHandoff）与 ⑲ 方案对比都在读的公开结构，
   *   往里塞 __used 会污染它（而且「回到宏观」还要靠它回退）。所以用模块级变量，
   *   它随本视图单例存在，不跨页面、不写回 bus。
   * 语义：交接参数用于定位回放起点**只允许生效一次**；之后用户自己拖到哪里就是哪里，
   *   否则每次切回 ② 都会被钉死在下钻时刻。
   */
  var HD_USED = false;

  // 乘客状态 14 态与门洞 3 态统一取色（原 viewPassenger.js 里有一份完全相同的副本，已合并到色板）
  // 状态码语义见引擎 PassengerStatus：0 未入池 / 1 入池 / 2 走向车门 / 3 候车 / 4 上车中 /
  // 5 在车 / 6 下车 / 7 走向出口 / 8 离站等待 / 9 已离站 / 10 弃乘 / 11 换乘 / 12 特殊 / 13 其他
  var STATUS_COLOR = RSChart.PALETTE.pax;
  var DOOR_COLOR = RSChart.PALETTE.door;
  var DOOR_NAME = RSChart.PALETTE.doorName;

  /* ------------------------------------------------------------ 解码 */
  /**
   * 把引擎导出的乘客数组解码成"每刻绝对坐标"的紧凑结构。
   * @param {Object} tr 轨迹 JSON
   * @returns {Object[]} 解码后的乘客数组（与 tr.passengers 同序）
   *
   * 关键点：引擎的 p.pos 是**增量编码**——每两个数字是一个位移分量，
   * 累积相加（第三次采样 = 前两次位移之和）才能还原绝对坐标。
   * 这里只解码一次并缓存为 Int16Array（xs/ys），于是每帧渲染都只是数组下标访问，
   * 不会在动画过程中反复做累加（这是回放流畅的关键）。
   * 顺带把 st（状态变化序列）拆成两个平行数组 stT/stC，便于二分查找。
   */
  function decode(tr) {
    var step = tr.meta.step || 1;
    var list = [];
    for (var i = 0; i < tr.passengers.length; i++) {
      var p = tr.passengers[i];
      var n = (p.pos.length / 2) | 0;             // 采样点数（增量对半）
      var xs = new Int16Array(n), ys = new Int16Array(n);
      var x = 0, y = 0;
      for (var k = 0; k < n; k++) {
        if (k === 0) { x = p.pos[0]; y = p.pos[1]; }     // 第一个点是绝对坐标
        else { x += p.pos[2 * k]; y += p.pos[2 * k + 1]; }  // 之后逐点累加位移
        xs[k] = x; ys[k] = y;
      }
      // 状态变化序列 → 平行数组（时间 + 状态码），供 statusAt 二分
      var stT = [], stC = [];
      for (var s = 0; s < p.st.length; s++) { stT.push(p.st[s][0]); stC.push(p.st[s][1]); }
      list.push({
        id: p.id, tt: p.tt, slot: p.slot, ss: p.ss, ds: p.ds, mw: p.mw,
        r: p.r, v0: p.v0, t0: p.t0, t1: p.t1, s0: p.s0, step: step,
        xs: xs, ys: ys, n: n, stT: stT, stC: stC, trail: []   // trail：拖尾点（仅选中者使用）
      });
    }
    return list;
  }

  /**
   * 查询某乘客在时刻 T 的状态码。
   * @param {Object} p 解码后的乘客
   * @param {number} T 仿真刻
   * @returns {number} 状态码（0..13）；无记录时返回 0
   * 用二分查找「最后一个 stT <= T 的项」：状态序列是单调递增的，二分比顺序扫描快得多
   * （一个乘客可能经历十几段状态，而每帧要查几百人）。
   */
  function statusAt(p, T) {
    var lo = 0, hi = p.stT.length - 1, res = 0;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;                    // >> 1 等价于 /2 取整，避免浮点
      if (p.stT[mid] <= T) { res = p.stC[mid]; lo = mid + 1; } else { hi = mid - 1; }
    }
    return p.stT.length ? res : 0;
  }

  /**
   * 把时刻 T 换算成坐标数组下标（采样格吸附）。
   * @param {Object} p 解码后的乘客
   * @param {number} T 仿真刻
   * @returns {number|null} 下标；超出该乘客采样范围时返回 null（表示此刻不在画面上）
   * 吸附公式：k = floor((T - s0) / step)。这里**不做插值**（保真原则）。
   */
  function sampleAt(p, T) {
    var k = Math.floor((T - p.s0) / p.step);
    if (k < 0 || k >= p.n) return null;
    return k;
  }

  /**
   * 查询时刻 T 的门洞三态（左/上行侧、右/下行侧各一个状态）。
   * @param {number} T 仿真刻
   * @returns {number[]} [左侧状态, 右侧状态]，取值 0 封堵 / 1 处理下车 / 2 处理上车
   * 实现：顺序扫描变化点数组（变化点通常只有几十个，顺序扫足够快），
   *       并且遇到第一个未来时刻就 break（数组按时间升序）。
   */
  function doorStateAt(T) {
    var dr = M.tr.doorRuns;
    var L = 0, R = 0;
    for (var i = 0; i < dr.tick.length; i++) {
      if (dr.tick[i] <= T) { L = dr.left[i]; R = dr.right[i]; } else break;
    }
    return [L, R];
  }

  /**
   * 查询时刻 T 的四类人数计数。
   * @param {number} T 仿真刻
   * @returns {{pool:number, walking:number, queued:number, leaving:number}}
   * 注意：counts 数组是按「刻 - startTick」直接索引的（采样间隔恒为 1 刻），
   *       所以这里不需要二分，直接做下标换算 + 越界保护。
   */
  function countsAt(T) {
    var c = M.tr.counts, i = T - M.tr.meta.startTick;
    /** 越界安全的取值：i 不在数组范围内时返回 0 */
    function g(a) { return (i >= 0 && i < a.length) ? a[i] : 0; }
    return { pool: g(c.pool), walking: g(c.walking), queued: g(c.queued), leaving: g(c.leaving) };
  }

  // 当前时刻站台乘客的状态构成（按状态码计数）
  /**
   * 统计时刻 T「在站」乘客的状态分布。
   * @param {number} T 仿真刻
   * @returns {Object<number, number>} 状态码 → 人数（只含人数 >0 的状态）
   * 与 countsAt 的区别：这是**前端现场统计**（逐乘客判定 t0<=T<=t1 并查状态），
   * 用于侧栏"在站乘客状态构成"表；而 countsAt 读的是引擎导出的权威计数。
   */
  function statusBreakdown(T) {
    var out = {};
    for (var i = 0; i < M.pax.length; i++) {
      var p = M.pax[i];
      if (T < p.t0 || T > p.t1) continue;        // 该时刻尚未出现 / 已消失
      var st = statusAt(p, T);
      out[st] = (out[st] || 0) + 1;
    }
    return out;
  }

  /* ------------------------------------------------- 坐标换算（旋转 90°）
     屏幕 X ← 平台 y（站台长度方向 45m）
     屏幕 Y ← 平台 x（站台宽度方向 12m）
     因此 顶部 = 上行侧车门走廊、底部 = 下行侧车门走廊、左端 = 站台上端厅 */
  /**
   * 把引擎的矩形（厘米，[x0,y0,x1,y1]）换算成 SVG 矩形（像素）。
   * @param {number[]} r [x0,y0,x1,y1]，单位为厘米，x 为站台宽度方向、y 为长度方向
   * @returns {{x:number,y:number,w:number,h:number}}
   * 注意旋转：屏幕 x 用 r[1]（平台 y），屏幕 y 用 r[0]（平台 x）；
   *           宽用 (r[3]-r[1])（y 方向长度），高用 (r[2]-r[0])（x 方向宽度）。
   */
  function rectPx(r) {
    // r = [x0,y0,x1,y1]（厘米）→ {x,y,w,h}（像素）
    var m = M.tr.map, k = M.pxPerM;
    var x = M.PAD_L + (r[1] / 100) * k;          // 厘米 → 米 → 像素
    var y = M.PAD_T + (r[0] / 100) * k;
    return { x: x, y: y, w: ((r[3] - r[1]) / 100) * k, h: ((r[2] - r[0]) / 100) * k };
  }
  /**
   * 把引擎的点（厘米 xcm 沿站台宽度、ycm 沿站台长度）换算成 SVG 点（像素）。
   * @returns {{x:number,y:number}}（同样应用 90° 旋转）
   */
  function ptPx(xcm, ycm) {
    var k = M.pxPerM;
    return { x: M.PAD_L + (ycm / 100) * k, y: M.PAD_T + (xcm / 100) * k };
  }
  /**
   * 把墙段（引擎用 [x1,y1,x2,y2] 厘米表示）换算成 SVG 直线端点。
   * @returns {{x1:number,y1:number,x2:number,y2:number}}
   */
  function wallPx(seg) {
    var a = ptPx(seg[0], seg[1]), b = ptPx(seg[2], seg[3]);
    return { x1: a.x, y1: a.y, x2: b.x, y2: b.y };
  }

  /* ------------------------------------------------------------ 渲染 */
  /**
   * 生成整幅站台 SVG（含地图、门洞、区域、墙段、目标点、判达线与全部可见乘客）。
   * @returns {string} <svg> 字符串，调用方直接 innerHTML
   *
   * 绘制顺序（后画的盖住先画的，因此顺序是有意安排的）：
   *   背景 → 可通行域 → 进出站厅 → 22 区域 → 门洞槽位（按当前三态着色）
   *   → 墙段（按当前三态切换 open/closed 两套）→ 目标点 → 上车判达线 → 乘客 → 轴注
   * 比例尺 pxPerM 每次渲染都重算：跟随容器宽度自适应，并夹在 3~24 之间
   *   （下限 3 保证 45m 仍可辨认；上限 24 避免单站画得过大把侧栏挤没）。
   */
  function renderSvg() {
    var tr = M.tr;
    if (!tr) return '<div class="empty">无轨迹数据</div>';
    var m = tr.map;
    var lenM = m.length / 100, widM = m.width / 100;      // 站台长/宽（米）
    // 用所在视图面板的宽度作可用宽度（减去一点内边距），保证放大后不出现横向滚动
    var avail = (document.querySelector('#view-platform') || {}).clientWidth || 900;
    avail = Math.max(320, avail - 26);
    M.pxPerM = Math.max(3, Math.min(24, (avail - M.PAD_L - M.PAD_R) / lenM));
    M.W = M.PAD_L + lenM * M.pxPerM + M.PAD_R;
    M.H = M.PAD_T + widM * M.pxPerM + M.PAD_B;

    var T = M.tick;
    var s = '<svg class="pf-svg" width="' + M.W.toFixed(0) + '" height="' + M.H.toFixed(0) +
            '" viewBox="0 0 ' + M.W.toFixed(0) + ' ' + M.H.toFixed(0) + '">';

    // 背景
    s += '<rect x="0" y="0" width="' + M.W + '" height="' + M.H + '" fill="#fbfaf6"/>';

    // 1) 可通行域（走廊 + 核心区）
    // 每项第三元素是配色：上/下行走廊浅蓝、核心区更浅的蓝
    [[m.upStrip, '#eef3fa'], [m.downStrip, '#eef3fa'], [m.core, '#f5f8fc']].forEach(function (rr) {
      var q = rectPx(rr[0]);   // 【顺带修掉的既有缺陷】原为 rectPx(rr)，把"配色字符串"当坐标算 → NaN，三条底图根本没画出来
      s += '<rect x="' + q.x.toFixed(1) + '" y="' + q.y.toFixed(1) + '" width="' + q.w.toFixed(1) +
           '" height="' + q.h.toFixed(1) + '" fill="' + rr[1] + '" stroke="#c9d6e8"/>';
    });
    // 两端进出站厅（绿色，标注文字贴在矩形下沿内侧）
    [[m.exitTop, '上端进出站厅'], [m.exitBottom, '下端进出站厅']].forEach(function (rr) {
      var q = rectPx(rr[0]);
      s += '<rect x="' + q.x.toFixed(1) + '" y="' + q.y.toFixed(1) + '" width="' + q.w.toFixed(1) +
           '" height="' + q.h.toFixed(1) + '" fill="#e6f2e0" stroke="#9ac48c"/>';
      s += '<text x="' + (q.x + q.w / 2).toFixed(1) + '" y="' + (q.y + q.h - 4).toFixed(1) +
           '" text-anchor="middle" font-size="9" fill="#4d7040">' + rr[1] + '</text>';
    });

    // 2) 区域（22 个）——按 kind 区分配色：2 候车区(黄) / 1 出入口(绿) / 其它(淡蓝)
    if (M.toggles.zones) {
      m.zones.forEach(function (z) {
        var q = rectPx(z.area);
        var col = z.kind === 2 ? '#fff2cc' : (z.kind === 1 ? '#e6f2e0' : '#f0f4fb');
        s += '<rect x="' + q.x.toFixed(1) + '" y="' + q.y.toFixed(1) + '" width="' + q.w.toFixed(1) +
             '" height="' + q.h.toFixed(1) + '" fill="' + col + '" fill-opacity="0.5" stroke="#d8d2c4" stroke-dasharray="2,2"/>';
      });
    }

    // 3) 门洞槽位：按当前三态着色
    // side 0 = 上/左（上行侧）、side 1 = 下/右（下行侧）；每侧 8 个槽位对应 8 个车门
    var ds = doorStateAt(T);
    for (var side = 0; side < 2; side++) {
      var slots = side === 0 ? m.upSlots : m.downSlots;
      for (var k = 0; k < slots.length; k++) {
        var q = rectPx(slots[k]);
        s += '<rect x="' + q.x.toFixed(1) + '" y="' + q.y.toFixed(1) + '" width="' + q.w.toFixed(1) +
             '" height="' + q.h.toFixed(1) + '" fill="' + DOOR_COLOR[ds[side]] + '" fill-opacity="0.55" stroke="#555"/>';
      }
    }

    // 4) 墙段（当前门洞状态下）
    // ends = 两端封堵墙（始终画）；side0/side1 各含 open（门开时的墙，绿虚线）与
    // closed（门关时的墙，黑实线）两套，按 ds[sd] 是否为 0 选择其中一套。
    if (M.toggles.walls) {
      var ends = m.walls.ends || [];
      ends.forEach(function (seg) {
        var w = wallPx(seg);
        s += '<line x1="' + w.x1.toFixed(1) + '" y1="' + w.y1.toFixed(1) + '" x2="' + w.x2.toFixed(1) +
             '" y2="' + w.y2.toFixed(1) + '" stroke="#333" stroke-width="1.6"/>';
      });
      for (var sd = 0; sd < 2; sd++) {
        var set = (sd === 0 ? m.walls.side0 : m.walls.side1);
        var open = ds[sd] !== 0;                       // 非 0 = 门洞开启
        var arr = open ? (set.open || []) : (set.closed || []);
        arr.forEach(function (seg) {
          var w = wallPx(seg);
          s += '<line x1="' + w.x1.toFixed(1) + '" y1="' + w.y1.toFixed(1) + '" x2="' + w.x2.toFixed(1) +
               '" y2="' + w.y2.toFixed(1) + '" stroke="' + (open ? '#2f9e44' : '#333') + '" stroke-width="' +
               (open ? 1.4 : 1.8) + '"' + (open ? ' stroke-dasharray="4,2"' : '') + '/>';
        });
      }
    }

    // 5) 目标点（可开关）——"点"是引擎里乘客被吸引的目标/入池点，用于核对社会力目标设定
    if (M.toggles.targets) {
      /** 画一个目标点；lbl 只在"目标点标注"开关打开时显示 */
      function dot(p, col, lbl) {
        var q = ptPx(p[0], p[1]);
        s += '<circle cx="' + q.x.toFixed(1) + '" cy="' + q.y.toFixed(1) + '" r="2.2" fill="' + col + '"/>';
        if (lbl && M.toggles.labels) {
          s += '<text x="' + (q.x + 3).toFixed(1) + '" y="' + (q.y + 3).toFixed(1) + '" font-size="7" fill="' + col + '">' + lbl + '</text>';
        }
      }
      // 配色语义：上行候车目标(深蓝) / 下行候车目标(紫) / 出站目标(绿) / 入池点(红)
      (m.boardTargetsUp || []).forEach(function (p, i) { dot(p, '#0a246a', 'U' + i); });
      (m.boardTargetsDown || []).forEach(function (p, i) { dot(p, '#6a1b9a', 'D' + i); });
      (m.exitTargetsTop || []).forEach(function (p) { dot(p, '#0a8f2a'); });
      (m.exitTargetsBottom || []).forEach(function (p) { dot(p, '#0a8f2a'); });
      (m.entrancesTop || []).forEach(function (p) { dot(p, '#c02a2a'); });
      (m.entrancesBottom || []).forEach(function (p) { dot(p, '#c02a2a'); });
    }

    // 6) 上车判达线（左 x=0.55 / 右 x=11.45）
    // 引擎规定：乘客 x 越过该线才算"到达车门"；在图上画出便于核对状态切换位置
    var arriveX = m.doorTrainArriveX;
    [arriveX, m.width - arriveX].forEach(function (xcm) {
      var a = ptPx(xcm, 0), b = ptPx(xcm, m.length);
      s += '<line x1="' + a.x.toFixed(1) + '" y1="' + a.y.toFixed(1) + '" x2="' + b.x.toFixed(1) +
           '" y2="' + b.y.toFixed(1) + '" stroke="#c02a2a" stroke-width="0.8" stroke-dasharray="6,4" opacity="0.7"/>';
    });

    // 7) 乘客
    // counts 只在渲染过程中统计（用于侧栏与"只看上车相关"过滤），不写回 M
    var counts = { byStatus: {}, visible: 0 };
    for (var i = 0; i < M.pax.length; i++) {
      var p = M.pax[i];
      if (T < p.t0 || T > p.t1) continue;             // 该时刻尚未出现 / 已消失
      var k2 = sampleAt(p, T);
      if (k2 === null) continue;                      // 无该采样点
      var st = statusAt(p, T);
      counts.byStatus[st] = (counts.byStatus[st] || 0) + 1;
      // "只看上车相关"：保留候车(3)/上车中(4)/以及目标为上车的乘客（tt===0）
      if (M.toggles.queuedOnly && !(st === 3 || st === 4 || p.tt === 0)) continue;
      counts.visible++;

      // 拖尾（只对选中乘客生成，见 updateTrail —— 否则几百条拖尾会糊满画布）
      if (M.toggles.trail && p.trail.length > 1) {
        var dpath = '';
        for (var t2 = 0; t2 < p.trail.length; t2++) {
          var q2 = ptPx(p.trail[t2][0], p.trail[t2][1]);
          dpath += (t2 ? ' L' : 'M') + q2.x.toFixed(1) + ',' + q2.y.toFixed(1);
        }
        s += '<path d="' + dpath + '" fill="none" stroke="' + (STATUS_COLOR[st] || '#888') + '" stroke-width="0.7" opacity="0.5"/>';
      }

      // 乘客本体：半径按引擎给的 r（厘米）换算。
      // 视觉修正：原来 1.8px 的下限 + 真实半径（25cm ≈ 0.75px）导致画布上几乎看不见人，
      // 一行代码的可读性代价换来的是"这是不是一个真在跑的行人仿真"的第一印象，
      // 因此把下限提到 3.1px 并整体放大 1.5 倍（半径仍严格 ∝ 引擎给的 r，不改数据）。
      var q = ptPx(p.xs[k2], p.ys[k2]);
      var r = Math.max(3.1, (p.r / 100) * M.pxPerM * 1.5);
      var isSel = (M.sel === p.id);
      // data-pax 供下方点击选中使用；选中者加黑描边 + 提高不透明度
      s += '<circle cx="' + q.x.toFixed(1) + '" cy="' + q.y.toFixed(1) + '" r="' + r.toFixed(1) +
           '" fill="' + (STATUS_COLOR[st] || '#888') + '" fill-opacity="' + (isSel ? 1 : 0.82) + '"' +
           (isSel ? ' stroke="#000" stroke-width="1.4"' : ' stroke="#fff" stroke-width="0.4"') +
           ' data-pax="' + p.id + '" style="cursor:pointer"/>';
    }

    // 轴注
    s += '<text x="4" y="10" font-size="9" fill="#666">↑ 上行侧走廊 x=0</text>';
    s += '<text x="4" y="' + (M.H - 6).toFixed(0) + '" font-size="9" fill="#666">↓ 下行侧走廊 x=12m</text>';
    s += '<text x="' + (M.PAD_L + 2) + '" y="' + (M.H - 6).toFixed(0) + '" font-size="9" fill="#666">左端 = 站台上端厅（y=0）</text>';
    s += '<text x="' + (M.W - 150).toFixed(0) + '" y="' + (M.H - 6).toFixed(0) + '" font-size="9" fill="#666">右端 = 下端厅（y=45m）</text>';
    s += '</svg>';
    return s;
  }

  /* ---------------------------------------------------------- 侧栏卡片 */
  /**
   * 生成右侧信息栏的全部卡片：时刻/窗口、在场人数构成、门洞三态、
   * 在站乘客状态构成、各车门负载、选中乘客详情。
   * @returns {string} HTML 片段（无轨迹时返回空串）
   * 数据来源混合：门洞三态与四类计数读引擎字段（权威），
   *               状态构成与车门负载是前端按同一口径现场聚合（因引擎未随轨迹导出 DoorLoad）。
   */
  function renderSide() {
    var tr = M.tr;
    if (!tr) return '';
    var T = M.tick, ds = doorStateAt(T), c = countsAt(T);
    var names = tr.statusNames || {};
    var h = '';
    // 卡片 1：当前时刻与导出窗口（让使用者知道时间轴的边界与采样步长）
    h += '<div class="pf-doorcard"><b>当前时刻 T = ' + RSUtil.hms(T) + '</b>' +
         '<div>窗口 ' + tr.meta.startTick + ' … ' + tr.meta.endTick + '（step=' + tr.meta.step + '）</div></div>';
    // 卡片 2：在场人数分解（读引擎 counts，权威值）+ 相对安全容量的余量/超容
    // 容量口径见 capacityOf()：优先引擎设置，其次下钻参数，最后界面默认 270 人。
    var capInfo = capacityOf(M.app);
    var overN = Math.max(0, c.pool - capInfo.cap);
    h += '<div class="pf-doorcard"><b>在场人数 ' + c.pool + '</b>' +
         '<div>走向车门 ' + c.walking + ' · 候车 ' + c.queued + ' · 离站 ' + c.leaving + '</div>' +
         '<div>安全容量 ' + capInfo.cap + ' 人（' + (capInfo.src === 'engine' ? '引擎设置' : '界面口径') + '）' +
         (overN > 0 ? ' · <b style="color:#d92d20">超容 ' + overN + ' 人</b>' : ' · 余量 ' + (capInfo.cap - c.pool) + ' 人') +
         '</div></div>';
    // 卡片 3：门洞三态（左=上行侧、右=下行侧）
    h += '<div class="pf-doorcard"><b>门洞三态</b>' +
         '<div>左(上行)：<span style="color:' + DOOR_COLOR[ds[0]] + ';font-weight:bold">' + DOOR_NAME[ds[0]] + '</span></div>' +
         '<div>右(下行)：<span style="color:' + DOOR_COLOR[ds[1]] + ';font-weight:bold">' + DOOR_NAME[ds[1]] + '</span></div></div>';

    // 状态构成
    // 按人数降序排列，让"当前主要状态"排在前面（一眼看出站台在发生什么）
    var byStatus = statusBreakdown(T);
    h += '<div class="pf-doorcard"><b>在站乘客状态构成</b><table class="tbl" style="width:100%">';
    var keys = Object.keys(byStatus).sort(function (a, b) { return byStatus[b] - byStatus[a]; });
    if (!keys.length) h += '<tr><td class="l">（本时刻站台无乘客）</td></tr>';
    keys.forEach(function (k) {
      // 色块 + 引擎给出的状态中文名（statusNames），缺失时退化为"状态N"
      h += '<tr><td class="l"><span style="display:inline-block;width:9px;height:9px;background:' +
           (STATUS_COLOR[k] || '#888') + ';margin-right:4px"></span>' + RSUtil.esc(names[k] || ('状态' + k)) +
           '</td><td>' + byStatus[k] + '</td></tr>';
    });
    h += '</table></div>';

    // 车门负载（由槽位聚合 —— 引擎的 DoorLoad 未随轨迹导出，此处按 slot 统计，口径与引擎门选择一致）
    // 计入的状态：6/13 下车相关、7 走向出口、8 离站等待 —— 即"将要从该门离开的乘客"
    var up = [0, 0, 0, 0, 0, 0, 0, 0], dn = [0, 0, 0, 0, 0, 0, 0, 0];
    for (var i = 0; i < M.pax.length; i++) {
      var p = M.pax[i];
      if (T < p.t0 || T > p.t1) continue;
      if (p.slot === null || p.slot === undefined || p.slot < 0) continue;   // 未分配槽位的不计
      var st = statusAt(p, T);
      if (st === 6 || st === 13 || st === 7 || st === 8) {
        // 槽位 0..7 = 左侧 8 个门；8..15 = 右侧 8 个门
        var sd = p.slot >= 8 ? 1 : 0, kk = p.slot % 8;
        (sd === 0 ? up : dn)[kk]++;
      }
    }
    h += '<div class="pf-doorcard"><b>各车门当前离站负载（按槽位聚合）</b><table class="tbl" style="width:100%">' +
         '<thead><tr><th>门序</th><th>车厢</th><th>左/上行</th><th>右/下行</th></tr></thead><tbody>';
    for (var k3 = 0; k3 < 8; k3++) {
      // 门序 → 车厢：每节车厢 2 个门，故 floor(门序/2)
      h += '<tr><td class="c">' + k3 + '</td><td class="c">' + Math.floor(k3 / 2) + '</td><td>' + up[k3] + '</td><td>' + dn[k3] + '</td></tr>';
    }
    h += '</tbody></table><div class="ana-note">按门槽位聚合</div></div>';

    // 选中乘客详情（点击画布上的乘客点后出现）
    if (M.sel) {
      var sp = null;
      for (var j = 0; j < M.pax.length; j++) if (M.pax[j].id === M.sel) { sp = M.pax[j]; break; }
      if (sp) {
        var st2 = statusAt(sp, T);
        h += '<div class="pf-doorcard"><b>选中乘客 #' + sp.id + '</b>' +
             '<div class="kv"><div class="k">状态</div><div class="v">' + RSUtil.esc(names[st2] || st2) + '</div>' +
             '<div class="k">起 → 终</div><div class="v">站' + sp.ss + ' → 站' + sp.ds + '</div>' +
             '<div class="k">目标类型</div><div class="v">' + (sp.tt === 1 ? '出站/离站' : '候车/上车') + '</div>' +
             // 槽位 <0 表示尚未分配车门；>=8 为右侧（下行），否则左侧（上行）
             '<div class="k">门洞槽位</div><div class="v">' + (sp.slot < 0 ? '未分配' : ('侧' + (sp.slot >= 8 ? '右' : '左') + ' 门' + (sp.slot % 8))) + '</div>' +
             // 引擎内部用厘米，这里换算成米显示（半径 / 期望速率）
             '<div class="k">半径 / 期望速率</div><div class="v">' + (sp.r / 100).toFixed(2) + ' m / ' + (sp.v0 / 100).toFixed(2) + ' m/s</div>' +
             '<div class="k">出现区间</div><div class="v">' + sp.t0 + ' … ' + sp.t1 + '</div>' +
             '<div class="k">最大等待容忍</div><div class="v">' + RSUtil.num(sp.mw) + ' s</div>' +
             '</div></div>';
      }
    }
    return h;
  }

  /* ------------------------------------------------------------ 曲线 */
  /**
   * 生成底部「逐刻人数曲线」：四条曲线 + 门洞开放底纹 + 门洞变化点标记 + 当前游标。
   * @returns {string} RSChart.line 的 HTML 片段
   *
   * 底纹区间在这里现场计算：把「任一侧门洞非封堵」的连续刻段合并成区间数组，
   * 这样图上能直接看出"列车停站窗口"与人数波动的对应关系。
   */
  function renderChart() {
    var tr = M.tr;
    if (!tr) return '';
    var cnt = tr.counts, start = tr.meta.startTick, step = 1;    // counts 采样间隔恒为 1 刻
    var ticks = [];
    for (var i = 0; i < cnt.pool.length; i++) ticks.push(start + i * step);
    // 门洞开放区间（任一侧非封堵）
    var bands = [];
    var curOpen = false, bStart = 0;
    for (var k = 0; k < ticks.length; k++) {
      var ds = doorStateAt(ticks[k]);
      var open = (ds[0] !== 0 || ds[1] !== 0);
      // 状态跃迁时收/开区间；注意用 ticks[k-1] 作为结束刻（区间是闭区间语义）
      if (open && !curOpen) { curOpen = true; bStart = ticks[k]; }
      else if (!open && curOpen) { curOpen = false; bands.push([bStart, ticks[k - 1] || bStart]); }
    }
    if (curOpen) bands.push([bStart, ticks[ticks.length - 1]]);   // 收尾：末尾仍在开放
    var W = Math.max(420, ((document.querySelector('#view-platform') || {}).clientWidth || 900) - 40);
    return RSChart.line({
      ticks: ticks, width: W, height: 180,
      // 四条曲线共用同一 y 轴（人数），颜色与色板语义一致：在场深蓝/走向车门蓝/候车青/离站等待橙
      series: [
        { name: '在场', color: '#0a246a', values: cnt.pool },
        { name: '走向车门', color: '#1f6fd0', values: cnt.walking },
        { name: '候车', color: '#12a5a5', values: cnt.queued },
        { name: '离站等待', color: '#d97b1f', values: cnt.leaving }
      ],
      bands: bands,
      markers: tr.doorRuns.tick,     // 金色虚线：门洞状态变化点
      cursor: M.tick,                // 绿色游标：当前回放时刻
      yLabel: '人数'
    });
  }

  /* ------------------------------------------------------------ 交互 */
  /**
   * 设置当前回放时刻并重绘。
   * @param {number} T 目标时刻（可为小数，内部四舍五入并夹到导出窗口内）
   * @returns {void}
   * 这是播放器的唯一"写时间"入口：滑动条、步进按钮、门洞跳转、曲线点击、rAF 循环都走它。
   */
  function setTick(T) {
    if (!M.tr) return;
    // 【为什么必须留住小数：这是本项目实测踩到的真缺陷】
    // 播放循环每帧做 tick += dt × speed。若这里先 Math.round 再把整数写回 M.tick，
    // 下一帧就会**从整数起算**，dt×speed < 0.5 的那些慢速档等于每帧加 0 再取整回原值 ——
    // 结果就是"看起来在播、画面永远不动"（实测：只有 40 刻/秒能走，0.5/1/2/4/8/16 全卡死，
    // 而默认档恰好是 4，所以一打开就是卡的）。
    // 因此这里保留小数到 M.tickF，整数刻 M.tick 只用于渲染。
    T = RSUtil.clamp(T, M.tr.meta.startTick, M.tr.meta.endTick);
    M.tickF = T;
    var it = Math.round(T);
    // 整数刻没变 → 不重绘（慢速档下避免每帧重建整块 SVG）。
    // 但**仍要 sync()**：否则拖动滑块到同一整数刻附近时总线缓存会落后。
    if (it === M.tick) { if (window.RSPlay) RSPlay.sync(); return; }
    M.tick = it;
    updateTrail();      // 先更新拖尾（依赖 tick），再重绘
    paint();
    // 视图内部有 11 处会直接改时间（拖滑块 / 点曲线 / 跳峰值 / load 定位 / 门洞跳转…），
    // 与其逐处改调 RSPlay.seek，不如在**唯一的时间 setter 末尾**把总线缓存追平（§19.2 修正 2）。
    // sync() 内部受 S.silent 保护，所以总线 seek 进来的这一趟不会递归（§19.3 硬约束 2）。
    if (window.RSPlay) RSPlay.sync();
  }

  /**
   * 维护"选中乘客的拖尾"点序列（最多 60 点，先进先出）。
   * @returns {void}
   * 只在 ① 拖尾开关打开 且 ② 已选中某乘客 时才累积；
   * 其余情况清空所有拖尾（避免画布上出现几百条无意义的轨迹）。
   */
  function updateTrail() {
    if (!M.toggles.trail) return;
    for (var i = 0; i < M.pax.length; i++) {
      var p = M.pax[i];
      if (M.sel && p.id !== M.sel) { if (p.trail.length) p.trail = []; continue; }   // 非选中者清空
      if (!M.sel) { if (p.trail.length) p.trail = []; continue; }                    // 无选中时清空
      var k = sampleAt(p, M.tick);
      if (k === null) continue;
      p.trail.push([p.xs[k], p.ys[k]]);
      if (p.trail.length > 60) p.trail.shift();      // 只保留最近 60 个采样点
    }
  }

  /**
   * 重绘全部动态区域：画布 SVG、右侧卡片、时刻标签、滑动条、底部曲线，
   * 并重新绑定画布上乘客点的点击（因为 innerHTML 会丢掉监听）。
   * @returns {void}
   */
  function paint() {
    var host = document.getElementById('rs-pf-canvas');
    if (!host || !M.tr) return;
    host.innerHTML = renderSvg();
    var side = document.getElementById('rs-pf-side');
    if (side) side.innerHTML = renderSide();
    var lab = document.getElementById('rs-pf-tick');
    if (lab) lab.textContent = 'T = ' + M.tick + ' / ' + M.tr.meta.endTick;
    var rng = document.getElementById('rs-pf-range');
    // 正在拖动滑动条时不要回写 value，否则会和用户的手指打架（拖不动）
    if (rng && document.activeElement !== rng) rng.value = String(M.tick);
    var ch = document.getElementById('rs-pf-chart');
    if (ch) ch.innerHTML = renderChart();
    // 点击乘客
    RSUtil.$$('circle[data-pax]', host).forEach(function (c) {
      c.addEventListener('click', function () {
        M.sel = Number(c.getAttribute('data-pax'));
        M.toggles.trail = true;                     // 选中后自动打开拖尾（这是用户最想要的效果）
        var t = document.getElementById('rs-pf-trail');
        if (t) t.checked = true;                    // 同步复选框状态，避免 UI 与内部状态不一致
        var p = null;
        for (var i = 0; i < M.pax.length; i++) if (M.pax[i].id === M.sel) { p = M.pax[i]; break; }
        if (p) { p.trail = []; }                    // 清掉旧拖尾，从当前时刻重新画
        paint();
      });
    });
  }

  /* ------------------------------------------------- 回放总线（RSPlay）适配器
     【本轮改造：本视图不再持有 rAF，也不再自己算时间】
       原来这里的 loop(ts) 每帧 tick += dt×speed，是全前端四个时钟之一（不变量 I1 要删掉）。
       现在播放/暂停/单步/首末全部交给 playback.js 的 RSPlay：
         · 页内 5 个按钮 id 全部保留（决策 14），onclick 只留一行"调总线"；
         · 视图自己的时间 setter（setTick）末尾调 RSPlay.sync()，总线据此维护读数；
         · attachPlay() 把本视图的 8 个 adapter 成员注册给总线（§19.1）。
       这样做的收益：切视图时刻连续（I4）、拖滑块不会和 rAF 打架、慢速档不再被取整抹平（I2）。
     ------------------------------------------------------------------------ */

  /**
   * 播放 / 暂停（薄代理）。
   * @param {boolean} [force] 省略时切换；true 强制播、false 强制停
   * @returns {void}
   * 按钮文案由总线统一写回（HUD 与页内同一份状态，避免"双份状态" R2）。
   */
  function togglePlay(force) {
    if (!M.tr || !window.RSPlay) return;
    if (force === undefined) RSPlay.toggle();
    else if (force) RSPlay.play();
    else RSPlay.pause();
  }

  /**
   * 单步前进/后退一格（薄代理）。
   * @param {number} d -1 上一刻 / +1 下一刻
   * @returns {void}
   * 档位（采样步 / 1 仿真秒 / 事件点）由 HUD 的「步长」下拉决定，
   * 具体走到哪一格由 adapter.step() 里的 RSPlay.gridNext() 算（§7：必须对齐采样格）。
   */
  function stepTick(d) {
    if (!window.RSPlay) return;
    RSPlay.step(d);
  }

  /**
   * 页内速度下拉 → 总线速度（仿真秒 / 真实秒）。
   * @returns {number} 换算后的速度
   *
   * §10.4 的单位换算：页内下拉的单位是"刻/秒"，总线要的是"仿真秒/真实秒"。
   * 二者**不能写死 1**：meta.tickSeconds 参与换算（本数据集恰好是 1，但换引擎/换导出
   * 参数就会变）。option 的 value 也不能改 —— probe 直接拿 value 算等待时间。
   */
  function playSpeedValue() {
    var spd = document.getElementById('rs-pf-speed');
    var v = spd ? Number(spd.value) : M.speed;
    if (!isFinite(v) || v <= 0) v = M.speed || 1;
    var per = (M.tr && M.tr.meta && Number(M.tr.meta.tickSeconds)) || 1;
    return v * per;
  }

  /**
   * 把本视图注册为回放总线的当前 adapter（幂等：同 key 重复注册 = 覆盖）。
   * 调用时机：onShow / 数据加载完成 / render（重载数据集后靠 reset→attachPlay 重新接上，
   * 否则用户跑完引擎回到本页会发现控制台永远是灰的，见 §9 的"必须能重新 attach"）。
   * @returns {void}
   */
  function attachPlay() {
    if (!window.RSPlay) return;
    RSPlay.attach('platform', {
      // HUD 第二行：视图名 + 当前站（步长由 HUD 按档位自己补）
      label: '站台微观回放' + (M.tr ? (' · 站台 ' + M.tr.meta.stationID) : ''),
      ticks: true,                       // 支持「1 仿真秒」档（采样本身就是 1 刻）
      /** 窗口：各视图自报，总线不假设（§5.3 适配器参数表） */
      range: function () {
        return M.tr ? { t0: M.tr.meta.startTick, t1: M.tr.meta.endTick } : null;
      },
      /** 采样步 = meta.step（不是 1 刻写死）；事件点 = 门洞三态变化点 */
      steps: function () {
        var step = (M.tr && M.tr.meta && Number(M.tr.meta.step)) || 1;
        var ev = (M.tr && M.tr.doorRuns && M.tr.doorRuns.tick) || [];
        return { sample: step, event: ev };
      },
      /** 当前时刻（浮点，保留小数进度 —— I2） */
      get: function () { return M.tickF; },
      /** 唯一写时间入口：夹取 → 取整 → 重绘，全部由 setTick 完成 */
      seek: function (t) { setTick(t); },
      /** 视图自己算"下一步"：采样格吸附 / 事件点二分，都封在总线提供的纯函数里 */
      step: function (d) { setTick(RSPlay.gridNext(this, this.get(), d)); },
      /** 暂停时把累加器对齐到采样格（§10.3：只在暂停动作里发生，不重绘） */
      align: function () {
        if (!M.tr) return;
        var s = (M.tr.meta && Number(M.tr.meta.step)) || 1;
        setTick(Math.round(M.tickF / s) * s);
      }
    });
    RSPlay.setSpeed(playSpeedValue());
  }

  /**
   * 绑定外壳里全部控件的交互（播放/步进/首末/速度/滑动条/门洞跳转/图层开关）。
   * @returns {void}
   * 全部用 onclick/onchange 赋值（而非 addEventListener）：外壳只在首次构建时写一次，
   * 但 load() 每次加载新站台都会调用本函数重绑，用赋值方式天然不会重复绑定。
   */
  function bindControls() {
    // 播放器五键：首 / 上一刻 / 播放 / 下一刻 / 末 —— id 全部保留，只把 onclick 换成一行总线调用。
    // 「首/末」走 RSPlay.home()/end()：它们内部先暂停再定位，并负责刷新 HUD 读数。
    var play = document.getElementById('rs-pf-play');
    if (play) play.onclick = function () { togglePlay(); };
    var prev = document.getElementById('rs-pf-prev');
    if (prev) prev.onclick = function () { stepTick(-1); };
    var next = document.getElementById('rs-pf-next');
    if (next) next.onclick = function () { stepTick(1); };
    var home = document.getElementById('rs-pf-home');
    if (home) home.onclick = function () { if (window.RSPlay) RSPlay.home(); };
    var end = document.getElementById('rs-pf-end');
    if (end) end.onclick = function () { if (window.RSPlay) RSPlay.end(); };

    // 速度档：页内单位是"刻/秒"，总线要"仿真秒/真实秒"，换算见 playSpeedValue()（§10.4）
    var spd = document.getElementById('rs-pf-speed');
    if (spd) spd.onchange = function () {
      M.speed = Number(spd.value);
      if (window.RSPlay) RSPlay.setSpeed(playSpeedValue());
    };

    var rng = document.getElementById('rs-pf-range');
    if (rng) {
      // 范围随当前站台轨迹窗口变化（不同站台可能导出不同时间窗）
      rng.min = M.tr ? M.tr.meta.startTick : 0;
      rng.max = M.tr ? M.tr.meta.endTick : 100;
      // oninput（不是 onchange）：拖动过程中实时回放，手感更接近"时间轴"。
      // 拖动必须先暂停，否则总线下一帧立刻把游标拉回（§9 最后一行）。
      rng.oninput = function () { if (window.RSPlay) RSPlay.pause(); setTick(Number(rng.value)); };
    }

    // 门洞跳转：直接跳到下一个/上一个"门洞状态变化点"，便于研究上下车过程。
    // 它本质是"事件点档"的定点跳转，所以直接 setTick（会经 sync 把总线读数追平）。
    var jump = document.getElementById('rs-pf-jump');
    if (jump) jump.onclick = function () {
      if (window.RSPlay) RSPlay.pause();
      var dr = M.tr.doorRuns;
      // 跳到当前时刻之后的下一个门洞变化点
      for (var i = 0; i < dr.tick.length; i++) {
        if (dr.tick[i] > M.tick + 1) { setTick(dr.tick[i]); return; }   // +1 容差：跳过当前点本身
      }
      setTick(dr.tick.length ? dr.tick[dr.tick.length - 1] : M.tr.meta.startTick);  // 已无后续 → 停在最后一个
    };
    var jumpPrev = document.getElementById('rs-pf-jump-prev');
    if (jumpPrev) jumpPrev.onclick = function () {
      if (window.RSPlay) RSPlay.pause();
      var dr = M.tr.doorRuns;
      for (var i = dr.tick.length - 1; i >= 0; i--) {
        if (dr.tick[i] < M.tick - 1) { setTick(dr.tick[i]); return; }
      }
      setTick(dr.tick.length ? dr.tick[0] : M.tr.meta.startTick);       // 已无前驱 → 停在第一个
    };

    // 六个图层开关：id 后缀与 M.toggles 的键一一对应（rs-pf-<key>）
    ['zones', 'walls', 'targets', 'trail', 'queuedOnly', 'labels'].forEach(function (t) {
      var e = document.getElementById('rs-pf-' + t);
      if (e) e.onchange = function () { M.toggles[t] = e.checked; paint(); };
    });
  }

  /**
   * 构建视图外壳 HTML（标题、控制器、图例、画布+侧栏、曲线容器）。
   * @returns {string} HTML 片段
   * 只在 onConfig 时写入一次（用 data-built 标记防重复），之后所有动态内容由 paint() 局部更新。
   * 外壳里的 data-rgroup="platform-main" 让"地图 ↔ 侧栏"这一行也成为可拖动面板组。
   */
  function buildShell() {
    return '' +
      '<div class="ana-title">站台微观回放<span class="ana-note" id="rs-pf-tick">—</span></div>' +
      // 宏观 → 微观交接卡：由 renderHandoff() 填充（从 ⑱ 宏观推演点节点下钻时才有参数）
      '<div id="rs-pf-handoff"></div>' +
      '<div class="pf-ctrl">' +
      '<button class="tlb" id="rs-pf-home">首</button>' +
      '<button class="tlb" id="rs-pf-prev">上一刻</button>' +
      '<button class="tlb primary" id="rs-pf-play">播放</button>' +
      '<button class="tlb" id="rs-pf-next">下一刻</button>' +
      '<button class="tlb" id="rs-pf-end">末</button>' +
      '<label class="tl-label">速度</label>' +
      '<select id="rs-pf-speed" class="tl-select">' +
      // 速度档：以"刻/秒"为单位；引擎 1 刻 = 1 仿真秒，故 4 刻/秒 ≈ 4 倍速
      '<option value="0.5">0.5 刻/秒</option><option value="1">1 刻/秒</option>' +
      '<option value="2">2 刻/秒</option><option value="4" selected>4 刻/秒</option>' +
      '<option value="8">8 刻/秒</option><option value="16">16 刻/秒</option><option value="40">40 刻/秒</option>' +
      '</select>' +
      '<button class="tlb" id="rs-pf-jump-prev">上一门洞变化</button>' +
      '<button class="tlb" id="rs-pf-jump">下一门洞变化</button>' +
      '</div>' +
      '<div class="pf-ctrl"><input type="range" id="rs-pf-range" min="0" max="100" value="0" step="1"></div>' +
      // 图例：6 个图层开关 + 7 个颜色语义（与 RSChart.PALETTE 保持一致）
      '<div class="pf-legend">' +
      '<label class="tl-chk"><input type="checkbox" id="rs-pf-walls" checked> 墙段</label>' +
      '<label class="tl-chk"><input type="checkbox" id="rs-pf-zones" checked> 22 区域</label>' +
      '<label class="tl-chk"><input type="checkbox" id="rs-pf-targets"> 目标点/入池点</label>' +
      '<label class="tl-chk"><input type="checkbox" id="rs-pf-trail"> 选中者拖尾</label>' +
      '<label class="tl-chk"><input type="checkbox" id="rs-pf-queuedOnly"> 只看上车相关</label>' +
      '<label class="tl-chk"><input type="checkbox" id="rs-pf-labels"> 目标点标注</label>' +
      '<span><i style="background:#3a3a3a"></i>门洞封堵</span>' +
      '<span><i style="background:#e08a1e"></i>处理下车</span>' +
      '<span><i style="background:#2f9e44"></i>处理上车</span>' +
      '<span><i style="background:#1f6fd0"></i>候车/上车等待</span>' +
      '<span><i style="background:#12a5a5"></i>上车中</span>' +
      '<span><i style="background:#d97b1f"></i>下车/离站</span>' +
      '<span><i style="background:#c02a2a"></i>弃乘</span>' +
      '</div>' +
      // 地图 ↔ 侧栏：横向可拖动面板组（默认 72 : 28）
      '<div class="pf-wrap" data-rgroup="platform-main" data-rdir="row" data-rmin="280,220" data-rdefault="72,28" style="margin-top:6px">' +
      '<div class="pf-canvas" id="rs-pf-canvas"><div class="empty">正在加载轨迹…</div></div>' +
      '<div class="pf-side" id="rs-pf-side"></div>' +
      '</div>' +
      '<div class="ana-title">逐刻人数曲线<span class="ana-note">绿底 = 停站窗口 · 金线 = 门洞变化 · 点击定位</span></div>' +
      '<div id="rs-pf-chart"></div>';
  }

  /* ------------------------------------------------- 宏观 → 微观 交接卡 */
  /**
   * 取"安全容量"口径：优先用宏观数据层（引擎 scenario.platformCapacity，或回落 270），
   * 其次用下钻时随参数带过来的值，最后才退回界面默认 270。
   * @returns {{cap:number, src:string}}
   */
  function capacityOf(app) {
    if (window.RSMacroData && RSMacroData.ready && RSMacroData.ready()) return RSMacroData.capacity();
    var hd = app && app.handoff;
    if (hd && hd.capacity) return { cap: hd.capacity, src: hd.capSrc || 'assumed' };
    return { cap: 270, src: 'assumed' };
  }

  /**
   * 渲染顶部「宏观 → 微观」交接卡。
   *
   * 【为什么这张卡是必需的】
   * 10-18 导师反复强调"宏观给微观送参数"（00:10:57）：
   * 宏观告诉微观"这一时段会有多少人到站台、多少人能上车"，
   * 微观不能自己另算一套，否则两套结果对不上、也没法解释差异。
   * 界面必须把这条链路显式写出来，否则答辩时只能口头说"是连起来的"。
   *
   * 两种情况：
   *   · 从 ⑱ 宏观推演点节点下钻 → 显示该阶段真实读数 + 到达分布（60s 桶）；
   *   · 直接进本页 → 显示一行引导，不编造任何参数。
   * @param {Object} app 主控对象（读 app.handoff）
   * @returns {void}
   */
  function renderHandoff(app) {
    var el = document.getElementById('rs-pf-handoff');
    if (!el) return;
    var hd = app && app.handoff;
    var cap = capacityOf(app);
    if (!hd || hd.from !== 'macro') {
      el.innerHTML = '<div class="pf-hd-empty">' +
        '本页只回放引擎导出的站台轨迹；宏观参数（该时段到达/上车人数、容量）会在下钻时带入。' +
        '<button class="tlb small" data-act="goto-macro" style="margin-left:8px">去 ⑱ 宏观推演点节点 →</button>' +
        '</div>';
      return;
    }
    var ratio = cap.cap > 0 ? (hd.poolPeak || 0) / cap.cap : 0;
    var cls = ratio >= 1 ? 'bad' : ratio >= 0.85 ? 'warn' : '';
    el.innerHTML = '<div class="handoff">' +
      '<div class="hd-item"><div class="hd-k">下钻来源</div>' +
        '<div class="hd-v">⑱ 宏观推演 <small>' + (hd.station) + ' 站 · ' + RSUtil.hms(hd.t) + '</small></div>' +
        '<div class="hd-n">阶段 ' + ((hd.stage || 0) + 1) + '：' + RSUtil.hms(hd.t0) + '–' + RSUtil.hms(hd.t1) + '</div></div>' +
      '<div class="hd-item"><div class="hd-k">该时段到达（宏观给定）</div>' +
        '<div class="hd-v">' + RSUtil.num(hd.arrivals) + ' <small>人</small></div>' +
        '<div class="hd-n">微观按同一到达分布生成乘客个体</div></div>' +
      '<div class="hd-item"><div class="hd-k">该时段上车（宏观给定）</div>' +
        '<div class="hd-v">' + RSUtil.num(hd.boardings) + ' <small>人</small></div>' +
        '<div class="hd-n">等于本页回放的上车总数</div></div>' +
      '<div class="hd-item"><div class="hd-k">候车峰值 / 安全容量</div>' +
        '<div class="hd-v ' + cls + '">' + RSUtil.num(hd.poolPeak) + ' <small>/ ' + cap.cap + ' 人 · ' +
        Math.round(ratio * 100) + '%</small></div>' +
        '<div class="bar-mini ' + cls + '"><i style="width:' + Math.min(100, ratio * 100).toFixed(0) + '%"></i></div></div>' +
      '<div class="hd-item"><div class="hd-k">宏观口径超容</div>' +
        '<div class="hd-v ' + (hd.over > 0 ? 'bad' : '') + '">' + RSUtil.num(hd.over) + ' <small>人</small></div>' +
        '<div class="hd-n">超出部分应在站外限流等候</div></div>' +
      '<div class="hd-item"><div class="hd-k">该时段平均等待</div>' +
        '<div class="hd-v">' + Math.round(hd.avgWait || 0) + ' <small>秒</small></div>' +
        '<div class="hd-n">该时段本站上车乘客的平均候车时长</div></div>' +
      '<div class="hd-flow">交接口径：宏观给定到达 ' + RSUtil.num(hd.arrivals) + ' 人、上车 ' +
        RSUtil.num(hd.boardings) + ' 人（含此前积压）；本页按同一参数回放，已定位到 ' + RSUtil.hms(hd.t) +
        '<span style="margin-left:auto;display:inline-flex;gap:6px">' +
        '<button class="tlb small" id="rs-pf-hd-clear">清除交接参数</button>' +
        '<button class="tlb small" data-act="goto-macro">回到宏观</button></span></div>' +
      '</div>';
    var clr = document.getElementById('rs-pf-hd-clear');
    if (clr) clr.onclick = function () { app.handoff = null; renderHandoff(app); };
  }

  /* ------------------------------------------------------------ 视图对象 */
  /**
   * 视图实现（RSLayout/RSApp 约定的五钩子 + 本视图特有的 onStation）。
   */
  var view = {
    /**
     * 首次装配：写入外壳（幂等，用 data-built 标记）。
     * @param {Object} app 主控状态对象
     */
    onConfig: function (app) {
      var host = document.querySelector('#view-platform');
      if (host && !host.getAttribute('data-built')) {
        host.innerHTML = buildShell();
        host.setAttribute('data-built', '1');
      }
    },

    /**
     * 每次切到本视图：确保外壳已建、加载当前站台轨迹、绑定曲线点击定位。
     * @param {Object} app 主控状态对象（用 app.station 决定加载哪个站台）
     */
    onShow: function (app) {
      this.onConfig(app);
      M.app = app;                       // 供 renderSide() 里取容量口径（capacityOf(M.app)）
      // 先把本视图注册成总线当前 adapter（数据未就绪时 range() 返回 null，HUD 会置灰；
      // 数据到达后 load() 的 then 里会再注册一次，同 key 覆盖、不叠加）。
      attachPlay();
      load(app.station, app);
      renderHandoff(app);
      var host = document.getElementById('rs-pf-canvas');
      if (host) {
        // 这里的监听是为了"点曲线时不要被画布的通用点击拦住"——
        // 画布与曲线是两个容器，此监听本身不做处理，仅作占位保护。
        host.addEventListener('click', function (e) {
          var ch = document.getElementById('rs-pf-chart');
          if (ch && ch.contains(e.target)) return;
        });
      }
      // 点击曲线定位
      // 绑定只做一次（data-bound 标记）；幂等的原因是 onShow 每次切视图都会调用。
      var ch = document.getElementById('rs-pf-chart');
      if (ch && !ch.getAttribute('data-bound')) {
        ch.setAttribute('data-bound', '1');
        ch.addEventListener('click', function (e) {
          var svg = ch.querySelector('svg');
          if (!svg || !M.tr) return;
          var rect = svg.getBoundingClientRect();
          var x = e.clientX - rect.left;
          // 与 RSChart.line 的内边距保持一致（左 46 / 右 12），把像素 x 反算成时刻
          var L = 46, Rr = 12, W = svg.viewBox.baseVal.width;
          var frac = (x - L) / (W - L - Rr);
          // 点曲线定位 = 手动改时间：必须先暂停，否则总线下一帧把游标拉回（§9）
          if (window.RSPlay) RSPlay.pause();
          setTick(M.tr.meta.startTick + frac * (M.tr.meta.endTick - M.tr.meta.startTick));
        });
      }
    },

    /**
     * 离开视图：暂停并注销 adapter。
     * 视图被切走后 DOM 仍留在 MDI 里，不暂停的话总线会继续对隐藏面板做大重绘（I3）。
     * 注销时**不清零总线时刻**：切回来时由 attach() 把上次位置交还给本视图（I4）。
     */
    onHide: function () {
      if (window.RSPlay) { RSPlay.pause(); RSPlay.detach('platform'); }
    },

    /**
     * 主控切换站台时被调用（工具栏下拉框 / 左栏车站表 / 线网图三处都会触发）。
     * 决策 5：换站 → 暂停 + 保持当前仿真秒（越界由 load/attach 夹取并提示）。
     */
    onStation: function (app, id) {
      if (window.RSPlay) RSPlay.pause();     // 首行暂停（§19.4 改动点 12）
      load(id, app);
    },

    /**
     * 工具栏「本页」动作。
     * · 回到宏观：一键回 ⑱（当前站的交接口径仍留在 app.handoff 里，回去还能看到）；
     * · 跳到在场峰值：原来要手拖时间轴才能找到最挤的那一帧。
     */
    toolbar: [
      { act: 'macro', label: '回到宏观推演', hint: '返回 ⑱；当前站台的宏观参数仍保留在交接卡里' },
      { act: 'peak', label: '跳到在场峰值', hint: '把时间轴移到本站在场人数最高的那一帧' }
    ],

    /**
     * 执行工具栏动作。
     * @param {string} act 'macro' | 'peak'
     * @param {Object} app 主控对象
     * @returns {void}
     */
    onToolbar: function (act, app) {
      if (act === 'macro') { if (app && app.setMode) app.setMode('macro'); return; }
      if (act === 'peak' && M.tr && M.tr.counts && M.tr.counts.pool) {
        var bi = 0, bv = -1;
        for (var i = 0; i < M.tr.counts.pool.length; i++) {
          if (M.tr.counts.pool[i] > bv) { bv = M.tr.counts.pool[i]; bi = i; }
        }
        setTick(M.tr.meta.startTick + bi);
        if (app && app.toast) app.toast('已定位到在场峰值 ' + bv + ' 人 @ ' + RSUtil.hms(M.tick));
      }
    },

    /** 面板尺寸变化：比例尺依赖容器宽度，必须重绘（M.tr 为空时无事可做） */
    setSize: function () {
      if (!M.tr) return;
      paint();
    },

    /**
     * 主状态刷新：回放本身由总线驱动，这里只保证 adapter 仍挂在总线上。
     * 重载数据集后 RSPlay.reset() 会清空注册表，靠 render()（每次数据刷新都会走）
     * 与 reset() 内部的 attachPlay 回调重新接上，否则控制台会永久置灰（§9）。
     */
    render: function () { attachPlay(); },

    /** 供 RSPlay.reset() 在数据整体替换后重新接上本视图（§9「必须能重新 attach」） */
    attachPlay: attachPlay
  };

  /**
   * 加载指定站台的轨迹并重置播放状态。
   * @param {number} station 站号
   * @param {Object} app 主控状态对象（用 app.traces 判断哪些站有轨迹、app.getTrace 取数据）
   * @returns {void}（异步，结果直接写 DOM）
   *
   * 三条提前返回的路径（都给出可操作的中文提示，而不是白屏）：
   *   ① 整个数据集没有任何轨迹 → 提示去「引擎与数据」运行引擎并指定轨迹站台；
   *   ② 该站没有轨迹 → 列出可用站号，提示用工具栏下拉框切换；
   *   ③ 该站轨迹已在内存（M.tr.meta.stationID 相同）→ 直接重绘，不重复请求/解码。
   */
  function load(station, app) {
    var host = document.getElementById('rs-pf-canvas');
    if (!app.traces.length) {
      // 没有轨迹 = 没有时间轴：清掉旧轨迹并注销 adapter，让 HUD 整组置灰（§5.4 ready 三种情况之一）
      M.tr = null; M.pax = null;
      if (window.RSPlay) RSPlay.detach('platform');
      if (host) host.innerHTML = '<div class="empty">当前数据集没有任何站台的轨迹导出。' +
        '请到「引擎与数据」视图运行引擎并在「轨迹站台」中指定站台。</div>';
      var sc = document.getElementById('rs-pf-side'); if (sc) sc.innerHTML = '';
      var cc = document.getElementById('rs-pf-chart'); if (cc) cc.innerHTML = '';
      return;
    }
    var hit = null;
    app.traces.forEach(function (t) { if (t.station === station) hit = t; });
    if (!hit) {
      // 该站没有轨迹：同样要注销 adapter（否则 HUD 会拿上一站的窗口冒充本页时间轴）
      M.tr = null; M.pax = null;
      if (window.RSPlay) RSPlay.detach('platform');
      if (host) host.innerHTML = '<div class="empty">站台 ' + station + ' 没有轨迹数据。' +
        '可用站台：' + app.traces.map(function (t) { return t.station; }).join(', ') +
        '（可在工具栏「站台」下拉框中切换）。</div>';
      return;
    }
    // 同一站台已在内存：直接重绘（切视图来回时不做重复 IO）
    if (M.tr && M.tr.meta.stationID === station) { attachPlay(); paint(); return; }
    if (host) host.innerHTML = '<div class="empty">正在加载站台 ' + station + ' 的轨迹（' +
      RSUtil.bytes(hit.size) + '）…</div>';         // 提示文件体积：单站 3MB 级，慢盘会有感知
    app.getTrace(station).then(function (tr) {
      if (!tr || tr.ok === false) {
        M.tr = null; M.pax = null;
        if (window.RSPlay) RSPlay.detach('platform');
        if (host) host.innerHTML = '<div class="empty err">' + RSUtil.esc((tr && tr.error) || '轨迹加载失败') + '</div>';
        return;
      }
      M.tr = tr;
      M.pax = decode(tr);                            // 一次性解码（增量 → 绝对坐标）
      M.sel = null;
      // ---------------------------------------------------------------- 进场定位
      // 【§6 时间权威优先级：handoff（一次性） > 总线 t > 站点峰值】
      // 这个顺序是有意为之，三条都不能换：
      //   1) app.handoff 只在"从 ⑱ 下钻而来且站号一致"时生效，**且只允许生效一次**
      //      （HD_USED）。永久生效会把位置钉死在下钻时刻，用户自己拖到别处后一切回 ② 就丢；
      //   2) 否则沿用总线 state.t —— 这是"切视图时刻连续"（I4）的落点，
      //      也是用户在上一个视图停下的位置；
      //   3) 都没有（首次进入）才回落到"在场人数峰值帧"，也就是改造前的默认行为。
      // 三者都必须夹取到 [startTick, endTick]（跨站导出窗口可能不同）。
      var t0 = tr.meta.startTick, t1 = tr.meta.endTick, jump = null;
      if (app.handoff && app.handoff.from === 'macro' &&
          Number(app.handoff.station) === Number(station) && !HD_USED) {
        var ht = Number(app.handoff.t);
        if (isFinite(ht)) { jump = ht; HD_USED = true; }         // ← 交接参数只消费一次
      }
      if (jump === null && window.RSPlay) {
        var bt = Number(RSPlay.state && RSPlay.state.t);
        if (isFinite(bt) && bt > 0) jump = bt;                   // ← 跨视图连续的落点
      }
      if (jump === null && tr.counts && tr.counts.pool && tr.counts.pool.length) {
        var bi = 0, bv = -1;
        for (var ii = 0; ii < tr.counts.pool.length; ii++) {
          if (tr.counts.pool[ii] > bv) { bv = tr.counts.pool[ii]; bi = ii; }
        }
        jump = t0 + bi;
      }
      jump = RSUtil.clamp(isFinite(jump) ? jump : t0, t0, t1);   // 三级都夹取到导出窗口
      M.tickF = jump;                                 // 小数累加器与整数刻一起定位
      M.tick = jump;
      var rng = document.getElementById('rs-pf-range');
      if (rng) { rng.min = tr.meta.startTick; rng.max = tr.meta.endTick; rng.value = M.tick; }
      bindControls();                                 // 控件的作用对象已换成新轨迹，需重绑
      paint();
      attachPlay();                                   // 数据就绪 → 重新注册（HUD 由灰变可用）
      if (window.RSPlay) RSPlay.sync();                // 把定位结果告诉总线（唯一 setter 之外的入口）
      RSApp.log('已加载站台 ' + station + ' 轨迹：' + tr.meta.passengerCount + ' 名乘客 / ' +
                tr.meta.ticks + ' 刻 / 峰值在场 ' + tr.meta.poolPeak);
    }, function (e) {
      M.tr = null; M.pax = null;
      if (window.RSPlay) RSPlay.detach('platform');   // 失败 = 没有时间轴
      if (host) host.innerHTML = '<div class="empty err">轨迹加载失败：' + RSUtil.esc(e.message) + '</div>';
    });
  }

  /* 视图实现对象（由 main.js 的 resolveViewImpl 按全局名 ViewPlatform 取用） */
  return view;
})();
