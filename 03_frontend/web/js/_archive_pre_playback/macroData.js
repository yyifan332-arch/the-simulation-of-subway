/* ============================================================================
   macroData.js —— 宏观数据装配层（宏观推演 / 公式校验 / 服务水平案例共用）
   ----------------------------------------------------------------------------
   【为什么需要这一层】
     10-18 导师沟通的核心方法论是"两阶段仿真"：
       宏观（全线 · 节点 · 容量约束）  ──送参数──▶  微观（单站台 · 社会力 · 个体）
     但后端导出的是**平铺的批处理产物**（series 网格 / stationFlow 阶段表 / trainRecords），
     前端要回答的问题却是"这一时刻全线什么样子、这个站台该收多少人、超容多少"。
     这些换算只该写一遍，否则宏观视图、微观交接卡、公式校验页会各算一套、口径互相打架。

   【数据来源（一次 /api/dataset 全拿到，约 750 KB）】
     series.data[metric][stationIdx][tickIdx]   —— 6 个指标 × 20 站 × 1100 刻（step=10s）
        pool     站台在场人数（候车 + 走行）
        waiting  纯候车人数
        entrance 累计进站人数（差分 = 每 10s 进站到达）
        leaving / alighting / doorOpen
     stationFlow.stations[i].stages[k]          —— 13 个 900s 阶段的到达/上车/下车/候车峰值/平均等待
     trainRecords.list[]                        —— 110 列车的逐站到发 + 车上人数（onboard）与载荷率
     timetable.plan / actual                    —— 计划 vs 实际到发（晚点传播的唯一真实依据）
     scenario.platformCapacity                  —— 候车区安全容量（引擎口径；10000 表示"未限制"）

   【口径纪律（不要在前端"发明"数据）】
     · 容量：引擎 scenario.platformCapacity ∈ (0, 20000) 时用它；否则回落到界面上一直使用的
       270 人（0.5 人/m² × 540 m²），并在返回值里明确标注 src='assumed'，视图必须把来源显示出来。
     · 超容人数 = max(0, 在场人数 − 容量)，是**派生量**（表示"按宏观口径该被限流在站外的人数"），
       不是引擎输出；视图必须用"宏观口径"字样标注，不能说成引擎测得。
     · 到达分布：只用 entrance 的差分，不做任何插值/平滑。
   ============================================================================ */
window.RSMacroData = (function () {

  /** 模块级缓存（一次会话只拉一次 dataset；重载数据时调 invalidate() 失效） */
  var S = {
    ds: null,            // /api/dataset 原文
    promise: null,       // 在途请求（并发调用只发一次）
    step: 10,            // 采样步长（秒）
    ticks: [],           // 采样时刻数组
    names: [],           // 站名（'站 1'…，与引擎站号一致）
    cap: 270,            // 安全容量（见文件头口径纪律）
    capSrc: 'assumed',
    trainSegs: null,     // 预计算的列车时间片段（见 buildTrainSegs）
    planDelay: null      // 预计算的计划/实际晚点（见 buildDelay）
  };

  /**
   * 确保数据集已加载。
   * @param {Object} [app] 主控对象（可选，仅用于日志）
   * @returns {Promise<Object>} dataset 对象
   *
   * 缓存策略：成功才缓存；失败清空 promise 允许重试。
   * 并发：同一会话内多个视图同时调用只会发一次请求。
   */
  function ensure(app) {
    if (S.ds) return Promise.resolve(S.ds);
    if (S.promise) return S.promise;
    S.promise = API.dataset().then(function (d) {
      if (!d || d.ok === false) throw new Error((d && d.error) || '数据集未导出');
      S.ds = d;
      S.step = (d.series && d.series.step) || 10;
      S.ticks = (d.series && d.series.ticks) || [];
      S.names = ((d.stations || []).map(function (x) { return '站 ' + (x.id || x.station); }));
      if (!S.names.length) {
        var n = (d.meta && d.meta.stationCount) || 20;
        S.names = [];
        for (var i = 1; i <= n; i++) S.names.push('站 ' + i);
      }
      // 容量口径（见文件头）：0 / 10000（引擎默认"不限制"）/ ≥10000 都视为"引擎未限制"，
      // 回落 270 并标注 assumed。引擎主机默认把 platformCapacity 写成 10000，
      // 若把它当真实容量，所有容量比都会变成 1%，界面会失去意义。
      var pc = Number((d.scenario || {}).platformCapacity || 0);
      if (pc > 0 && pc < 10000) { S.cap = pc; S.capSrc = 'engine'; }
      else { S.cap = 270; S.capSrc = 'assumed'; }
      S.trainSegs = null; S.planDelay = null;
      if (app && app.logMsg) app.logMsg('宏观数据已装配：' + S.names.length + ' 站 · ' + S.ticks.length + ' 个采样点（step=' + S.step + 's）');
      return S.ds;
    }, function (e) {
      S.promise = null;
      throw e;
    });
    return S.promise;
  }

  /** 让缓存失效（「重载数据」/ 跑完引擎后调用） */
  function invalidate() { S.ds = null; S.promise = null; S.trainSegs = null; S.planDelay = null; }

  /* ------------------------------------------------------------ 基础访问 */

  /** 是否已就绪（视图用它决定是渲染还是显示空态） */
  function ready() { return !!S.ds; }
  /** 采样步长（秒） */
  function step() { return S.step; }
  /** 全部采样时刻 */
  function ticks() { return S.ticks; }
  /** 站名数组（下标 0 == 站 1） */
  function names() { return S.names; }
  /** 站数 */
  function stationCount() { return S.names.length; }
  /** 安全容量与来源：{cap, src:'engine'|'assumed'} */
  function capacity() { return { cap: S.cap, src: S.capSrc }; }

  /**
   * 取某指标某站的整条序列。
   * @param {string} metric pool|waiting|entrance|leaving|alighting|doorOpen
   * @param {number} stIdx 站下标（0 起）
   * @returns {number[]} 与 ticks 对齐的数组（越界返回空数组）
   */
  function series(metric, stIdx) {
    var d = S.ds && S.ds.series && S.ds.series.data;
    if (!d || !d[metric] || !d[metric][stIdx]) return [];
    return d[metric][stIdx];
  }

  /** 取某指标在某一刻的值（就近取整到采样格） */
  function seriesAt(metric, stIdx, t) {
    var a = series(metric, stIdx);
    if (!a.length) return 0;
    var i = tickIndex(t);
    return Number(a[i] || 0);
  }

  /** 仿真时刻 → 序列下标（吸附到采样格，不插值） */
  function tickIndex(t) {
    var i = Math.round((Number(t) || 0) / S.step);
    if (i < 0) i = 0;
    if (i > S.ticks.length - 1) i = S.ticks.length - 1;
    return i;
  }

  /** 全站在场人数合计（某一刻） */
  function totalPool(t) {
    var i = tickIndex(t), sum = 0;
    var d = S.ds && S.ds.series && S.ds.series.data && S.ds.series.data.pool;
    if (!d) return 0;
    for (var k = 0; k < d.length; k++) sum += Number(d[k][i] || 0);
    return sum;
  }

  /**
   * 某一刻各站在场人数。
   * @returns {number[]} 长度 = 站数
   */
  function poolAt(t) {
    var i = tickIndex(t), out = [];
    var d = S.ds && S.ds.series && S.ds.series.data && S.ds.series.data.pool;
    if (!d) return out;
    for (var k = 0; k < d.length; k++) out.push(Number(d[k][i] || 0));
    return out;
  }

  /* ------------------------------------------------------------ 阶段（900s）表 */

  /** 阶段表：{stageSeconds, stageCount, stations[]} 或 null */
  function flow() { return (S.ds && S.ds.stationFlow) || null; }

  /** 时刻所属阶段下标；无阶段表时返回 -1 */
  function stageIndexOf(t) {
    var f = flow();
    if (!f) return -1;
    var n = f.stageCount || 0, sec = f.stageSeconds || 900;
    var i = Math.floor((Number(t) || 0) / sec);
    return Math.max(0, Math.min(n - 1, i));
  }

  /**
   * 某站某阶段的宏观指标（宏观 → 微观交接卡的主体）。
   * @param {number} stIdx 站下标（0 起）
   * @param {number} t 时刻（秒）
   * @returns {Object|null} { i, t0, t1, arrivals, boardings, alightings, poolPeak, poolAvg,
   *                          avgWait, capacity, ratio, over, overSrc }
   *   ratio = poolPeak / capacity（>1 表示按宏观口径已超出安全容量）
   *   over  = max(0, poolPeak - capacity)（派生量，见文件头口径纪律）
   */
  function stageMetrics(stIdx, t) {
    var f = flow();
    if (!f) return null;
    var si = stageIndexOf(t);
    var st = null;
    for (var k = 0; k < f.stations.length; k++) {
      if (Number(f.stations[k].station) === stIdx + 1) { st = f.stations[k]; break; }
    }
    if (!st) return null;
    var s = st.stages[si];
    if (!s) return null;
    var cap = S.cap;
    return {
      i: si, t0: s.t0, t1: s.t1,
      arrivals: s.arrivals, boardings: s.boardings, alightings: s.alightings,
      poolPeak: s.poolPeak, poolAvg: s.poolAvg, avgWait: s.avgWait, sampleCount: s.sampleCount,
      capacity: cap, capSrc: S.capSrc,
      ratio: cap > 0 ? (s.poolPeak / cap) : 0,
      over: Math.max(0, s.poolPeak - cap)
    };
  }

  /**
   * 某站的阶段画像：每个 900s 阶段的到达 / 上车 / 下车 / 候车峰值。
   *
   * 【为什么不是"60s 到达分布"】
   * 引擎导出的 series.entrance 在实测数据集里恒为 0（该指标没有被内核填充），
   * 若拿它做差分只会得到一个全 0 的假分布 —— 那种图比没有更糟。
   * 因此本函数只提供**阶段级**的真实读数，不做任何"看起来更细"的编造。
   * @param {number} stIdx 站下标（0 起）
   * @returns {Array} [{i, t0, t1, arrivals, boardings, alightings, poolPeak, avgWait}]
   */
  function stageProfile(stIdx) {
    var f = flow();
    var out = [];
    if (!f) return out;
    var st = null;
    for (var k = 0; k < f.stations.length; k++) {
      if (Number(f.stations[k].station) === stIdx + 1) { st = f.stations[k]; break; }
    }
    if (!st) return out;
    (st.stages || []).forEach(function (s, i) {
      out.push({
        i: i, t0: s.t0, t1: s.t1,
        arrivals: s.arrivals, boardings: s.boardings, alightings: s.alightings,
        poolPeak: s.poolPeak, avgWait: s.avgWait
      });
    });
    return out;
  }

  /** 秒 → HH:MM:SS */
  function hms(s) {
    s = Math.max(0, Math.round(Number(s) || 0));
    var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m + ':' + (sec < 10 ? '0' : '') + sec;
  }

  /* ------------------------------------------------------------ 列车位置与晚点 */

  /**
   * 预计算每列车的"停站 / 区间"时间段（一次算出，之后每帧只做线性扫描）。
   * 数据来源 trainRecords.list（含 onboard 与载荷率），它比 timetable 多带了车上人数。
   * @returns {Array} 片段数组 [{id, dir, kind:'dwell'|'run', t0, t1, from, to, onboard, load}]
   *   from/to 是站号（1 起）；kind='dwell' 时 from===to。
   */
  function buildTrainSegs() {
    if (S.trainSegs) return S.trainSegs;
    var list = (S.ds && S.ds.trainRecords && S.ds.trainRecords.list) || [];
    var out = [];
    list.forEach(function (rec) {
      var stops = rec.stops || [];
      rec.segs = null;
      for (var i = 0; i < stops.length; i++) {
        var a = stops[i];
        // 停站段
        out.push({
          id: rec.trainID, dir: rec.direction, kind: 'dwell',
          t0: a.arrive, t1: a.depart, from: a.station, to: a.station,
          onboard: a.onboard || 0, load: a.loadFactor || 0, boarded: a.boarded || 0, alighted: a.alighted || 0
        });
        // 区间段
        if (i + 1 < stops.length) {
          var b = stops[i + 1];
          out.push({
            id: rec.trainID, dir: rec.direction, kind: 'run',
            t0: a.depart, t1: b.arrive, from: a.station, to: b.station,
            onboard: b.onboard || 0, load: b.loadFactor || 0
          });
        }
      }
    });
    out.sort(function (x, y) { return x.t0 - y.t0; });
    S.trainSegs = out;
    return out;
  }

  /**
   * 某一刻在途/停站的列车（宏观拓扑图上的小方块）。
   * @param {number} t 时刻（秒）
   * @returns {Array} [{id, dir, kind, from, to, frac, onboard, load}]
   *   frac：区间内位置 0..1（停站时为 0）
   */
  function trainPositions(t) {
    var segs = buildTrainSegs();
    var out = [];
    for (var i = 0; i < segs.length; i++) {
      var s = segs[i];
      if (s.t0 > t) break;                       // segs 按 t0 排序，后面的都还没开始
      if (t > s.t1) continue;                    // 已结束
      out.push({
        id: s.id, dir: s.dir, kind: s.kind, from: s.from, to: s.to,
        frac: s.kind === 'dwell' ? 0 : ((t - s.t0) / Math.max(1, s.t1 - s.t0)),
        onboard: s.onboard, load: s.load
      });
    }
    return out;
  }

  /**
   * 计划 vs 实际晚点（预计算一次）。
   * @returns {Object} { byTrain: [{id, dir, segs:[{t0,t1,delay}]}], byStation: [{station, delay, n}], maxDelay }
   *   delay = 实际 arrive − 计划 arrive（秒，可为负：提前）
   */
  function buildDelay() {
    if (S.planDelay) return S.planDelay;
    var tt = (S.ds && S.ds.timetable) || {};
    var plan = tt.plan || [], actual = tt.actual || [];
    var byTrain = [], byStationMap = {};
    var maxDelay = 0;
    for (var i = 0; i < actual.length; i++) {
      var a = actual[i], p = null;
      // plan 与 actual 的 trainID 顺序一致，但这里仍按 id 查，避免后端顺序变化后错配
      for (var j = 0; j < plan.length; j++) { if (plan[j].trainID === a.trainID) { p = plan[j]; break; } }
      if (!p) continue;
      var segs = [];
      var n = Math.min((p.stops || []).length, (a.stops || []).length);
      for (var k = 0; k < n; k++) {
        var ps = p.stops[k], as = a.stops[k];
        var delay = (as.arrive || 0) - (ps.arrive || 0);
        if (delay > maxDelay) maxDelay = delay;
        var t1 = (k + 1 < n) ? a.stops[k + 1].arrive : as.depart;
        segs.push({ t0: as.arrive, t1: t1, delay: delay, station: as.station });
        var sm = byStationMap[as.station] || (byStationMap[as.station] = { station: as.station, delay: 0, n: 0 });
        sm.delay += Math.max(0, delay); sm.n++;
      }
      byTrain.push({ id: a.trainID, dir: a.direction, segs: segs });
    }
    var byStation = Object.keys(byStationMap).map(function (k) { return byStationMap[k]; });
    byStation.sort(function (x, y) { return y.delay - x.delay; });
    S.planDelay = { byTrain: byTrain, byStation: byStation, maxDelay: maxDelay };
    return S.planDelay;
  }

  /* ------------------------------------------------------------ 热力矩阵 */

  /**
   * 生成"站 × 时间"热力矩阵（供 ECharts heatmap 直接用）。
   * @param {Object} cfg { metric='pool', bins=120, t0, t1 }
   * @returns {{xs:string[], ys:string[], values:number[][], max:number}}
   *   bins 控制时间轴列数（1100 刻全画会让每格 <1px，反而不如聚合）
   */
  function heatGrid(cfg) {
    cfg = cfg || {};
    var metric = cfg.metric || 'pool';
    var bins = cfg.bins || 120;
    var d = S.ds && S.ds.series && S.ds.series.data && S.ds.series.data[metric];
    var out = { xs: [], ys: S.names.slice(), values: [], max: 1 };
    if (!d) return out;
    var T = S.ticks.length;
    var span = Math.max(1, Math.floor(T / bins));
    var xs = [];
    for (var b = 0; b < T; b += span) {
      // 列名用桶起点时刻（HH:MM:SS），保证与横轴刻度同口径
      xs.push(hms(S.ticks[b]));
    }
    out.xs = xs;
    for (var st = 0; st < d.length; st++) {
      for (var bi = 0; bi < xs.length; bi++) {
        var v = 0;
        // 一个桶内取最大值：热力图看"负荷峰值"，取平均会把瞬时拥堵抹平
        for (var k = 0; k < span; k++) {
          var idx = bi * span + k;
          if (idx >= T) break;
          var x = Number(d[st][idx] || 0);
          if (x > v) v = x;
        }
        if (v > out.max) out.max = v;
        out.values.push([bi, st, v]);
      }
    }
    return out;
  }

  /** 站号 → 站名 */
  function name(stationId) { return '站 ' + stationId; }

  /**
   * 某站在场人数的峰值与出现时刻（宏观页"一进来就停在最值得看的那一刻"用）。
   * @param {number} stIdx 站下标（0 起）
   * @returns {{peak:number, t:number, index:number}}
   */
  function peakOf(stIdx) {
    var a = series('pool', stIdx);
    var best = 0, bi = 0;
    for (var i = 0; i < a.length; i++) { if ((a[i] || 0) > best) { best = a[i]; bi = i; } }
    return { peak: best, t: (S.ticks[bi] || 0), index: bi };
  }

  /** 全站峰值最高的站下标（0 起） */
  function hottest() {
    var n = stationCount(), best = 0, bv = -1;
    for (var i = 0; i < n; i++) {
      var p = peakOf(i);
      if (p.peak > bv) { bv = p.peak; best = i; }
    }
    return best;
  }

  /** 场景参数（供"依据标注"显示区间/发车间隔等） */
  function scenario() { return (S.ds && S.ds.scenario) || {}; }

  return {
    ensure: ensure, invalidate: invalidate, ready: ready,
    step: step, ticks: ticks, names: names, stationCount: stationCount,
    capacity: capacity, series: series, seriesAt: seriesAt, tickIndex: tickIndex,
    totalPool: totalPool, poolAt: poolAt,
    flow: flow, stageIndexOf: stageIndexOf, stageMetrics: stageMetrics,
    stageProfile: stageProfile, hms: hms,
    trainPositions: trainPositions, buildDelay: buildDelay,
    heatGrid: heatGrid, name: name, scenario: scenario,
    peakOf: function (i) { return peakOf(i); }, hottest: function () { return hottest(); },
    raw: function () { return S.ds; }
  };
})();
