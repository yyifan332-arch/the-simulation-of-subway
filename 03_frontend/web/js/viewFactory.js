/* ============================================================================
   viewFactory.js —— 「列表 + 详情」视图原型工厂（A 原型）
   ----------------------------------------------------------------------------
   【要解决的问题】
     本工作台有 7 个「左边列表、右边详情」型视图（④乘客 ⑤分组 ⑥站台动画 ⑦时刻表
     ⑨车站 ⑭冲突 ⑮算法）。如果把「选中高亮 / 空态 / 加载态 / 错误态 / 查询解析 / 详情
     异步取数」这些骨架在每个视图里各写一遍，就会有 7 份几乎相同的代码。
     本工厂把骨架收口，视图只需要实现 3 个纯渲染回调。

   【视图需要提供的配置】（cfg 字段）
     key           视图键（与 RSLayout 视图表一致）
     listEl        列表容器选择器（如 '#v-passenger-list'）
     detailEl      详情容器选择器
     searchEl      可选：搜索框选择器（回车触发 load）
     filterEl      可选：筛选下拉选择器（change 触发 load）
     buttonEl      可选：「查询」按钮选择器（click 触发 load）
     chartEl       可选：需要在切换时重新计算尺寸的容器选择器
     onSize(el)    可选：尺寸变化回调（视图重画图表用）
     resolve(q)    可选：把搜索框原始文本转成后端可用的查询参数对象
     fetchList(app, q, f)  必填：返回 Promise<{rows|list, ...meta}>
     fetchDetail(app, id)  可选：返回 Promise<详情对象>；省略则详情直接用列表行
     renderList(listEl, rows, sel, meta)   必填：渲染左侧列表（行必须带 class="ld-row" 与 data-id）
     renderDetail(detailEl, data, localRow) 必填：渲染右侧详情
     idOf(row)     必填：从列表行取主键
     idType        'number' 时选中值转数字（引擎主键多为整数）
     emptyList / emptyDetail  可选：自定义空态文案
     alwaysReload  可选：每次切回该视图都重新取数（默认复用已有 _rows）

   【与上一版前端的差别】（因为后端是批处理引擎，不可轮询、也不可被指令修改）
     · 去掉 2s 节流自动轮询，改为「事件驱动 load()」——仅在切换视图/改筛选/回车/点查询时取数；
     · fetchList/fetchDetail 保留异步语义（仍走 API 层），但不再有定时器，
       因此 onHide 无需清理任何资源。
   ============================================================================ */
window.RSViewFactory = (function () {

  /**
   * 生成一个「列表 + 详情」视图实例。
   * @param {Object} cfg 视图配置，字段见文件头注释
   * @returns {Object} 视图实例，必须实现 RSLayout 约定的生命周期：
   *   onConfig(app)  首次进入时调用一次（用于绑定 DOM 事件，且保证只绑一次）
   *   onShow(app)    每次切到本视图时调用（决定取数还是直接用缓存重绘）
   *   onHide()       每次离开本视图时调用（本原型无定时器，故为空实现）
   *   setSize(app)   面板尺寸变化时调用（转调 cfg.onSize）
   *   render()       由布局统一触发的重绘入口（数据不变化，故为空实现）
   */
  function listDetail(cfg) {
    var view = {
      key: cfg.key,
      _bound: false,      // 事件是否已绑定（onConfig 可能被调用多次，用此标志防重复绑定）
      _rows: [],          // 最近一次取回的列表数据（切回视图时可直接复用，避免重复请求）
      _sel: null,         // 当前选中项的主键
      _loading: false,    // 取数中标志（防止回车狂按造成并发请求）
      _lastErr: null,     // 最近一次列表加载错误（供视图或日志展示）

      /**
       * 首次装配：缓存 app 引用并绑定 DOM 事件。
       * @param {Object} app 主控对象（main.js 暴露的 RSMain，含 log/toast 等）
       * @returns {void}
       * 幂等：第二次调用直接 return，因此视图反复切换不会累积事件监听。
       */
      onConfig: function (app) {
        this.app = app;
        if (this._bound) return;
        this._bound = true;
        var self = this;

        // 三个可选的交互入口：任意一个变化都意味着「查询条件变了」，要清空选中并重取
        var searchEl = cfg.searchEl ? document.querySelector(cfg.searchEl) : null;
        var filterEl = cfg.filterEl ? document.querySelector(cfg.filterEl) : null;
        var btn = cfg.buttonEl ? document.querySelector(cfg.buttonEl) : null;

        if (searchEl) {
          // 搜索框用回车触发（不做 input 实时搜索：后端筛选要读 8MB 的 passengers.json，太贵）
          searchEl.addEventListener('keydown', function (e) {
            if (e.key === 'Enter' || e.keyCode === 13) { self._sel = null; self.load(true); }
          });
        }
        if (filterEl) {
          filterEl.addEventListener('change', function () { self._sel = null; self.load(true); });
        }
        if (btn) btn.addEventListener('click', function () { self._sel = null; self.load(true); });
      },

      /**
       * 切到本视图时调用。
       * @param {Object} app 主控对象
       * @returns {void}
       * 策略：已有数据且未声明 alwaysReload → 直接用缓存重绘（切视图即时响应，不闪加载态）；
       *       否则重新取数（首次进入、或筛选条件已被改动的视图）。
       */
      onShow: function (app) {
        this.app = app;
        this.setSize(app);
        if (!this._rows.length || cfg.alwaysReload) this.load();
        else this.paint();
      },

      /** 离开视图：本原型没有定时器/订阅，无需清理（保留钩子以符合统一生命周期） */
      onHide: function () { /* 无定时器，无需清理 */ },

      /**
       * 尺寸变化处理：把容器交给视图自己的 onSize 回调（图表宽度需要跟随面板宽度重算）。
       * @returns {void}
       */
      setSize: function () {
        var el = cfg.chartEl ? document.querySelector(cfg.chartEl) : null;
        if (el && cfg.onSize) cfg.onSize(el);
      },

      /** 布局统一重绘入口：数据不变化，渲染由 load() 触发，故为空实现 */
      render: function () { /* 数据不变化，渲染由 load() 触发 */ },

      /**
       * 取列表数据并绘制。
       * @param {boolean} [force] 兼容旧签名：恒为重取（当前实现不做「无变化则跳过」的优化）
       * @returns {void}
       * 并发保护：_loading 为真时直接丢弃本次调用。
       * 错误三分法：
       *   · res 为空或 res.ok === false → 业务软失败，展示 res.error 文案；
       *   · Promise reject → 网络/超时错误，展示 err.message；
       *   · 正常 → 缓存 rows、默认选中第一项、调用 paint()。
       */
      load: function (force) {
        var self = this;
        if (this._loading) return;
        this._loading = true;
        // 读取当前查询条件（元素可能不存在，故用 || {} 兜底）
        var q = cfg.searchEl ? (document.querySelector(cfg.searchEl) || {}).value : '';
        var f = cfg.filterEl ? (document.querySelector(cfg.filterEl) || {}).value : '';
        // resolve 把「用户输入文本」规范化成参数（例如把站名转站号、把区间文本拆成 lo-hi）
        var qq = cfg.resolve ? cfg.resolve(q) : q;

        var listEl = document.querySelector(cfg.listEl);
        if (listEl) listEl.innerHTML = '<div class="empty">正在加载…</div>';

        Promise.resolve(cfg.fetchList(this.app, qq, f)).then(function (res) {
          self._loading = false;
          if (!res || res.ok === false) {
            self._lastErr = (res && res.error) || '加载失败';
            if (listEl) listEl.innerHTML = '<div class="empty err">' + RSUtil.esc(self._lastErr) + '</div>';
            return;
          }
          // 兼容两种返回结构：{rows:[...]} 或 {list:[...]}
          self._rows = res.rows || res.list || [];
          self._meta = res;         // 透传给 renderList/renderDetail 的元信息（总数、截断标志等）
          // 默认选中第一项
          if (!self._sel && self._rows.length) self._sel = cfg.idOf(self._rows[0]);
          self.paint();
        }, function (err) {
          self._loading = false;
          self._lastErr = err.message || String(err);
          if (listEl) listEl.innerHTML = '<div class="empty err">' + RSUtil.esc(self._lastErr) + '</div>';
        });
      },

      /**
       * 用当前 _rows / _sel 重绘列表与详情（不发网络请求，除详情需要单独取数时）。
       * @returns {void}
       * 列表约定：渲染回调产出的每一行必须带 class="ld-row" 与 data-id，本函数据此
       *           统一挂点击事件；点击后更新 _sel 并再次 paint()。
       * 详情取数：若配置了 cfg.fetchDetail，则每次选中都异步取完整详情；
       *           否则直接用列表里的那一行（列表字段已够用时省一次请求）。
       */
      paint: function () {
        var self = this;
        var listEl = document.querySelector(cfg.listEl);
        var detailEl = document.querySelector(cfg.detailEl);
        if (listEl) {
          if (!this._rows.length) {
            listEl.innerHTML = '<div class="empty">' + RSUtil.esc(cfg.emptyList || '无数据') + '</div>';
          } else {
            cfg.renderList(listEl, this._rows, this._sel, this._meta);
            // 渲染后统一绑定行点击：行只要遵守 .ld-row + data-id 约定即可，视图无需自己绑
            RSUtil.$$('.ld-row', listEl).forEach(function (row) {
              row.addEventListener('click', function () {
                self._sel = row.getAttribute('data-id');
                if (cfg.idType === 'number') self._sel = Number(self._sel);   // 保持与 idOf 返回类型一致
                self.paint();
              });
            });
          }
        }
        if (detailEl) {
          if (this._sel === null || this._sel === undefined) {
            detailEl.innerHTML = '<div class="empty">' + RSUtil.esc(cfg.emptyDetail || '请从左侧列表选择一项') + '</div>';
            return;
          }
          // 先在已加载的列表里找到对应行（作为「本地兜底数据」传给 renderDetail）
          var local = null;
          for (var i = 0; i < this._rows.length; i++) {
            if (String(cfg.idOf(this._rows[i])) === String(this._sel)) { local = this._rows[i]; break; }
          }
          if (cfg.fetchDetail) {
            detailEl.innerHTML = '<div class="empty">正在加载详情…</div>';
            Promise.resolve(cfg.fetchDetail(this.app, this._sel)).then(function (res) {
              if (!res || res.ok === false) {
                detailEl.innerHTML = '<div class="empty err">' + RSUtil.esc((res && res.error) || '详情加载失败') + '</div>';
                return;
              }
              // 第三个参数 local 让视图能在「远端详情缺字段」时回退用列表行，避免详情空白
              cfg.renderDetail(detailEl, res, local);
              // 详情里可能有宽表，渲染后统一排队做一次宽度适配（见 TableFit）
              TableFit.scheduleAll(detailEl);
            }, function (err) {
              detailEl.innerHTML = '<div class="empty err">' + RSUtil.esc(err.message || String(err)) + '</div>';
            });
          } else {
            cfg.renderDetail(detailEl, local, local);
            TableFit.scheduleAll(detailEl);
          }
        }
      }
    };

    return view;
  }

  /* 目前只提供 listDetail 一种原型（其余视图为「整页分析型」，直接实现生命周期即可） */
  return { listDetail: listDetail };
})();
