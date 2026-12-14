# -*- coding: utf-8 -*-
"""
app.py —— 新前端的唯一 HTTP 入口（Flask）

设计沿革（对齐上一版前端的架构约定）：
  · 服务端是唯一 HTTP 入口，前端不直接读文件（除 file:// 静态回退）
  · 路由命名 /api/<域>/<动作>
  · 统一异常返回 {"ok":false,"error":…}
  · 分析类结果按「数据版本（mtime+size）」缓存，多视图同刻只算一次
  · 大文件（passengers/series/trace）走独立切片接口，主轮询接口不携带明细

与上一版的根本差异：**后端不可被实时指令修改**（test01 无 IPC）。
所以这里没有 500ms 状态轮询接口，取而代之的是「数据版本 + 按需加载 + 回放」。
"""
import io
import json
import os
import sys
import traceback

from flask import Flask, jsonify, request, send_from_directory, Response, abort, redirect

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import engine_host as EH
import analysis as AN
import demand as DM
import trainline as TR
import report as RP
import snapshots as SS

BASE = EH.BASE
WEB = os.path.join(BASE, 'web')

app = Flask(__name__, static_folder=None)
# Flask ≥2.3 用 app.json.ensure_ascii（旧键 JSON_AS_ASCII 已移除）；这里两种都设，兼容运行
app.config['JSON_AS_ASCII'] = False
app.json.ensure_ascii = False
app.config['SEND_FILE_MAX_AGE_DEFAULT'] = 0


# ---------------------------------------------------------------------------
# 静态资源（前端）
# ---------------------------------------------------------------------------
def _asset_version():
    v = 0
    for root, _dirs, files in os.walk(WEB):
        for f in files:
            try:
                v = max(v, int(os.stat(os.path.join(root, f)).st_mtime))
            except OSError:
                pass
    return str(v)


def _legacy_page():
    # 旧版 21 视图（/legacy/）。注入 <base href="/">，让 css/、js/ 仍从站点根解析。
    with io.open(os.path.join(WEB, 'index.html'), 'r', encoding='utf-8') as f:
        html = f.read()
    if '<base ' not in html:
        html = html.replace('<head>', '<head>\n<base href="/">', 1)
    asset_v = _asset_version()
    html = html.replace('__ASSET_V__', asset_v)

    # ---- 资源版本 + 自愈守卫 ----
    # RSBoot 需要版本串才能给 16 个视图脚本也加上 ?v=（原来只从 location.search 取，
    # 而页面地址没有查询串，导致视图脚本永远无版本、可被永久缓存）。
    # 另外加一个"自愈"：本页版本若落后于服务器，就用一个**全新 URL** 重新加载 ——
    # 新 URL 浏览器必然没缓存过，从而绕开"旧 HTML 被缓存 → 永远看不到新版本"的死锁。
    html = html.replace('<script src="js/util.js',
                        '<script>window.__TF_ASSET_V__=' + json.dumps(str(asset_v)) + ';'
                        '(function(){try{'
                        'fetch("/api/version",{cache:"no-store"})'
                        '.then(function(r){return r.json()})'
                        '.then(function(j){'
                        'if(j&&j.assetV&&String(j.assetV)!==String(window.__TF_ASSET_V__)){'
                        'console.warn("[自愈] 页面版本 "+window.__TF_ASSET_V__+" 落后于服务器 "+j.assetV+"，强制重新加载");'
                        'location.replace(location.pathname+"?v="+j.assetV);}});'
                        '}catch(e){}})();</script>\n<script src="js/util.js')

    # ---- 首屏数据内联（__TF_BOOT__）----
    # 目的：让外壳与总览/车站/数据集状态**首帧即完整**，不必等一轮异步请求；
    # 其余大文件（passengers/series/trace）仍走按需接口。
    boot = {}
    ov = EH.overview()
    if ov.get('ok'):
        boot['overview'] = ov
    st = EH.station_list()
    if st.get('ok'):
        boot['stations'] = st
    boot['traces'] = EH.trace_index()
    cap = {'capability': [{'feature': f, 'support': s, 'evidence': e} for f, s, e in EH.C_CAPABILITY]}
    boot['capability'] = cap
    try:
        h = EH.health()
        boot['health'] = h
    except Exception:
        pass
    if boot:
        payload = json.dumps(boot, ensure_ascii=False).replace('</', '<\\/')
        html = html.replace('<script src="js/util.js',
                            '<script>window.__TF_BOOT__=' + payload + ';</script>\n<script src="js/util.js')
    # **必须显式禁止缓存本页**：它是普通字符串响应（不是 send_file），
    # SEND_FILE_MAX_AGE_DEFAULT 对它无效，浏览器会按启发式规则缓存一段时间。
    # 一旦 index.html 被缓存，页内所有 `js/xxx.js?v=<mtime>` 的版本串就被钉死在旧值上，
    # 用户刷新也会一直跑到旧 JS —— 表现为"我改了代码但界面没变 / 点了没反应"。
    # 资源本身仍可长缓存（版本串会随文件 mtime 变化），这里只禁首页 HTML。
    return Response(html, mimetype='text/html; charset=utf-8',
                    headers={'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
                             'Pragma': 'no-cache', 'Expires': '0'})


@app.route('/api/version')
def api_version():
    """返回当前资源版本串（web/ 目录最新 mtime），供页面自愈比对。"""
    return ok(assetV=_asset_version())


@app.route('/')
def index():
    """ORBIT（新版，单屏三工作区）。资源统一由 <base href="/next/"> 解析。"""
    return send_from_directory(os.path.join(WEB, 'next'), 'index.html', max_age=0)


@app.route('/legacy')
def legacy_redirect():
    return redirect('/legacy/', code=302)


@app.route('/legacy/')
def legacy_index():
    """旧版 21 视图，保留到新版补齐；入口 /legacy/。"""
    return _legacy_page()


@app.route('/next')
@app.route('/next/')
def next_redirect():
    """旧书签 /next/ 直接回到新版根路径。"""
    return redirect('/', code=302)


@app.route('/<path:path>')
def static_files(path):
    full = os.path.join(WEB, path)
    if os.path.isfile(full):
        return send_from_directory(WEB, path)
    abort(404)


# ---------------------------------------------------------------------------
# 统一错误处理
# ---------------------------------------------------------------------------
@app.errorhandler(Exception)
def on_error(e):
    code = getattr(e, 'code', 500)
    if code == 404:
        return jsonify({'ok': False, 'error': '未找到：%s' % request.path}), 404
    return jsonify({'ok': False, 'error': str(e), 'path': request.path,
                    'trace': traceback.format_exc()[-2000:]}), (code if isinstance(code, int) else 500)


def ok(**kw):
    kw['ok'] = True
    return jsonify(kw)


def fail(msg, code=200):
    return jsonify({'ok': False, 'error': msg}), code


# ---------------------------------------------------------------------------
# 健康检查（"不会说谎"：如实报告引擎/编译器/数据是否真的可用）
# ---------------------------------------------------------------------------
@app.route('/api/health')
def api_health():
    return jsonify(EH.health())


@app.route('/api/capability')
def api_capability():
    return ok(capability=[{'feature': f, 'support': s, 'evidence': e}
                          for f, s, e in EH.C_CAPABILITY])


# ---------------------------------------------------------------------------
# 引擎与数据
# ---------------------------------------------------------------------------
@app.route('/api/engine/info')
def api_engine_info():
    comp = EH.health().get('composition')
    return ok(
        # [nt] 单后端：新 test01 一个 exe 出全部 19 键；yyf 已退役，仅保留只读信息。
        backend='nt',
        yyf=EH.YYF,
        yyfExists=EH.yyf_exists(),
        retired=True,
        datasetEngine=((EH.dataset(silent=True) or {}).get('meta') or {}).get('engine'),
        test01=EH.TEST01,
        test01Exists=EH.test01_exists(),
        harnesses={
            'single': {'src': EH._stat(EH.HARNESS_SRC), 'exe': EH._stat(EH.HARNESS_EXE),
                       'backend': 'nt', 'includes': [os.path.basename(x) for x in EH.NT_INCLUDES]},
        },
        profile=EH.nt_profile(),
        compiler=EH.find_compiler(),
        harnessSource=EH._stat(EH.HARNESS_SRC),
        harnessExe=EH._stat(EH.HARNESS_EXE),
        composition=comp,
        artifacts=EH.artifacts(),
        executables=EH.executables(),
        dataDir=EH.DATA,
        dataset=EH._stat(os.path.join(EH.DATA, 'dataset.json')),
        traces=EH.trace_index(),
        files=EH.data_files(),
        snapshots=SS.list_all().get('snapshots') or [],
    )


@app.route('/api/composition')
def api_composition():
    """[nt] 单后端：没有合并层。返回「本次未生效参数」与数据来源。"""
    ds = EH.dataset(silent=True) or {}
    m = ds.get('meta') or {}
    c = ds.get('config') or {}
    return jsonify({
        'ok': True,
        'mode': 'single',
        'backend': 'nt',
        'status': 'ok' if ds else 'none',
        'engine': m.get('engine'),
        'engineVersion': m.get('engineVersion'),
        'dataset': {'simSeconds': m.get('simSeconds'), 'stationCount': m.get('stationCount')},
        'sources': {
            'line': (c.get('line') or {}).get('source'),
            'train': (c.get('train') or {}).get('source'),
        },
        'notApplied': (ds.get('scenario') or {}).get('notApplied') or {},
    })


# ---------------------------------------------------------------------------
# 统一报告（由合并后的 dataset.json 生成，不读后端遗留 txt）
# ---------------------------------------------------------------------------
@app.route('/api/report')
def api_report():
    """format=json（默认）| txt | md | csv。txt/md/csv 直接做页面预览。"""
    fmt = (request.args.get('format') or 'json').lower()
    if fmt in ('txt', 'md', 'csv'):
        mime = {'txt': 'text/plain',
                'md': 'text/markdown',
                'csv': 'text/csv'}[fmt]
        return Response(RP.text(fmt), mimetype=mime,
                        headers={'Cache-Control': 'no-store'})
    return jsonify(RP.get())


@app.route('/api/report/export')
def api_report_export():
    """下载报告：txt | md | csv。文件名带 engine / 时长 / 时间戳，避免互相覆盖。"""
    fmt = (request.args.get('format') or 'txt').lower()
    if fmt not in ('txt', 'md', 'csv'):
        return fail('不支持的格式：%s（可用：txt, md, csv）' % fmt, 400)
    mime = {'txt': 'text/plain',
            'md': 'text/markdown',
            'csv': 'text/csv'}[fmt]
    body = RP.text(fmt)
    name = RP.filename(fmt)
    return Response(body, mimetype=mime, headers={
        'Content-Disposition': 'attachment; filename="%s"' % name,
        'Cache-Control': 'no-store',
    })


@app.route('/api/report/diff')
def api_report_diff():
    baseline_id = request.args.get('baselineId')
    if baseline_id:
        return jsonify(SS.compare(baseline_id))
    return jsonify(RP.diff())


@app.route('/api/snapshots', methods=['GET', 'POST'])
def api_snapshots():
    if request.method == 'POST':
        return jsonify(SS.create(request.get_json(silent=True) or {}))
    return jsonify(SS.list_all())


@app.route('/api/snapshots/<snapshot_id>', methods=['GET', 'DELETE'])
def api_snapshot(snapshot_id):
    if request.method == 'DELETE':
        return jsonify(SS.delete(snapshot_id))
    return jsonify(SS.get(snapshot_id))


@app.route('/api/data-state')
def api_data_state():
    ds = EH.dataset(silent=True) or {}
    meta = ds.get('meta') or {}
    stats = ds.get('stats') or {}
    flow = ds.get('flow') or {}
    traces = EH.trace_index()

    def state(value, zero_ok=True):
        if value is None:
            return 'not_collected'
        if value == 0 and zero_ok:
            return 'zero'
        return 'available'

    return ok(states={
        'waitingSeries': state((ds.get('series') or {}).get('data', {}).get('waiting')),
        'waitPeak': state((ds.get('stationFlow') or {}).get('waitPeak')),
        'abandonReasons': state(flow.get('abandonReasons')),
        'groups': state((ds.get('groups') or {}).get('list')),
        'perturbations': state(ds.get('perturbLog')),
        'traces': 'available' if traces else 'not_collected',
        'compareBaseline': state((RP.get().get('baseline') or {}).get('exists')),
    }, engine=meta.get('engine'), generatedAt=meta.get('generatedAt'))


@app.route('/api/report/source')
def api_report_source():
    """后端原生报告原文（附录）：backend=yyf|test01。缺失也返回 ok:false，不抛 400。"""
    return jsonify(RP.source(request.args.get('backend') or 'yyf'))


@app.route('/api/backends')
def api_backends():
    """[nt] 单后端：只有一个在役后端；yyf 以 retired 形式保留只读信息。"""
    return ok(backends=[
        {
            'id': 'nt', 'role': 'passenger+operations', 'label': '单后端 · test01 v2 (nt)',
            'root': EH.TEST01, 'include': os.path.join(EH.TEST01, 'include'),
            'host': EH.HARNESS_SRC, 'exe': EH.HARNESS_EXE,
            'dataDir': EH.DATA,
            'exists': EH.test01_exists(), 'exeExists': os.path.isfile(EH.HARNESS_EXE),
            'retired': False,
        },
        {
            'id': 'yyf', 'role': 'retired', 'label': '已退役 · yyf',
            'root': EH.YYF, 'include': os.path.join(EH.YYF, 'include'),
            'host': os.path.join(EH.YYF, 'src', 'main.cpp'), 'exe': '',
            'dataDir': '',
            'exists': EH.yyf_exists(), 'exeExists': False,
            'retired': True,
        },
    ], mode='single',
       note='新 test01 一个进程同时出乘客侧与运营侧，不再有合并层；'
            '场景参数里本后端没有入口的那些，记在 composition.notApplied。')


@app.route('/api/engine/build', methods=['POST'])
def api_engine_build():
    return jsonify(EH.build_harness())


@app.route('/api/engine/run', methods=['POST'])
def api_engine_run():
    params = request.get_json(silent=True) or {}
    r = EH.run_engine(params)
    return jsonify(r)


# ---------------------------------------------------------------------------
# 实时调控（T 生效的全量重跑）
# ---------------------------------------------------------------------------
# 与 /api/engine/run 的区别：这里不是"直接给一整套参数"，
# 而是 { t, actions } —— 后端拿**基线场景的启动参数**，把动作翻译成引擎参数
# （--headway-plan 的 "<T>:<新间隔>" 分段 / --platform-capacity / --turnback-time），
# 再从 0 重跑全程，并与基线逐指标对比。**不是断点续算**（内核无状态快照）。
@app.route('/api/control/state')
def api_control_state():
    return jsonify(EH.control_state())


@app.route('/api/control/apply', methods=['POST'])
def api_control_apply():
    return jsonify(EH.control_apply(request.get_json(silent=True) or {}))


@app.route('/api/control/restore', methods=['POST'])
def api_control_restore():
    return jsonify(EH.control_restore(request.get_json(silent=True) or {}))


# ---------------------------------------------------------------------------
# 仿真作业控制（异步启动 / 进度轮询 / 中止）
# ---------------------------------------------------------------------------
# 与 /api/engine/run 的区别：run 是"阻塞到跑完再返回"；作业三件套是
# "立即返回句柄 → 轮询进度与输出 → 可随时中止"。
# **口径提醒（必须与前端文案一致）**：test01 没有 IPC 与状态序列化，
# 因此这里能做到的是"启动/进度/中止/重跑"，**做不到真正的"暂停推演/单步推演"**。
# 界面上不得把"中止后重跑"显示成"暂停/继续"。
@app.route('/api/engine/job/start', methods=['POST'])
def api_engine_job_start():
    return jsonify(EH.job_start(request.get_json(silent=True) or {}))


@app.route('/api/engine/job/status')
def api_engine_job_status():
    return jsonify(EH.job_status(request.args.get('jobId'), int(request.args.get('tail', 200))))


@app.route('/api/engine/job/abort', methods=['POST', 'GET'])
def api_engine_job_abort():
    b = request.get_json(silent=True) or {}
    return jsonify(EH.job_abort(b.get('jobId') or request.args.get('jobId')))


@app.route('/api/engine/job/history')
def api_engine_job_history():
    return jsonify(EH.job_history())


@app.route('/api/engine/artifacts')
def api_engine_artifacts():
    return ok(artifacts=EH.artifacts(), executables=EH.executables(),
              files=EH.data_files())


@app.route('/api/engine/file')
def api_engine_file():
    """只读预览**在役后端（yyf）**的产物文本（前 200KB），用于「引擎」「报告」视图如实展示引擎自带输出。

    历史文件（test01 时代的 output/platform_structure.txt 等）不在 yyf 里，缺失即如实报缺失。
    """
    rel = request.args.get('name', '')
    # [nt] 单后端：产物分散在『后端树 / data 目录 / 工作区根』三处，按顺序找。
    #      历史上的 "output/simulation_report.txt"（yyf 口径）重定向到 data/simulation_report.txt。
    reln = rel.replace('\\', '/')
    cands = []
    if reln in ('output/simulation_report.txt', 'simulation_report.txt'):
        cands.append(os.path.join(EH.DATA, 'simulation_report.txt'))
    for _root in (EH.TEST01, EH.YYF, EH.DATA, EH.ROOT):
        cands.append(os.path.normpath(os.path.join(os.path.normpath(_root), rel)))
    p = ''
    for _c in cands:
        if os.path.isfile(_c):
            p = _c
            break
    if not p:
        return fail('非法或不存在：%s' % rel, 400)
    limit = int(request.args.get('limit', 200000))
    with io.open(p, 'r', encoding='utf-8', errors='replace') as f:
        text = f.read(limit)
    st = EH._stat(p)
    return ok(name=rel, size=st['size'] if st else 0, truncated=(st and st['size'] > limit),
              text=text)


# ---------------------------------------------------------------------------
# 数据集切片
# ---------------------------------------------------------------------------
@app.route('/api/overview')
def api_overview():
    return jsonify(EH.overview())


@app.route('/api/dataset')
def api_dataset():
    d = EH.dataset()
    if not d:
        return fail('尚未导出数据集')
    return jsonify(d)


@app.route('/api/stations')
def api_stations():
    return jsonify(EH.station_list())


@app.route('/api/trains')
def api_trains():
    return jsonify(EH.train_list())


@app.route('/api/timetable')
def api_timetable():
    return jsonify(EH.timetable(request.args.get('dir'), int(request.args.get('limit', 12))))


@app.route('/api/groups')
def api_groups():
    return jsonify(EH.group_list(int(request.args.get('limit', 300))))


@app.route('/api/passengers')
def api_passengers():
    return jsonify(EH.passenger_list(
        q=request.args.get('q'),
        status=request.args.get('status'),
        limit=int(request.args.get('limit', 200)),
        offset=int(request.args.get('offset', 0)),
        station=request.args.get('station'),
    ))


@app.route('/api/passenger/<int:pid>')
def api_passenger(pid):
    return jsonify(EH.passenger_detail(pid))


@app.route('/api/series')
def api_series():
    return jsonify(EH.series_data(request.args.get('metric', 'pool'), request.args.get('stations')))


@app.route('/api/trace')
def api_trace_index():
    return ok(traces=EH.trace_index())


@app.route('/api/trace/<int:station>')
def api_trace(station):
    t = EH.trace(station)
    if not t:
        return fail('该站台没有导出的轨迹数据（可用站台：%s）'
                    % (','.join(str(x['station']) for x in EH.trace_index()) or '无'))
    return jsonify(t)


@app.route('/api/structure')
def api_structure():
    return jsonify(EH.structure())


@app.route('/api/schedule')
def api_schedule():
    return jsonify(EH.schedule_summary())


# ---------------------------------------------------------------------------
# 仿真场景配置（课题参数面 → 后端支持度）
# ---------------------------------------------------------------------------
@app.route('/api/scenario/params')
def api_scenario_params():
    return jsonify(EH.scenario_params())


# ---------------------------------------------------------------------------
# 列车运行记录 / 车站客流演化日志
# ---------------------------------------------------------------------------
@app.route('/api/records')
def api_records():
    return jsonify(EH.train_records())


# ---------------------------------------------------------------------------
# 冲突识别与疏解
# ---------------------------------------------------------------------------
@app.route('/api/conflicts')
def api_conflicts():
    over = {k: request.args.get(k) for k in request.args}
    return jsonify(AN.conflicts(over))


@app.route('/api/conflicts/resolve')
def api_conflicts_resolve():
    over = {k: request.args.get(k) for k in request.args}
    return jsonify(AN.resolve(over))


# ---------------------------------------------------------------------------
# 随机客流生成（非齐次泊松到达）
# ---------------------------------------------------------------------------
@app.route('/api/demand/profiles')
def api_demand_profiles():
    return jsonify(DM.profiles())


@app.route('/api/demand/generated')
def api_demand_generated():
    return jsonify(DM.list_generated())


@app.route('/api/demand/generate', methods=['POST'])
def api_demand_generate():
    return jsonify(DM.generate(request.get_json(silent=True) or {}))


# ---------------------------------------------------------------------------
# 算法接口：适应度（GA / ALNS）
# ---------------------------------------------------------------------------
@app.route('/api/opt/fitness', methods=['POST'])
def api_fitness():
    return jsonify(AN.fitness(request.get_json(silent=True) or {}))


# ---------------------------------------------------------------------------
# 算法接口：Gym 风格强化学习环境（回合式：一个动作 → 重跑一次推演）
# ---------------------------------------------------------------------------
@app.route('/api/rl/spec')
def api_rl_spec():
    return ok(actionSpace=AN.RL_ACTION_SPACE, note=(
        'test01 为批处理内核，因此本环境是**回合式（episodic）**而非逐 tick 交互：'
        'reset(场景参数) → 跑一次完整推演 → 返回观测；step(action) → 施加一个引擎支持的动作 → 重跑 → 返回新观测与奖励。'))


@app.route('/api/rl/reset', methods=['POST'])
def api_rl_reset():
    return jsonify(AN.rl_reset(request.get_json(silent=True) or {}))


@app.route('/api/rl/step', methods=['POST'])
def api_rl_step():
    b = request.get_json(silent=True) or {}
    return jsonify(AN.rl_step(b.get('action'), b.get('args')))


# ---------------------------------------------------------------------------
# 算法接口：Gym / Gymnasium 兼容层
# ---------------------------------------------------------------------------
# 为什么要在原生 /api/rl/* 之外再包一层：原生接口是"回合式 + Dict 观测 + 双参 step"，
# 便于本前端调用，但不满足 Gym 契约（缺 observation_space/action_space/render/seed/close，
# step 也不是单参）。课题明确要求"遵循 OpenAI Gym 与 DISPLIB 规范"，因此这里按标准契约
# 再包一层适配器：reset → (observation, info)；step(action) → (obs, reward, terminated,
# truncated, info)。底层完全复用 rl_reset / rl_step，语义一致、不复制逻辑。
# 两个入口都保留：老调用方（前端 ⑮）继续用 /api/rl/*，训练脚本用 /api/rl/gym/*。
@app.route('/api/rl/gym/spec')
def api_rl_gym_spec():
    return jsonify(AN.gym_spec())


@app.route('/api/rl/gym/reset', methods=['POST'])
def api_rl_gym_reset():
    return jsonify(AN.gym_reset(request.get_json(silent=True) or {}))


@app.route('/api/rl/gym/step', methods=['POST'])
def api_rl_gym_step():
    b = request.get_json(silent=True) or {}
    return jsonify(AN.gym_step(b.get('action'), b.get('args'), b.get('seed')))


@app.route('/api/rl/gym/render')
def api_rl_gym_render():
    return jsonify(AN.gym_render(request.args.get('mode') or 'json'))


@app.route('/api/rl/gym/history')
def api_rl_gym_history():
    return jsonify(AN.gym_history())


@app.route('/api/rl/gym/close', methods=['GET', 'POST'])
def api_rl_gym_close():
    return jsonify(AN.gym_close())


# ---------------------------------------------------------------------------
# 数据集生成（列车运行记录 + 车站客流演化日志）
# ---------------------------------------------------------------------------
@app.route('/api/dataset/records')
def api_dataset_records():
    return jsonify(AN.dataset_export())


@app.route('/api/dataset/records.csv')
def api_dataset_records_csv():
    kind = request.args.get('kind', 'train_records')
    text = AN.export_csv(kind)
    if text is None:
        return fail('不支持的导出类型：%s（可用：train_records, station_flow）' % kind, 400)
    return Response('\ufeff' + text, mimetype='text/csv; charset=utf-8',
                    headers={'Content-Disposition': 'attachment; filename=%s.csv' % kind})


# ---------------------------------------------------------------------------
# 导出
# ---------------------------------------------------------------------------
@app.route('/api/export/<kind>.csv')
def api_export_csv(kind):
    text = EH.export_csv(kind)
    if text is None:
        return fail('不支持的导出类型：%s（可用：stations, passengers, groups, timetable, '
                    'series, series_wide）' % kind, 400)
    return Response('\ufeff' + text, mimetype='text/csv; charset=utf-8',
                    headers={'Content-Disposition': 'attachment; filename=%s.csv' % kind})


# ---------------------------------------------------------------------------
# 线路拓扑（运行期改站数 / 增删车站）
# ---------------------------------------------------------------------------
# 背景：站数原先是内核编译期常量（LINE_STATION_COUNT = 20），"增删车站"无法表达。
# 现在内核把它改成运行期可配（SetLineStationCount），本组接口负责：
#   GET  读当前拓扑（站数、单程时分、需求表来源、数据集是否已按该拓扑重跑）
#   POST 设置站数（粘性生效；**不自动重跑**，重跑由调用方显式发起）
# 设置后：需求表按比例重映射到新站号（否则新增站没客流、被删站的乘客会被静默丢弃），
# 默认轨迹站台也会裁到新范围内（否则引擎会以"站号越界"硬失败）。
@app.route('/api/line/topology')
def api_line_topology():
    return jsonify(EH.line_topology())


@app.route('/api/line/topology', methods=['POST'])
def api_line_topology_set():
    body = request.get_json(force=True, silent=True) or {}
    count = body.get('stationCount', body.get('count'))
    return jsonify(EH.set_line_topology(count))


# ---------------------------------------------------------------------------
# 线路与列车导入（⑰ 视图）
# ---------------------------------------------------------------------------
#   list            已保存方案清单 + 当前方案 + 模板
#   parse/validate  只解析与校验，不落盘（界面上的"解析并校验"）
#   save            校验通过才落盘（= "应用到仿真"，同时生成引擎要读的中间 CSV）
#   apply           把已保存方案交给引擎**真正跑一次**（同步，阻塞到跑完）
#   job             同上但是异步作业（进度可见、可中止）
#   file            下载已保存方案（JSON / 引擎 CSV / 人读 CSV），可回环再导入
# 站号必须落在**当前拓扑**的 1..N 内（N 由 /api/line/topology 决定，默认 20），
# 越界不做任何补偿性伪造。
@app.route('/api/trainline')
def api_trainline():
    d = TR.list_all()
    d['templates'] = TR.templates()
    return jsonify(d)


@app.route('/api/trainline/templates')
def api_trainline_templates():
    return jsonify(TR.templates())


@app.route('/api/trainline/current')
def api_trainline_current():
    return jsonify(TR.current())


@app.route('/api/trainline/line')
def api_trainline_line():
    return jsonify(TR.line_current())


@app.route('/api/trainline/parse', methods=['POST'])
def api_trainline_parse():
    """解析 + 校验（不落盘）。body: {text, format?, name?}"""
    b = request.get_json(silent=True) or {}
    return jsonify(TR.do_parse(b.get('text') or '', b.get('format') or None,
                               name=b.get('name') or None,
                               source=b.get('source') or 'paste'))


@app.route('/api/trainline/save', methods=['POST'])
def api_trainline_save():
    """校验并保存。body: {text|doc, format?, name?, stem?}"""
    b = request.get_json(silent=True) or {}
    return jsonify(TR.do_save(text=b.get('text'), fmt=b.get('format'),
                              name=b.get('name'), stem=b.get('stem'),
                              source=b.get('source') or 'upload',
                              doc=b.get('doc')))


@app.route('/api/trainline/apply', methods=['POST'])
def api_trainline_apply():
    """按导入的时刻表真正跑一次引擎（同步）。body: {stem?, params?}"""
    b = request.get_json(silent=True) or {}
    return jsonify(TR.do_run(b.get('stem'), b.get('params') or {}))


@app.route('/api/trainline/job', methods=['POST'])
def api_trainline_job():
    """按导入的时刻表启动异步作业。body: {stem?, params?}"""
    b = request.get_json(silent=True) or {}
    return jsonify(TR.do_job(b.get('stem'), b.get('params') or {}))


@app.route('/api/trainline/detail')
def api_trainline_detail():
    return jsonify(TR.detail(request.args.get('stem')))


@app.route('/api/trainline/delete', methods=['POST', 'GET'])
def api_trainline_delete():
    b = request.get_json(silent=True) or {}
    stem = b.get('stem') or request.args.get('stem')
    return jsonify(TR.removestem(stem))


@app.route('/api/trainline/file')
def api_trainline_file():
    """下载已保存方案：kind = json | engine（引擎中间 CSV）| readable（含线路头的人读 CSV）"""
    stem = request.args.get('stem')
    kind = request.args.get('kind') or 'engine'
    text, err, disp = TR.export_text(stem, kind)
    if err:
        return fail(err, 400)
    # 下载文件名用**用户看到的中文方案名**（RFC 5987 双写：ASCII 兜底 + UTF-8 真名）。
    # 磁盘上仍然是纯 ASCII 的 stem —— 显示与磁盘解耦，见 trainline._safe_name 的说明。
    safe = TR._safe_name(stem)
    ext = '.json' if kind == 'json' else '.csv'
    suffix = '' if kind != 'engine' else '.engine'
    ascii_name = '%s%s%s' % (safe, suffix, ext)
    from urllib.parse import quote as _quote
    utf8_name = '%s%s%s' % (disp or safe, suffix, ext)
    disp_hdr = "attachment; filename=\"%s\"; filename*=UTF-8''%s" % (
        ascii_name, _quote(utf8_name, safe=''))
    if kind == 'json':
        return Response(text, mimetype='application/json; charset=utf-8',
                        headers={'Content-Disposition': disp_hdr})
    return Response('\ufeff' + text, mimetype='text/csv; charset=utf-8',
                    headers={'Content-Disposition': disp_hdr})


def _existing_instance(host, port):
    """
    探测该端口上是否已有本服务在跑。

    【为什么必须查】Werkzeug 默认设了 SO_REUSEADDR，在 Windows 上**允许多个进程
    绑同一端口**。于是"旧进程还在 → 新进程也能起来 → 但流量一直由旧进程接收"，
    表现为：你改了代码、重启了服务，界面却毫无变化 —— 排查时极难想到。
    实测就踩过一次：一个 12:42 启动的旧进程一直占着 5010，之后所有重启都静默无效。
    """
    probe = 'http://%s:%d/api/health' % ('127.0.0.1' if host in ('0.0.0.0', '') else host, port)
    try:
        import urllib.request
        with urllib.request.urlopen(probe, timeout=2) as r:
            return r.status == 200
    except Exception:
        return False


if __name__ == '__main__':
    host = os.environ.get('TF_HOST', '127.0.0.1')
    port = int(os.environ.get('TF_PORT', '5010'))
    if _existing_instance(host, port):
        print('!' * 68)
        print(' 端口 %d 上已经有一个本服务实例在运行。' % port)
        print(' 继续启动不会报错（SO_REUSEADDR 允许重复绑定），但**请求仍由旧进程接收**，')
        print(' 你刚改的代码不会生效 —— 这正是排查时最容易误判的一种情况。')
        print('')
        print(' 处理办法（二选一）：')
        print('   ① 先结束旧进程，再启动本服务')
        print('      Get-Process | Where-Object ProcessName -like "python*" | Stop-Process -Force')
        print('   ② 换一个端口启动')
        print('      set TF_PORT=5020')
        print('!' * 68)
        sys.exit(1)
    print('=' * 68)
    _prof = EH.nt_profile()
    print(' 单线轨道交通仿真工作台 · 单后端（test01 v2 / nt）')
    print(' 场景     : %s' % (_prof.get('name') or '默认模型'))
    print(' 线路     : %s' % (_prof.get('line') or '（内置默认 20 站）'))
    print(' 时刻表   : %s' % (_prof.get('timetable') or '（内置默认 200s 规则发车）'))
    print(' 需求表   : %s' % (_prof.get('schedule') or '（未指定）'))
    print(' 编译器   : %s' % (EH.find_compiler() or '未找到（将无法重新编译引擎主机）'))
    print(' 主机     : nt_export.exe=%s' % (
        '已就绪' if os.path.isfile(EH.HARNESS_EXE) else '未编译'))
    print(' 数据集   : %s' % ('已导出' if os.path.isfile(os.path.join(EH.DATA, 'dataset.json')) else '未导出'))
    print(' 地址     : http://%s:%d' % (host, port))
    print('=' * 68)
    app.run(host=host, port=port, threaded=True, debug=False)
