/* ============================================================================
   viewTrainline.js —— ⑰ 列车与线路导入
   ----------------------------------------------------------------------------
   【这个视图解决什么问题】
     引擎 test01 的线路拓扑与时刻表都是**硬编码/解析式生成**的：
       · 拓扑：LINE_STATION_COUNT = 20 的单线；
       · 时刻表：主机按「发车间隔 + 快慢车 + 小交路」推出来。
     于是"我手上已经有一条自己排好的线路与班次表"这件事**无法表达** ——
     只能在有限的几个参数里调。本视图补上这条通道：
     导入 → 校验 → 应用到仿真，之后引擎**真正按这份时刻表铺事件推演**。

   【"真正驱动"是怎么做到的（不是前端假装）】
     保存时会生成一份中间 CSV（trainID,direction,station,arrive,depart,…），
     运行时以 --timetable-file 交给引擎主机（frontend_test01/engine/tf_export.cpp），
     由它逐车逐站铺 TrainArrive/TrainDepart 事件。
     因此导入之后：⑧ 运行图、③ 拥挤度叠加、① KPI 都会随之改变。

   【四条输入通道（对应下面四个区块）】
     ① 文件：<input type=file> 读成文本（.json/.csv/.txt 都行，后端按内容自动判别）
     ② 粘贴：直接从 Excel/网页/IM 里 Ctrl+V（HTML 表格、字面量 \n、百分号编码都能还原）
     ③ 手工表格：一行一列车，可增删行、直接改方向/定员/编组/停站方案
     ④ 模板：三种粒度各给一份可一键填入的样例（长表 CSV / 宽表 CSV / JSON）

   【"不能做什么"必须在界面上说清楚（不做补偿性伪造）】
     线路拓扑不可变：导入的线路表**必须**是 1..20 的站号（引擎硬编码），
     可以给站名与里程（用于展示与运行图纵轴口径），但增删站需要改内核。
     这一点在 ① 区块与校验结果里都会明示，而不是让用户导入 15 站然后静默按 20 站跑。
   ============================================================================ */
var ViewTrainline = (function () {

  /* ------------------------------------------------------------ 模块级状态 */
  var TPL = null;          // 三种模板（首次加载后缓存）
  var META = null;         // /api/trainline 的完整响应（含站数、目录、当前方案）
  var CURRENT = null;      // 当前生效的导入方案（判据来自数据集，不是本地记忆）
  // 手工编辑表的行模型：一行 = 一列车。停站方案用**文本**表示（"1:0/30 2:150/180"），
  // 因为这是人手写得最快、也从 Excel 里粘贴得最自然的形式；
  // 提交给后端时原样作为 times 列，由后端解析（解析口径唯一，不在前端重写一遍）。
  var ROWS = [];
  var NAME = '';           // 方案名（中文，只作为显示名与文档 meta.name）
  var DRAFT = null;        // 最近一次解析成功的文档（供"回填编辑表"与"应用到仿真"）
  var LAST = null;         // 最近一次解析结果（含 errors/warnings，用于渲染校验结果）
  var FILE_TEXT = null;    // 最近一次从文件读到的原文（点"用文件内容校验"时用）

  var view = {
    onConfig: function (app) {
      var host = document.querySelector('#view-trainline');
      if (host && !host.getAttribute('data-built')) {
        host.setAttribute('data-built', '1');
        host.innerHTML = '<div class="empty">正在加载导入面板…</div>';
      }
    },
    onShow: function (app) {
      this.onConfig(app);
      if (META) { paint(); bind(); refreshCurrent(); return; }
      API.trainline().then(function (r) {
        if (!r || r.ok === false) {
          document.querySelector('#view-trainline').innerHTML =
            '<div class="empty err">加载失败：' + RSUtil.esc((r && r.error) || '未知错误') + '</div>';
          return;
        }
        META = r;
        TPL = r.templates || null;
        paint(); bind(); refreshCurrent();
      }, function (e) {
        document.querySelector('#view-trainline').innerHTML =
          '<div class="empty err">加载失败：' + RSUtil.esc(e.message) + '</div>';
      });
    },
    onHide: function () { },
    setSize: function () { },
    render: function () { }
  };

  /* ------------------------------------------------------------ 渲染 */
  /**
   * 渲染整页。与 viewScenario 一样采用"拼字符串后一次性赋值"：
   * 本页是配置型页面，整块重画比增量更新简单得多，且不会出现半更新状态。
   */
  function paint() {
    var host = document.querySelector('#view-trainline');
    if (!host) return;
    var N = (META && META.stationCount) || 20;
    var h = '';

    h += '<div class="ana-title">线路与列车导入</div>';

    // ---- 当前生效状态（判据是数据集里记录的 timetableFile，不是本地记忆）----
    h += '<div id="rs-tl-status"></div>';

    // 能力边界只留一句：站号必须落在当前拓扑内；改站数走上面的「线路拓扑」。
    h += '<div class="ana-note" style="margin:4px 0 2px">当前拓扑为 1..' + N +
         ' 站单线（站数可在上方「线路拓扑」里改）；本页可导入站名、里程与逐车时刻，' +
         '导入的站号必须落在 1..' + N + ' 内。</div>';
    // 旧文案“引擎本次推演使用主机自建时刻表…”已由上方 KPI 的「引擎时刻表来源」表达，删除避免重复。

    // ---- 文件 / 粘贴 ----
    h += '<div class="ana-title">导入<span class="ana-note">JSON / CSV 自动判别</span></div>';
    h += '<div class="frm">' +
      fldTxt('rs-tl-name', '方案名（显示用，可中文）', '_导入方案') +
      fldSel('rs-tl-fmt', '格式', [['', '自动判别'], ['csv', '强制 CSV'], ['json', '强制 JSON']]) +
      '<div class="fld"><label>选择文件（.json / .csv / .txt）</label>' +
        '<input type="file" id="rs-tl-file" accept=".json,.csv,.txt,.tsv,text/*"></div>' +
      '<div class="fld"><label>&nbsp;</label><button class="tlb primary" id="rs-tl-parse">解析并校验</button></div>' +
      '<div class="fld"><label>&nbsp;</label><button class="tlb" id="rs-tl-tpl">填入示例模板</button></div>' +
      '</div>';
    h += '<div class="fld" style="margin-top:4px"><label>导入内容</label>' +
         '<textarea id="rs-tl-text" spellcheck="false" class="code-box mono" ' +
         'style="width:98%;height:120px;white-space:pre"></textarea></div>';
    h += '<div class="frm" style="margin-top:4px">' +
      '<button class="tlb small" id="rs-tl-tpl2">模板：长表 CSV</button>' +
      '<button class="tlb small" id="rs-tl-tplw">模板：宽表 CSV</button>' +
      '<button class="tlb small" id="rs-tl-tplj">模板：JSON</button>' +
      '<span class="ana-note" id="rs-tl-fileread">未选择文件</span></div>';

    // ---- 校验结果 ----
    h += '<div class="ana-title">校验结果<span class="ana-note">硬错误阻止应用</span></div>';
    h += '<div id="rs-tl-verify"><div class="empty">尚未校验。填入内容后点「解析并校验」。</div></div>';

    // ---- ③ 手工编辑表 ----
    h += '<div class="ana-title">班次表<span class="ana-note">停站格式：站号:到达/发车</span></div>';
    h += '<div class="frm">' +
      '<button class="tlb small" id="rs-tl-add">+ 添加一行</button>' +
      '<button class="tlb small" id="rs-tl-addpair">+ 添加上下行一对</button>' +
      '<button class="tlb small" id="rs-tl-fillfrom">从当前导入回填</button>' +
      '<button class="tlb small" id="rs-tl-clear">清空表格</button>' +
      '<span class="ana-note" id="rs-tl-rowinfo"></span></div>';
    h += '<div class="ana-note" id="rs-tl-savefrom" style="margin-top:2px"></div>';
    h += '<div id="rs-tl-rows" style="margin-top:3px"></div>';

    // ---- ④ 应用与运行 ----
    h += '<div class="ana-title">应用与运行</div>';
    h += '<div class="frm">' +
      '<button class="tlb" id="rs-tl-save">应用到仿真</button>' +
      '<button class="tlb primary" id="rs-tl-run">按此时刻表运行</button>' +
      fldNum('rs-tl-sec', '仿真时长（s）', 900, 60, 200000, 100) +
      fldNum('rs-tl-stage', '阶段时长（s）', 900, 30, 7200, 30) +
      fldTxt('rs-tl-ts', '轨迹站台', '1') +
      fldNum('rs-tl-tf', '轨迹窗口起（s）', 0, 0, 200000, 100) +
      fldNum('rs-tl-tt', '轨迹窗口止（s）', 300, 1, 200000, 100) +
      '</div>';
    h += '<div class="ana-note" style="margin-top:3px">应用只保存并生成中间 CSV，不跑仿真；运行时长需覆盖最后一班。</div>';
    h += '<div id="rs-tl-runout" class="code-box mono">等待运行…</div>';

    // ---- 已保存方案 ----
    h += '<div class="ana-title">已保存方案</div>';
    h += '<div id="rs-tl-plans"><div class="empty">加载中…</div></div>';

    // ---- 线路拓扑（增删车站）----
    // 这一块直接改**引擎的运行期拓扑**（内核 SetLineStationCount + 主机 --station-count），
    // 不是"界面上的展示口径"：改完重跑，列车真的按新站数铺到发事件，
    // 需求表按比例重映射到新站号，默认轨迹站台也跟着裁到范围内。
    h += '<div class="ana-title">线路拓扑<span class="ana-note">增删车站 · 改的是引擎运行期拓扑</span></div>';
    h += '<div class="frm">' +
      fldNum('rs-tl-nstation', '车站数（2..64）', N, 2, 64, 1) +
      '<div class="fld"><label>&nbsp;</label><button class="tlb primary" id="rs-tl-topoapply">应用并重跑</button></div>' +
      '<div class="fld"><label>&nbsp;</label><button class="tlb" id="rs-tl-topo20">恢复 20 站</button></div>' +
      '</div>';
    h += '<div id="rs-tl-topostate" class="ana-note" style="margin-top:4px">—</div>';
    h += '<div id="rs-tl-topoinfo"><div class="empty">加载中…</div></div>';

    // ---- 线路口径 ----
    h += '<div class="ana-title">当前线路<span class="ana-note">拓扑：' + N + ' 站（可在上方修改）</span></div>';
    h += '<div id="rs-tl-line"><div class="empty">加载中…</div></div>';

    host.innerHTML = h;
    RSUtil.$('#rs-tl-text', host).value = '';
    // 编辑表**初始为空**，不预置"凭空造出来"的样板行：
    // 预置行会让"我明明导入了却跑的是样例"这种错配非常难查（实测踩过：
    // 模板校验通过后表格里仍是 2 行样板，点保存就跑错了数据）。
    ROWS = [];
    renderRows();
    renderPlans((META && META.files) || []);
    renderTopology();
  }

  /* ------------------------------------------------------------ 小控件 */
  function fldTxt(id, label, val) {
    return '<div class="fld"><label>' + RSUtil.esc(label) + '</label><input type="text" id="' +
           id + '" value="' + RSUtil.esc(val) + '"></div>';
  }
  function fldNum(id, label, val, min, max, step) {
    return '<div class="fld"><label>' + RSUtil.esc(label) + '</label><input type="number" id="' +
           id + '" value="' + val + '" min="' + min + '" max="' + max + '" step="' + step + '"></div>';
  }
  function fldSel(id, label, opts) {
    var o = '';
    opts.forEach(function (x, i) {
      o += '<option value="' + RSUtil.esc(x[0]) + '"' + (i === 0 ? ' selected' : '') + '>' +
           RSUtil.esc(x[1]) + '</option>';
    });
    return '<div class="fld"><label>' + RSUtil.esc(label) + '</label><select id="' + id + '">' +
           o + '</select></div>';
  }

  /* ------------------------------------------------------------ 手工编辑表 */
  /**
   * 表格转文档必须能表达"完全不填定员/编组"（此时由引擎用默认值），
   * 因此空字符串会变成 null，而不是 0 —— 0 会被后端当成"非正数，已忽略"。
   */
  function renderRows() {
    var host = document.querySelector('#view-trainline');
    var box = RSUtil.$('#rs-tl-rows', host);
    if (!box) return;
    if (!ROWS.length) {
      box.innerHTML = '<div class="empty">表格为空。用「+ 添加一行」或「填入示例模板」开始。</div>';
      setRowInfo();
      return;
    }
    var h = '<table class="tbl"><thead><tr>' +
      '<th class="c">#</th><th class="l">列车号</th><th class="l">方向</th>' +
      '<th class="l">定员</th><th class="l">车厢</th>' +
      '<th class="l" style="min-width:340px">停站方案（站号:到达/发车 …）</th>' +
      '<th class="l">备注</th><th class="c">操作</th></tr></thead><tbody>';
    ROWS.forEach(function (r, i) {
      h += '<tr>' +
        '<td class="c">' + (i + 1) + '</td>' +
        '<td><input type="number" data-f="trainID" data-i="' + i + '" value="' + r.trainID + '" style="width:64px"></td>' +
        '<td><select data-f="direction" data-i="' + i + '">' +
          '<option value="1"' + (Number(r.direction) > 0 ? ' selected' : '') + '>上行</option>' +
          '<option value="-1"' + (Number(r.direction) < 0 ? ' selected' : '') + '>下行</option>' +
        '</select></td>' +
        '<td><input type="number" data-f="capacity" data-i="' + i + '" value="' + (r.capacity == null ? '' : r.capacity) + '" style="width:72px"></td>' +
        '<td><input type="number" data-f="cars" data-i="' + i + '" value="' + (r.cars == null ? '' : r.cars) + '" style="width:56px" min="1" max="12"></td>' +
        '<td class="l"><input type="text" data-f="times" data-i="' + i + '" value="' + RSUtil.esc(r.times || '') + '" style="width:330px"></td>' +
        '<td class="l"><input type="text" data-f="note" data-i="' + i + '" value="' + RSUtil.esc(r.note || '') + '" style="width:110px"></td>' +
        '<td class="c"><button class="tlb small" data-del="' + i + '">删除</button></td>' +
        '</tr>';
    });
    h += '</tbody></table>';
    box.innerHTML = h;
    // 输入即回写模型（不重绘整表，否则会打断正在输入的光标）
    RSUtil.$$('[data-f]', box).forEach(function (el) {
      var ev = el.tagName === 'SELECT' ? 'change' : 'input';
      el.addEventListener(ev, function () {
        var i = Number(el.getAttribute('data-i'));
        var f = el.getAttribute('data-f');
        var v = el.value;
        if (f === 'trainID' || f === 'direction' || f === 'capacity' || f === 'cars') {
          v = (v === '' ? null : Number(v));
        }
        if (ROWS[i]) ROWS[i][f] = v;
        setRowInfo();
      });
    });
    RSUtil.$$('[data-del]', box).forEach(function (b) {
      b.onclick = function () {
        ROWS.splice(Number(b.getAttribute('data-del')), 1);
        renderRows();
      };
    });
    setRowInfo();
  }

  function setRowInfo() {
    var host = document.querySelector('#view-trainline');
    var el = RSUtil.$('#rs-tl-rowinfo', host);
    if (!el) return;
    var stops = 0;
    ROWS.forEach(function (r) {
      stops += String(r.times || '').split(/[,;\s]+/).filter(function (x) { return x; }).length;
    });
    el.textContent = ROWS.length + ' 列车 / ' + stops + ' 条停站记录';
    // 明确告诉使用者"点保存会保存哪一份"：这是本视图最容易搞错的地方
    var src = RSUtil.$('#rs-tl-savefrom', host);
    if (src) {
      src.textContent = ROWS.length
        ? ('当前保存来源：编辑表格（' + ROWS.length + ' 行）')
        : '当前保存来源：上方文本框（编辑表格为空）';
    }
  }

  /** 把编辑表转成后端能直接吃的文档（走 JSON 的 trains 结构，字段与后端规范名一致） */
  function tableToDoc() {
    var trains = [];
    ROWS.forEach(function (r, i) {
      var tid = Number(r.trainID);
      if (!isFinite(tid) || tid <= 0) {
        throw new Error('第 ' + (i + 1) + ' 行的列车号无效：' + r.trainID);
      }
      var txt = String(r.times || '').trim();
      if (!txt) throw new Error('第 ' + (i + 1) + ' 行（列车 ' + tid + '）没有填停站方案');
      // "站号:到达/发车" / "站号:到达" / "站号" —— 交给后端解析。
      // 前端**不重写解析规则**：同一份数据在前端与后端被解析成两种结果，
      // 是这类功能最隐蔽的错误来源。
      var stops = txt.split(/[,;\s]+/).filter(function (x) { return x; }).map(function (tok) {
        var seg = tok.split(':');
        var st = Number(seg[0]);
        if (!isFinite(st)) throw new Error('第 ' + (i + 1) + ' 行的停站 "' + tok + '" 站号无法识别');
        var rec = { station: st, arrive: null, depart: null };
        if (seg.length > 1 && seg[1] !== '') {
          var tv = seg[1];
          if (tv.indexOf('/') >= 0) {
            var ab = tv.split('/');
            rec.arrive = timeToSec(ab[0]);
            rec.depart = timeToSec(ab[1]);
          } else {
            rec.arrive = timeToSec(tv);
            rec.depart = rec.arrive;
          }
        }
        return rec;
      });
      trains.push({
        trainID: tid,
        direction: Number(r.direction) > 0 ? 1 : -1,
        capacity: (r.capacity === '' || r.capacity === null) ? null : Number(r.capacity),
        cars: (r.cars === '' || r.cars === null) ? null : Number(r.cars),
        note: r.note || '',
        stops: stops
      });
    });
    if (!trains.length) throw new Error('表格里没有班次');
    return {
      version: 1,
      meta: { name: currentName(), source: 'manual-table' },
      defaults: {},
      line: null,          // 线路表不在这里编辑（见 ⑥ 区块的口径说明）
      trains: trains
    };
  }

  /**
   * 时刻文本 → 秒。与后端 _time_to_sec 的**启发式保持一致**（这是唯一需要在前端
   * 复刻的一处规则，因为"表格里的字符串"必须在前端就先变成数字才能发给后端）。
   * 规则：纯数字 = 秒；含 ':' 时 —— 第二段 1~2 位按 mm:ss，否则按 h:mm；三段按 h:mm:ss。
   */
  function timeToSec(tok) {
    var s = String(tok == null ? '' : tok).trim();
    if (s === '') return null;
    s = s.replace(/(秒|s|sec|secs)$/i, '').trim();
    if (s.indexOf(':') < 0) {
      var n = Number(s);
      return isFinite(n) ? Math.round(n) : null;
    }
    var parts = s.split(':').map(function (x) { return Number(x); });
    if (parts.some(function (x) { return !isFinite(x); })) return null;
    if (parts.length === 2) {
      var a = parts[0], b = parts[1];
      if (b < 60 && String(s.split(':')[1]).length <= 2 && a < 60) return a * 60 + b;
      return a * 3600 + b * 60;
    }
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    return null;
  }

  function currentName() {
    var host = document.querySelector('#view-trainline');
    var el = host && RSUtil.$('#rs-tl-name', host);
    var v = (el && el.value || '').trim();
    return v || '_导入方案';
  }

  /** 把后端返回的规范文档回填到编辑表（"从当前导入回填"按钮） */
  function fillFromDoc(doc) {
    if (!doc || !doc.trains) return false;
    ROWS = doc.trains.map(function (t) {
      var parts = (t.stops || []).map(function (s) {
        var a = (s.arrive == null ? '' : s.arrive);
        var d = (s.depart == null ? '' : s.depart);
        if (a === '' && d === '') return String(s.station);
        if (String(a) === String(d)) return s.station + ':' + a;
        return s.station + ':' + a + '/' + d;
      });
      return {
        trainID: t.trainID,
        direction: t.direction,
        capacity: t.capacity,
        cars: t.cars,
        times: parts.join(' '),
        note: t.note || ''
      };
    });
    if (doc.meta && doc.meta.name) {
      var host = document.querySelector('#view-trainline');
      var el = host && RSUtil.$('#rs-tl-name', host);
      if (el) el.value = doc.meta.name;
    }
    renderRows();
    return true;
  }

  /* ------------------------------------------------------------ 校验结果渲染 */
  function renderVerify(r) {
    var host = document.querySelector('#view-trainline');
    var box = RSUtil.$('#rs-tl-verify', host);
    if (!box) return;
    LAST = r;
    if (!r) { box.innerHTML = '<div class="empty">尚未校验。</div>'; return; }
    var h = '';
    var ok = r.ok;
    var s = r.summary || {};
    h += RSChart.kpis([
      { label: '校验', value: ok ? '通过' : '未通过', cls: ok ? 'good' : 'bad' },
      { label: '格式', value: String(r.format || '—') },
      { label: '列车数', value: s.trainCount == null ? '—' : s.trainCount },
      { label: '停站记录', value: s.stopCount == null ? '—' : s.stopCount },
      { label: '上行 / 下行', value: (s.upTrains == null ? '—' : s.upTrains) + ' / ' + (s.downTrains == null ? '—' : s.downTrains) },
      { label: '时刻范围（s）', value: (s.firstTime == null ? '—' : s.firstTime) + ' ~ ' + (s.lastTime == null ? '—' : s.lastTime) },
      { label: '定员 min~max', value: (s.capacityMin == null ? '—' : s.capacityMin) + ' ~ ' + (s.capacityMax == null ? '—' : s.capacityMax) },
      { label: '错误 / 警告', value: (r.errorTotal || 0) + ' / ' + (r.warnTotal || 0), cls: (r.errorTotal ? 'bad' : (r.warnTotal ? 'warn' : 'good')) }
    ]);
    if (r.parseNotes && r.parseNotes.length) {
      h += '<div class="ana-note">解析说明：' + RSUtil.esc(r.parseNotes.join('；')) + '</div>';
    }
    if (r.error) h += '<div class="empty err">' + RSUtil.esc(r.error) + '</div>';
    if (r.errors && r.errors.length) {
      h += '<div class="ana-note" style="color:#a00"><b>硬错误（' + (r.errorTotal || r.errors.length) +
           ' 条' + ((r.errorTotal > r.errors.length) ? '，仅显示前 ' + r.errors.length + ' 条' : '') + '）：</b></div>';
      h += '<div class="ld-box" style="max-height:150px;color:#900">' +
           r.errors.map(function (x) { return '· ' + RSUtil.esc(x); }).join('<br>') + '</div>';
    }
    if (r.warnings && r.warnings.length) {
      h += '<div class="ana-note" style="color:#a86400"><b>警告（' + (r.warnTotal || r.warnings.length) +
           ' 条' + ((r.warnTotal > r.warnings.length) ? '，仅显示前 ' + r.warnings.length + ' 条' : '') + '）：</b></div>';
      h += '<div class="ld-box" style="max-height:150px;color:#8a5200">' +
           r.warnings.map(function (x) { return '· ' + RSUtil.esc(x); }).join('<br>') + '</div>';
    }
    if (ok && s.trainCount) {
      h += '<div class="ana-note">逐车概览（前 ' + Math.min(20, s.trainCount) + ' 列）：</div>';
      h += '<table class="tbl"><thead><tr><th class="c">列车号</th><th class="l">车次</th>' +
           '<th class="c">方向</th><th class="c">定员</th><th class="c">车厢</th>' +
           '<th class="c">停站数</th><th class="l">停站站序</th><th class="l">备注</th></tr></thead><tbody>';
      ((r.doc && r.doc.trainsPreview) || []).forEach(function (t) {
        h += '<tr><td class="c">' + t.trainID + '</td><td class="l">' + RSUtil.esc(t.service || '') + '</td>' +
             '<td class="c">' + (Number(t.direction) > 0 ? '上行' : '下行') + '</td>' +
             '<td class="c">' + (t.capacity == null ? '—' : t.capacity) + '</td>' +
             '<td class="c">' + (t.cars == null ? '—' : t.cars) + '</td>' +
             '<td class="c">' + (t.stopCount == null ? '—' : t.stopCount) + '</td>' +
             '<td class="l mono">' + RSUtil.esc((t.stations || []).join(',')) + '</td>' +
             '<td class="l">' + RSUtil.esc(t.note || '') + '</td></tr>';
      });
      h += '</tbody></table>';
    }
    box.innerHTML = h;
  }

  /* ------------------------------------------------------------ 当前状态 / 方案清单 / 线路 */
  function refreshCurrent() {
    API.trainlineCurrent().then(function (c) {
      CURRENT = c;
      var host = document.querySelector('#view-trainline');
      var box = RSUtil.$('#rs-tl-status', host);
      if (!box) return;
      var items = [
        { label: '引擎时刻表来源', value: c.applied ? '导入文件' : '主机自建',
          cls: c.applied ? 'good' : '' },
        { label: '当前方案', value: (c.active && c.active.name) || c.importedPlanName || '—' },
        { label: '导入列车数', value: c.applied ? (c.importedTrainCount == null ? '—' : c.importedTrainCount) : '—' },
        { label: '导入停站数', value: c.applied ? (c.importedStopCount == null ? '—' : c.importedStopCount) : '—' },
        { label: '线路名（导入）', value: c.importedLineName || '—' },
        { label: '引擎实际读取的文件', value: c.timetableFile || '—', small: true }
      ];
      box.innerHTML = RSChart.kpis(items);
    }, function () { /* 状态区块失败不影响主流程 */ });
  }

  function renderPlans(files) {
    var host = document.querySelector('#view-trainline');
    var box = RSUtil.$('#rs-tl-plans', host);
    if (!box) return;
    if (!files || !files.length) {
      box.innerHTML = '<div class="empty">还没有已保存的方案。填内容 → 校验通过 → 点「应用到仿真」。</div>';
      return;
    }
    var curStem = (CURRENT && CURRENT.stem) || '';
    var h = '<table class="tbl"><thead><tr>' +
      '<th class="c">当前</th><th class="l">方案名</th><th class="c">列车</th>' +
      '<th class="c">停站</th><th class="c">上下行</th><th class="c">时刻范围</th>' +
      '<th class="c">引擎 CSV</th><th class="l">保存时间</th><th class="l">来源</th>' +
      '<th class="c">操作</th></tr></thead><tbody>';
    files.forEach(function (f) {
      var isCur = f.stem === curStem;
      h += '<tr' + (isCur ? ' class="sel"' : '') + '>' +
        '<td class="c">' + (isCur ? '✔' : '') + '</td>' +
        '<td class="l">' + RSUtil.esc(f.name || f.stem) + '</td>' +
        '<td class="c">' + (f.trainCount == null ? '—' : f.trainCount) + '</td>' +
        '<td class="c">' + (f.stopCount == null ? '—' : f.stopCount) + '</td>' +
        '<td class="c">' + (f.upTrains == null ? '—' : f.upTrains) + '/' + (f.downTrains == null ? '—' : f.downTrains) + '</td>' +
        '<td class="c">' + (f.firstTime == null ? '—' : f.firstTime) + '~' + (f.lastTime == null ? '—' : f.lastTime) + '</td>' +
        '<td class="c">' + (f.engineCsvSize ? Math.round(f.engineCsvSize / 1024) + ' KB' : '—') + '</td>' +
        '<td class="l">' + RSUtil.esc(f.savedAt || '') + '</td>' +
        '<td class="l">' + RSUtil.esc(f.source || '') + '</td>' +
        '<td class="c" style="white-space:nowrap">' +
          '<button class="tlb small" data-apply="' + RSUtil.esc(f.name || f.stem) + '">应用并运行</button> ' +
          '<button class="tlb small" data-fill="' + RSUtil.esc(f.name || f.stem) + '">回填表格</button> ' +
          '<a class="tlb small" href="' + API.trainlineFileUrl(f.name || f.stem, 'json') + '" download>JSON</a> ' +
          '<a class="tlb small" href="' + API.trainlineFileUrl(f.name || f.stem, 'engine') + '" download>引擎CSV</a> ' +
          '<button class="tlb small" data-delplan="' + RSUtil.esc(f.name || f.stem) + '">删除</button>' +
        '</td></tr>';
    });
    h += '</tbody></table>';
    box.innerHTML = h;

    RSUtil.$$('[data-apply]', box).forEach(function (b) {
      b.onclick = function () { applyAndRun(b.getAttribute('data-apply')); };
    });
    RSUtil.$$('[data-fill]', box).forEach(function (b) {
      b.onclick = function () {
        var name = b.getAttribute('data-fill');
        API.trainlineDetail(name).then(function (d) {
          if (!d || d.ok === false) { RSApp.toast('读取失败：' + ((d && d.error) || ''), true); return; }
          fillFromDoc(d.doc);
          RSApp.toast('已把「' + name + '」回填到编辑表');
        });
      };
    });
    RSUtil.$$('[data-delplan]', box).forEach(function (b) {
      b.onclick = function () {
        var name = b.getAttribute('data-delplan');
        if (!window.confirm('删除方案「' + name + '」？（不影响已跑出的数据集）')) return;
        API.trainlineDelete(name).then(function (r) {
          if (!r || r.ok === false) { RSApp.toast('删除失败：' + ((r && r.error) || ''), true); return; }
          RSApp.toast('已删除「' + name + '」');
          reloadList();
        });
      };
    });
  }

  function renderLine() {
    API.trainlineLine().then(function (r) {
      var host = document.querySelector('#view-trainline');
      var box = RSUtil.$('#rs-tl-line', host);
      if (!box || !r || r.ok === false) return;
      var line = r.line || {};
      var sts = line.stations || [];
      var h = RSChart.kpis([
        { label: '线路名', value: line.name || '—' },
        { label: '来源', value: r.source === 'imported' ? '导入线路表' : '引擎内置',
          cls: r.source === 'imported' ? 'good' : '' },
        { label: '站数', value: sts.length },
        { label: '全长（km）', value: line.totalKm == null ? '—' : line.totalKm }
      ]);
      h += '<div class="ana-note">' + RSUtil.esc(r.note || '') + '</div>';
      h += '<table class="tbl"><thead><tr>';
      sts.forEach(function (s) { h += '<th class="c">' + s.id + '</th>'; });
      h += '</tr></thead><tbody><tr>';
      sts.forEach(function (s) { h += '<td class="l">' + RSUtil.esc(s.name || '') + '</td>'; });
      h += '</tr><tr>';
      sts.forEach(function (s) { h += '<td class="c">' + (s.km == null ? '—' : s.km) + '</td>'; });
      h += '</tr></tbody></table><div class="ana-note">上排=站名，下排=里程(km)</div>';
      box.innerHTML = h;
      TableFit.scheduleAll(box);
    }, function () { });
  }

  /* ------------------------------------------------- 线路拓扑（增删车站） */
  /**
   * 画「线路拓扑」的当前状态。
   * 数据来自 GET /api/line/topology（**权威**），不用 META.stationCount ——
   * 后者读的是数据集里记录的站数，改了拓扑但还没重跑时它是旧值，
   * 直接拿它显示会让人误以为"改了没生效"。
   */
  function renderTopology() {
    var host = document.querySelector('#view-trainline');
    var box = host ? RSUtil.$('#rs-tl-topoinfo', host) : null;
    if (!box) return;
    API.lineTopology().then(function (t) {
      if (!t || t.ok === false) {
        box.innerHTML = '<div class="empty err">读拓扑失败：' +
          RSUtil.esc((t && t.error) || '未知错误') + '</div>';
        return;
      }
      var h = RSChart.kpis([
        { label: '当前站数', value: t.stationCount, cls: t.needsRun ? 'warn' : 'good',
          flag: t.needsRun ? { text: '待重跑', tone: 'warn' } : null },
        { label: '单程时分', value: t.oneWaySec + ' s' },
        { label: '数据集站数', value: t.datasetStationCount == null ? '—' : t.datasetStationCount },
        { label: '需求表', value: (t.scheduleInfo && t.scheduleInfo.remapped) ? '按比例重映射' : '引擎自带' }
      ]);
      h += '<div class="ana-note">' + RSUtil.esc(t.note || '') + '</div>';
      if (t.scheduleWarning) {
        h += '<div class="ana-note" style="color:#b45309">' + RSUtil.esc(t.scheduleWarning) + '</div>';
      }
      if (t.needsRun) {
        h += '<div class="ana-note" style="color:#b45309">拓扑已改，但**数据集还是旧站数**：' +
             '点上方「应用并重跑」，或去 ⑫ 运行引擎。</div>';
      }
      h += '<div class="ana-note">需求表：' + RSUtil.esc(t.schedule || '—') +
           '　·　默认轨迹站台：' + RSUtil.esc(t.traceStations) + '</div>';
      box.innerHTML = h;
      TableFit.scheduleAll(box);
    }, function (e) {
      box.innerHTML = '<div class="empty err">读拓扑失败：' + RSUtil.esc(e.message) + '</div>';
    });
  }

  /**
   * 应用拓扑并重跑。
   * @param {number|null} forceCount 指定站数（null = 取输入框的值）
   *
   * 为什么不复用 ⑫ 的「运行引擎」弹窗：拓扑是**粘性设置**（写进
   * data/line_topology.json，对之后所有跑引擎的路径都生效），
   * 语义与"临时改一次参数跑一把"不同，所以单独一条链路：
   * 先落拓扑 → 再用拓扑默认参数重跑 → 刷新外壳数据。
   */
  function applyTopology(forceCount) {
    var host = document.querySelector('#view-trainline');
    if (!host) return;
    var inp = RSUtil.$('#rs-tl-nstation', host);
    var box = RSUtil.$('#rs-tl-topostate', host);
    var n = (forceCount == null) ? Number(inp && inp.value) : Number(forceCount);
    if (!isFinite(n) || n < 2 || n > 64) {
      RSApp.toast('车站数必须是 2..64 的整数', true);
      return;
    }
    if (box) box.textContent = '正在应用 ' + n + ' 站拓扑…';
    API.lineTopologySet(n).then(function (r) {
      if (!r || r.ok === false) throw new Error((r && r.error) || '设置拓扑失败');
      if (inp) inp.value = r.stationCount;
      n = r.stationCount;
      if (box) box.textContent = '拓扑已设为 ' + n + ' 站，正在按新拓扑重跑引擎（约 10 秒）…';
      return API.engineRun({});
    }).then(function (r2) {
      if (!r2 || r2.ok === false) throw new Error((r2 && r2.error) || '运行引擎失败');
      if (box) box.textContent = '完成：' + n + ' 站拓扑已生效，数据集已按新拓扑重导。';
      RSApp.toast('线路拓扑已改为 ' + n + ' 站');
      // 冲突校核缓存必须失效：站数一变，C1~C7 的结论整套都变
      if (window.ViewConflict && window.ViewConflict.invalidate) window.ViewConflict.invalidate();
      return RSApp.app.loadAll(true);
    }).then(function () {
      reloadList();          // 刷新 META（站数 / 线路口径）
      renderTopology();
      renderLine();
      if (RSApp.app && RSApp.app.dispatch) RSApp.app.dispatch();
    }).catch(function (e) {
      if (box) box.textContent = '失败：' + e.message;
      RSApp.toast(e.message, true);
    });
  }

  function reloadList() {
    API.trainline().then(function (r) {
      if (!r || r.ok === false) return;
      META = r; TPL = r.templates || TPL;
      renderPlans(r.files || []);
      refreshCurrent();
    }, function () { });
  }

  /* ------------------------------------------------------------ 行为 */
  function doParse(text, source) {
    var host = document.querySelector('#view-trainline');
    var fmt = RSUtil.$('#rs-tl-fmt', host).value || null;
    var box = RSUtil.$('#rs-tl-verify', host);
    box.innerHTML = '<div class="empty">正在解析并校验…</div>';
    return API.trainlineParse({ text: text, format: fmt, name: currentName(), source: source || 'paste' })
      .then(function (r) {
        renderVerify(r);
        DRAFT = r.ok ? r.doc : null;
        // 校验通过 → 把结果同步进编辑表。
        // **必须无条件覆盖**（而不是"仅当表格为空时"）：否则用户先校验了 A 内容、
        // 又粘了 B 内容校验，表格里留着的还是 A —— 而"保存以表格为准"，
        // 于是他把 B 校验通过之后保存下去的是 A（实测踩过这类错配）。
        // 覆盖是可逆的：表格上方的「当前保存来源」会实时说明，且提供了"从当前导入回填"。
        if (r.ok && r.doc && r.doc.trains) fillFromDoc(r.doc);
        RSApp.log('线路/列车导入校验：' + (r.ok ? '通过' : '未通过') +
                  '（列车 ' + ((r.summary || {}).trainCount || 0) + '，停站 ' +
                  ((r.summary || {}).stopCount || 0) + '，错误 ' + (r.errorTotal || 0) +
                  '，警告 ' + (r.warnTotal || 0) + '）', r.ok ? 'info' : 'warn');
        RSApp.toast(r.ok ? '校验通过' : ('校验未通过：' + (r.errorTotal || 0) + ' 条错误'), !r.ok);
        return r;
      }, function (e) {
        box.innerHTML = '<div class="empty err">请求失败：' + RSUtil.esc(e.message) + '</div>';
        return null;
      });
  }

  function saveFromText(text, source) {
    var host = document.querySelector('#view-trainline');
    return API.trainlineSave({ text: text, format: RSUtil.$('#rs-tl-fmt', host).value || null,
                               name: currentName(), source: source || 'paste' })
      .then(function (r) {
        if (!r || r.ok === false) {
          RSApp.toast('保存失败：' + ((r && r.error) || '未知错误'), true);
          // 保存失败时把校验结果也刷出来，让用户看到到底卡在哪一条
          if (r && r.errors) {
            renderVerify({ ok: false, errors: r.errors, warnings: r.warnings || [],
                           errorTotal: r.errors.length, format: 'validate' });
          } else if (r) {
            renderVerify({ ok: false, error: r.error, errors: [r.error], warnings: [] });
          }
          return r;
        }
        RSApp.toast('已应用到仿真：「' + ((r.summary || {}).name || '') + '」');
        RSApp.log('线路/列车导入已保存：' + r.json + ' → 引擎 CSV ' + r.csv, 'info');
        reloadList();
        return r;
      });
  }

  function saveFromTable() {
    var doc;
    try {
      doc = tableToDoc();
    } catch (e) {
      RSApp.toast('表格有误：' + e.message, true);
      return Promise.resolve(null);
    }
    return API.trainlineSave({ doc: doc, name: currentName(), source: 'manual-table' })
      .then(function (r) {
        if (!r || r.ok === false) {
          RSApp.toast('保存失败：' + ((r && r.error) || '未知错误'), true);
          if (r && r.errors) {
            renderVerify({ ok: false, errors: r.errors, warnings: r.warnings || [],
                           errorTotal: r.errors.length, format: 'manual-table' });
          }
          return r;
        }
        RSApp.toast('已应用到仿真：「' + ((r.summary || {}).name || '') + '」');
        RSApp.log('手工编辑的班次表已保存：' + r.json, 'info');
        reloadList();
        return r;
      }, function (e) {
        RSApp.toast('保存请求失败：' + e.message, true);
        return null;
      });
  }

  /**
   * 应用并运行 = 保存 → 立刻按导入时刻表跑一次引擎。
   * 之所以做成一个按钮：导入功能的价值就在"跑出来"，
   * 拆成两步会让第一次用的人停在"已保存但不知道下一步做什么"。
   */
  function applyAndRun(stem) {
    var host = document.querySelector('#view-trainline');
    var out = RSUtil.$('#rs-tl-runout', host);
    var sec = Number(RSUtil.$('#rs-tl-sec', host).value) || 900;
    out.textContent = '正在按导入时刻表运行引擎（' + sec + ' s 仿真时长）…\n';
    RSApp.toast('引擎运行中…');
    API.trainlineApply({ stem: stem, params: runParams() }).then(function (r) {
      if (!r || r.ok === false) {
        out.textContent += '✘ 失败：' + ((r && r.error) || '未知错误') + '\n';
        RSApp.toast('运行失败：' + ((r && r.error) || ''), true);
        return;
      }
      out.textContent += '✔ 完成 · 用时 ' + r.elapsed + 's · 时刻表 ' + r.timetableFile + '\n' +
                         (r.note || '') + '\n' + (r.output || '') + '\n';
      RSApp.toast('已按导入时刻表跑完（' + r.elapsed + 's）');
      // 数据集被整体替换 → 让全局快照与各视图缓存失效（与 viewScenario 同口径）
      RSApp.loadAll(true);
      if (window.ViewConflict && ViewConflict.invalidate) ViewConflict.invalidate();
      reloadList();
      renderLine();
    }, function (e) {
      out.textContent += '✘ ' + e.message + '\n';
      RSApp.toast('运行失败：' + e.message, true);
    });
  }

  function runParams() {
    var host = document.querySelector('#view-trainline');
    var g = function (id) { var e = RSUtil.$('#' + id, host); return e ? e.value : ''; };
    var p = {
      simSeconds: Number(g('rs-tl-sec')) || 900,
      stageSeconds: Number(g('rs-tl-stage')) || 900,
      traceStations: g('rs-tl-ts') || '1',
      traceFrom: Number(g('rs-tl-tf')) || 0,
      traceTo: Number(g('rs-tl-tt')) || 300,
      traceStep: 1,
      seriesStep: 10,
      groupMode: 1
    };
    return p;
  }

  /* ------------------------------------------------------------ 事件绑定 */
  function bind() {
    var host = document.querySelector('#view-trainline');
    if (!host) return;

    // 选文件：读成文本填入 textarea（**不做任何解析**，让用户先看到原文再决定）
    var fi = RSUtil.$('#rs-tl-file', host);
    if (fi) {
      fi.onchange = function () {
        var f = fi.files && fi.files[0];
        if (!f) return;
        var rd = new FileReader();
        rd.onload = function () {
          FILE_TEXT = String(rd.result || '');
          RSUtil.$('#rs-tl-text', host).value = FILE_TEXT;
          var info = RSUtil.$('#rs-tl-fileread', host);
          if (info) info.textContent = '已读取 ' + f.name + '（' + FILE_TEXT.length + ' 字符）';
          // 文件名（去掉扩展名）作为方案名默认值：从文件导入时这是最自然的命名
          var nm = RSUtil.$('#rs-tl-name', host);
          if (nm && (!nm.value || nm.value === '_导入方案')) {
            nm.value = f.name.replace(/\.[^.]+$/, '') || '_导入方案';
          }
          RSApp.toast('已读取文件，点「解析并校验」');
        };
        rd.onerror = function () { RSApp.toast('读取文件失败', true); };
        rd.readAsText(f, 'utf-8');
      };
    }

    var btnParse = RSUtil.$('#rs-tl-parse', host);
    if (btnParse) btnParse.onclick = function () {
      var txt = RSUtil.$('#rs-tl-text', host).value;
      if (!txt) { RSApp.toast('请先选择文件或粘贴内容', true); return; }
      doParse(txt, FILE_TEXT !== null ? 'file' : 'paste');
    };

    // 线路拓扑：应用（取输入框） / 恢复 20 站
    var btnTopo = RSUtil.$('#rs-tl-topoapply', host);
    if (btnTopo) btnTopo.onclick = function () { applyTopology(null); };
    var btnTopo20 = RSUtil.$('#rs-tl-topo20', host);
    if (btnTopo20) btnTopo20.onclick = function () { applyTopology(20); };

    var btnTpl = RSUtil.$('#rs-tl-tpl', host);
    if (btnTpl) btnTpl.onclick = function () {
      if (!TPL) { RSApp.toast('模板尚未加载', true); return; }
      RSUtil.$('#rs-tl-text', host).value = TPL.csv;
      FILE_TEXT = null;
      doParse(TPL.csv, 'template');
    };
    var t2 = RSUtil.$('#rs-tl-tpl2', host);
    if (t2) t2.onclick = function () {
      if (!TPL) return;
      RSUtil.$('#rs-tl-text', host).value = TPL.csv; FILE_TEXT = null; doParse(TPL.csv, 'template');
    };
    var tw = RSUtil.$('#rs-tl-tplw', host);
    if (tw) tw.onclick = function () {
      if (!TPL) return;
      RSUtil.$('#rs-tl-text', host).value = TPL.csvWide; FILE_TEXT = null; doParse(TPL.csvWide, 'template');
    };
    var tj = RSUtil.$('#rs-tl-tplj', host);
    if (tj) tj.onclick = function () {
      if (!TPL) return;
      RSUtil.$('#rs-tl-text', host).value = TPL.json; FILE_TEXT = null; doParse(TPL.json, 'template');
    };

    // 表格操作
    var add = RSUtil.$('#rs-tl-add', host);
    if (add) add.onclick = function () {
      var maxId = 0;
      ROWS.forEach(function (r) { if (Number(r.trainID) > maxId) maxId = Number(r.trainID); });
      ROWS.push({ trainID: maxId + 1, direction: 1, capacity: 2000, cars: 4, times: '' });
      renderRows();
    };
    var addp = RSUtil.$('#rs-tl-addpair', host);
    if (addp) addp.onclick = function () {
      var maxId = 0;
      ROWS.forEach(function (r) { if (Number(r.trainID) > maxId) maxId = Number(r.trainID); });
      var N = (META && META.stationCount) || 20;
      // 生成一对上下行样板（站站停、每站 150 s 区间 + 30 s 停站），只作为起点供改写
      var up = [], dn = [];
      for (var i = 1; i <= 4; i++) {
        up.push(i + ':' + ((i - 1) * 180) + '/' + ((i - 1) * 180 + 30));
      }
      for (var j = 4; j >= 1; j--) {
        dn.push(j + ':' + ((4 - j) * 180 + 200) + '/' + ((4 - j) * 180 + 230));
      }
      ROWS.push({ trainID: maxId + 1, direction: 1, capacity: 2000, cars: 4, times: up.join(' ') });
      ROWS.push({ trainID: maxId + 2, direction: -1, capacity: 2000, cars: 4, times: dn.join(' ') });
      renderRows();
    };
    var ff = RSUtil.$('#rs-tl-fillfrom', host);
    if (ff) ff.onclick = function () {
      // 优先用"表格对应的最近一次校验结果"，否则读当前生效方案
      if (DRAFT && DRAFT.trains) { fillFromDoc(DRAFT); RSApp.toast('已从最近一次校验结果回填'); return; }
      var nm = (CURRENT && CURRENT.stem) || (CURRENT && CURRENT.importedPlanName);
      if (!nm) { RSApp.toast('当前没有已保存的方案可回填', true); return; }
      API.trainlineDetail(nm).then(function (d) {
        if (!d || d.ok === false) { RSApp.toast('读取失败', true); return; }
        fillFromDoc(d.doc); RSApp.toast('已从当前生效方案回填');
      });
    };
    var clr = RSUtil.$('#rs-tl-clear', host);
    if (clr) clr.onclick = function () {
      if (!window.confirm('清空编辑表格？')) return;
      ROWS = []; renderRows();
    };

    // 应用 / 运行
    /**
     * 「应用到仿真」与「运行」的**数据来源规则**（本视图最容易搞错的地方，因此写在代码里）：
     *   · 编辑表格非空 → 一律以**表格**为准。
     *     理由：用户一旦往表格里填了东西，那就是他正在编辑的成果；
     *     此时若因为"文本框里还留着模板原文"而按文本框保存，就会出现
     *     "我改了表格却没生效"（实测踩过：改了定员 1600，跑出来还是 2000）。
     *   · 编辑表格为空 → 用文本框原文（文件/粘贴路径）。
     * 当前实际采用哪一份，会实时显示在表格上方的「当前保存来源」里。
     */
    function saveByRule() {
      var txt = RSUtil.$('#rs-tl-text', host).value;
      if (ROWS.length) return saveFromTable();
      if (txt) return saveFromText(txt, FILE_TEXT !== null ? 'file' : 'paste');
      RSApp.toast('没有可保存的内容：请粘贴/选择文件，或在编辑表格里加一行', true);
      return Promise.resolve(null);
    }

    var sv = RSUtil.$('#rs-tl-save', host);
    if (sv) sv.onclick = function () { saveByRule(); };
    var run = RSUtil.$('#rs-tl-run', host);
    if (run) run.onclick = function () {
      // "运行"的语义是"把我现在这份跑出来"：先按同一规则保存，再按导入时刻表运行
      Promise.resolve(saveByRule()).then(function (r) {
        if (!r || !r.ok) { RSApp.toast('先通过校验并保存才能运行', true); return; }
        applyAndRun(r.stem);
      });
    };

    renderLine();
  }

  /* 供别的视图调用：把"某份已保存方案"直接应用并运行（例如从 ⑧ 运行图跳过来） */
  view.applyAndRun = applyAndRun;
  view.reload = reloadList;
  return view;
})();
