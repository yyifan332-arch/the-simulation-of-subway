# -*- coding: utf-8 -*-
"""
report.py —— 合并数据集的「统一报告」生成层

背景（2026-10-28）：
  旧「报告与导出」页面直接读 `02_backend_yyf/output/simulation_report.txt`，
  但前端主机只写 JSON、不写报告；yyf 的 output 里只留下一份 300 s 的旧文件，
  且页面还会去请求 yyf 下根本不存在的 `simulation_report_baseline.txt`（必然 400）。

本模块把报告改成**从合并后的 dataset.json 派生**：
  · 报告内容与数据集同源（meta.generatedAt / simSeconds / stats）；
  · 报告分节：基本参数 / 乘客侧(test01) / 运营侧(yyf) / 两侧对拍 / 能力边界；
  · 支持 TXT / Markdown / 指标 CSV 三种导出文本；
  · 基线用「上一次合并的数据集」做数据集对数据集对比，不依赖后端 txt；
  · 生成失败只返回错误信息，绝不抛异常拖垮数据集/页面。

文件位置（全部在 03_frontend/data 下，不写后端目录）：
  report.json / report.txt / report.md / report_metrics.csv
  baselines/last_composite.json   上一次成功合并的数据集快照
"""
import io
import json
import os
import time

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))   # 03_frontend/
DATA = os.path.join(BASE, 'data')
DATASET = os.path.join(DATA, 'dataset.json')
COMPOSITION = os.path.join(DATA, 'composition.json')
REPORT_JSON = os.path.join(DATA, 'report.json')
REPORT_TXT = os.path.join(DATA, 'report.txt')
REPORT_MD = os.path.join(DATA, 'report.md')
REPORT_CSV = os.path.join(DATA, 'report_metrics.csv')
BASELINE_DIR = os.path.join(DATA, 'baselines')
BASELINE = os.path.join(BASELINE_DIR, 'last_composite.json')

KPI_COMPARE = (
    ('totalPassengers', '总乘客数'),
    ('totalDeparted', '完成出站'),
    ('totalAbandoned', '弃乘'),
    ('averageWaitTime', '平均候车（s）'),
    ('averageTravelTime', '平均行程（s）'),
    ('boardRecords', '上车记录'),
)


def _load(path):
    try:
        with io.open(path, 'r', encoding='utf-8') as f:
            return json.load(f)
    except (IOError, OSError, ValueError):
        return None


def _ensure_dir(path):
    if not os.path.isdir(path):
        try:
            os.makedirs(path)
        except OSError:
            pass


def _write_atomic(path, text):
    tmp = path + '.tmp'
    try:
        _ensure_dir(os.path.dirname(path))
        with io.open(tmp, 'w', encoding='utf-8', newline='') as f:
            f.write(text)
        os.replace(tmp, path)
        return True
    except (IOError, OSError):
        try:
            if os.path.isfile(tmp):
                os.remove(tmp)
        except OSError:
            pass
        return False


def _write_json_atomic(path, obj):
    return _write_atomic(path, json.dumps(obj, ensure_ascii=False, indent=1))


def _num(v, d=2):
    if v is None or v == '':
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return str(v)
    if abs(f - round(f)) < 1e-9:
        return int(round(f))
    return round(f, d)


def _sec(v):
    if v is None or v == '':
        return '—'
    try:
        n = int(round(float(v)))
    except (TypeError, ValueError):
        return str(v)
    return '%02d:%02d:%02d' % (n // 3600, (n % 3600) // 60, n % 60)


def _pct(cur, base):
    if cur is None or base in (None, 0):
        return None
    try:
        return round((float(cur) - float(base)) / float(base) * 100.0, 2)
    except (TypeError, ValueError, ZeroDivisionError):
        return None


def _dataset():
    return _load(DATASET)


def _composition_doc():
    return _load(COMPOSITION)


def _meta(ds):
    return (ds or {}).get('meta') or {}


def _comp(ds):
    return _meta(ds).get('composition') or {}


def _passenger_stats(ds):
    """乘客侧统计：合并数据集里 stats 就是 test01 口径；旧 test01 数据集也兼容。"""
    if not ds:
        return {}
    if _meta(ds).get('engine') in ('composite', 'test01', 'nt'):   # [nt]
        return ds.get('stats') or {}
    return {}


def _ops_stats(ds):
    comp = _comp(ds)
    if comp.get('operationsSideStats'):
        return comp.get('operationsSideStats') or {}
    if _meta(ds).get('engine') == 'yyf':
        return ds.get('stats') or {}
    if _meta(ds).get('engine') == 'nt':
        # nt 是同一次耦合推演：stats 同时代表乘客与运营结果。
        # 保留 passenger/operations 两个作用域是为了兼容旧报告与基线比较。
        return ds.get('stats') or {}
    return {}


def _ops_events(ds):
    comp = _comp(ds)
    if _meta(ds).get('engine') in ('composite', 'nt'):   # [nt] 单后端同样含运营侧
        return ds.get('events') or {}
    return ds.get('events') or {}


def _passenger_events(ds):
    comp = _comp(ds)
    return comp.get('passengerSideEvents') or {}


def _baseline_dataset():
    return _load(BASELINE)


def _kpis(ds):
    """把一份数据集压成两组可对比 KPI：乘客侧 / 运营侧。"""
    if not ds:
        return {}
    pax = _passenger_stats(ds)
    ops = _ops_stats(ds)
    pev = _passenger_events(ds)
    oev = _ops_events(ds)
    out = {}
    if pax:
        out['passenger'] = {
            'totalPassengers': _num(pax.get('totalPassengers')),
            'totalDeparted': _num(pax.get('totalDeparted')),
            'totalAbandoned': _num(pax.get('totalAbandoned')),
            'averageWaitTime': _num(pax.get('averageWaitTime')),
            'averageTravelTime': _num(pax.get('averageTravelTime')),
            'boardRecords': _num(pev.get('boardRecords') or pax.get('boardRecords')),
        }
    if ops:
        out['operations'] = {
            'totalPassengers': _num(ops.get('totalPassengers')),
            'totalDeparted': _num(ops.get('totalDeparted')),
            'totalAbandoned': _num(ops.get('totalAbandoned')),
            'averageWaitTime': _num(ops.get('averageWaitTime')),
            'averageTravelTime': _num(ops.get('averageTravelTime')),
            'boardRecords': _num(oev.get('boardRecords')),
        }
    return out


def _diff_rows(cur, base):
    """同作用域内逐项差值。作用域不同（合并 vs 仅运营侧）时只比运营侧。"""
    rows = []
    for scope in ('passenger', 'operations'):
        a = (base or {}).get(scope) or {}
        b = (cur or {}).get(scope) or {}
        if not a or not b:
            continue
        for key, label in KPI_COMPARE:
            if key not in a and key not in b:
                continue
            bv, av = a.get(key), b.get(key)
            delta = None
            if isinstance(bv, (int, float)) and isinstance(av, (int, float)):
                delta = round(av - bv, 2)
            rows.append({
                'scope': scope,
                'key': key,
                'label': ('乘客侧 · ' if scope == 'passenger' else '运营侧 · ') + label,
                'baseline': bv,
                'current': av,
                'delta': delta,
                'deltaPct': _pct(av, bv),
            })
    return rows


def _basic_rows(ds):
    m = _meta(ds)
    comp = _comp(ds)
    rows = [
        {'label': '数据来源', 'value': 'nt（test01 v2 单后端，乘客+运营同一次推演）'   # [nt]
            if m.get('engine') == 'nt' else (
                'composite（test01 乘客侧 + yyf 运营侧）' if m.get('engine') == 'composite'
                else ('仅运营侧 yyf' if m.get('engine') == 'yyf' else str(m.get('engine') or '未知')))},
        {'label': '仿真时长', 'value': _sec(m.get('simSeconds'))},
        {'label': '车站数', 'value': m.get('stationCount')},
        {'label': '列车数', 'value': m.get('trainCount')},
        {'label': '需求表', 'value': m.get('schedule') or '—'},
        {'label': '数据集生成时间', 'value': m.get('generatedAt') or '—'},
        {'label': '合并状态', 'value': comp.get('status') or m.get('engine') or '—'},
    ]
    if comp.get('mode'):
        rows.append({'label': '合并模式', 'value': comp.get('mode')})
    if comp.get('consistency'):
        rows.append({'label': '两侧对拍判定', 'value': (comp.get('consistency') or {}).get('verdict') or '—'})
    return rows


def _passenger_rows(ds):
    m = _meta(ds)
    if m.get('engine') not in ('composite', 'test01', 'nt'):   # [nt]
        return [{'label': '乘客侧', 'value': '本次未运行（仅运营侧）'}]
    st = _passenger_stats(ds)
    ev = _passenger_events(ds)
    return [
        {'label': '总乘客数', 'value': st.get('totalPassengers')},
        {'label': '完成出站', 'value': st.get('totalDeparted')},
        {'label': '弃乘', 'value': st.get('totalAbandoned')},
        {'label': '未完成', 'value': st.get('unfinished')},
        {'label': '换乘', 'value': st.get('totalTransfers')},
        {'label': '平均候车', 'value': str(_num(st.get('averageWaitTime'))) + ' s'},
        {'label': '平均行程', 'value': str(_num(st.get('averageTravelTime'))) + ' s'},
        {'label': '已处理事件', 'value': st.get('totalEventsProcessed')},
        {'label': '上车记录（乘客侧）', 'value': ev.get('boardRecords')},
    ]


def _operations_rows(ds):
    st = _ops_stats(ds)
    ev = _ops_events(ds)
    tr = ds.get('trainRecords') or {}
    return [
        {'label': '列车数', 'value': _meta(ds).get('trainCount')},
        {'label': '总乘客数', 'value': st.get('totalPassengers')},
        {'label': '完成出站', 'value': st.get('totalDeparted')},
        {'label': '弃乘', 'value': st.get('totalAbandoned')},
        {'label': '平均候车', 'value': str(_num(st.get('averageWaitTime'))) + ' s'},
        {'label': '平均行程', 'value': str(_num(st.get('averageTravelTime'))) + ' s'},
        {'label': '到站 / 离站次数', 'value': '%s / %s' % (ev.get('trainArrive'), ev.get('trainDepart'))},
        {'label': '上车 / 下车记录', 'value': '%s / %s' % (ev.get('boardRecords'), ev.get('alightRecords'))},
        {'label': '断面峰值载客', 'value': tr.get('peakOnboard') or _meta(ds).get('peakOnboard')},
        {'label': '列车定员', 'value': tr.get('capacity')},
        {'label': '数据来源', 'value': 'nt 单后端（乘客与运营同一次推演）'
            if _meta(ds).get('engine') == 'nt' else 'yyf 运营侧'},
    ]


def _compare_rows(ds):
    comp = _comp(ds)
    cons = comp.get('consistency') or {}
    if not cons:
        return []
    rows = []
    for key, label in KPI_COMPARE:
        c = cons.get(key)
        if not isinstance(c, dict):
            continue
        rows.append({
            'label': label,
            'ops': _num(c.get('ops')),
            'passenger': _num(c.get('passenger')),
            'delta': _num(c.get('delta')),
            'deltaPct': c.get('deltaPct'),
        })
    return rows


def _not_applied(ds):
    comp = _composition_doc() or {}
    na = ((ds.get('scenario') or {}).get('notApplied') or {})
    if not na:
        na = comp.get('notApplied') or {}
    out = []
    if isinstance(na, dict):
        for k, v in na.items():
            out.append({'key': k, 'reason': v})
    elif isinstance(na, list):
        for x in na:
            out.append({'key': str(x), 'reason': str(x)})
    return out


def build(ds=None, baseline=None):
    """从 dataset 构建结构化报告。永不抛异常：失败返回 {'ok':False,...}。"""
    try:
        ds = ds if isinstance(ds, dict) else _dataset()
        if not ds:
            return {'ok': False, 'error': '尚未导出数据集，无法生成报告', 'generatedAt': time.strftime('%Y-%m-%d %H:%M:%S')}
        m = _meta(ds)
        comp = _comp(ds)
        base = baseline if baseline is not None else _baseline_dataset()
        same_run = bool(base and m.get('generatedAt') and
                        _meta(base).get('generatedAt') == m.get('generatedAt'))
        cur_kpi = _kpis(ds)
        base_kpi = _kpis(base) if base and not same_run else {}
        rows = _diff_rows(cur_kpi, base_kpi)
        report = {
            'ok': True,
            'reportGeneratedAt': time.strftime('%Y-%m-%d %H:%M:%S'),
            'dataset': {
                'engine': m.get('engine'),
                'engineVersion': m.get('engineVersion'),
                'generatedAt': m.get('generatedAt'),
                'simSeconds': m.get('simSeconds'),
                'stationCount': m.get('stationCount'),
                'trainCount': m.get('trainCount'),
                'schedule': m.get('schedule'),
            },
            'composition': {
                'status': comp.get('status') or ('ok' if m.get('engine') == 'nt' else None),
                'mode': comp.get('mode') or ('single' if m.get('engine') == 'nt' else None),
                'reason': comp.get('reason'),
                'verdict': (comp.get('consistency') or {}).get('verdict'),
                'passengerSide': (comp.get('passengerSide') or {}).get('backend'),
                'operationsSide': (comp.get('operationsSide') or {}).get('backend'),
            },
            'baseline': {
                'exists': bool(base),
                'sameRun': same_run,
                'generatedAt': _meta(base).get('generatedAt') if base else None,
                'simSeconds': _meta(base).get('simSeconds') if base else None,
                'rows': rows,
            },
            'sections': [
                {'id': 'basic', 'title': '基本参数', 'rows': _basic_rows(ds)},
                {'id': 'passenger', 'title': '乘客侧（test01）', 'rows': _passenger_rows(ds)},
                {'id': 'operations', 'title': '运营结果（nt 同次推演）'
                    if m.get('engine') == 'nt' else '运营侧（yyf）',
                 'rows': _operations_rows(ds)},
                {'id': 'compare', 'title': '字段核对' if m.get('engine') == 'nt' else '两侧对拍',
                 'type': 'compare', 'rows': _compare_rows(ds)},
                {'id': 'capability', 'title': '能力边界（未应用项）', 'rows': [{'label': x['key'], 'value': x['reason']} for x in _not_applied(ds)]},
            ],
            'notApplied': _not_applied(ds),
        }
        # 报告与数据集是否同一次：用于界面提示"报告已过期"
        report['stale'] = False
        return report
    except Exception as e:                                   # noqa: BLE001
        return {'ok': False, 'error': '报告生成失败：%s' % e,
                'generatedAt': time.strftime('%Y-%m-%d %H:%M:%S')}


def _txt(report):
    if not report.get('ok'):
        return '报告生成失败：%s\n' % report.get('error')
    b = report.get('baseline') or {}
    lines = []
    lines.append('=' * 64)
    lines.append(' 单线轨道交通仿真报告')
    lines.append(' 报告生成时间: %s' % report.get('reportGeneratedAt'))
    d = report.get('dataset') or {}
    lines.append(' 数据集生成时间: %s' % (d.get('generatedAt') or '—'))
    lines.append(' 仿真时长: %s   车站数: %s   列车数: %s' % (
        _sec(d.get('simSeconds')), d.get('stationCount'), d.get('trainCount')))
    lines.append('=' * 64)
    for sec in report.get('sections') or []:
        lines.append('')
        lines.append('【%s】' % sec.get('title'))
        if sec.get('type') == 'compare':
            lines.append('%-24s %12s %12s %10s %8s' % ('项目', '运营侧yyf', '乘客侧test01', '差值', '相对'))
            for r in sec.get('rows') or []:
                lines.append('%-24s %12s %12s %10s %8s' % (
                    str(r.get('label')), str(r.get('ops')), str(r.get('passenger')),
                    str(r.get('delta')), (str(r.get('deltaPct')) + '%') if r.get('deltaPct') is not None else '—'))
        else:
            for r in sec.get('rows') or []:
                lines.append('  %s: %s' % (r.get('label'), r.get('value')))
    lines.append('')
    if b.get('exists'):
        if b.get('sameRun'):
            lines.append('【基线】与本次为同一份数据集（没有更早的合并结果）')
        else:
            lines.append('【基线】%s（仿真 %s s）' % (b.get('generatedAt'), b.get('simSeconds')))
            lines.append('%-28s %12s %12s %10s' % ('项目', '基线', '本次', '差值'))
            for r in b.get('rows') or []:
                lines.append('%-28s %12s %12s %10s' % (
                    str(r.get('label')), str(r.get('baseline')), str(r.get('current')), str(r.get('delta'))))
    else:
        lines.append('【基线】尚无上一版合并结果（首次生成）')
    lines.append('')
    engine = (report.get('dataset') or {}).get('engine')
    lines.append('说明：本报告由当前 dataset.json 生成，不是后端 CLI 的原始报告。')
    if engine == 'nt':
        lines.append('      当前数据来自 nt 单后端：乘客与运营结果来自同一次耦合推演。')
    else:
        lines.append('      当前为历史双后端口径；乘客侧与运营侧为同一需求表下的独立推演。')
    return '\n'.join(lines) + '\n'


def _md(report):
    if not report.get('ok'):
        return '# 报告生成失败\n\n%s\n' % report.get('error')
    d = report.get('dataset') or {}
    out = ['# 单线轨道交通仿真报告', '',
           '- 报告生成时间：%s' % report.get('reportGeneratedAt'),
           '- 数据集生成时间：%s' % (d.get('generatedAt') or '—'),
           '- 仿真时长：%s' % _sec(d.get('simSeconds')),
           '- 车站数：%s' % d.get('stationCount'),
           '- 列车数：%s' % d.get('trainCount'), '']
    for sec in report.get('sections') or []:
        out.append('## %s' % sec.get('title'))
        out.append('')
        if sec.get('type') == 'compare':
            out.append('| 项目 | 运营侧 yyf | 乘客侧 test01 | 差值 | 相对差 |')
            out.append('|---|---:|---:|---:|---:|')
            for r in sec.get('rows') or []:
                out.append('| %s | %s | %s | %s | %s |' % (
                    r.get('label'), r.get('ops'), r.get('passenger'), r.get('delta'),
                    (str(r.get('deltaPct')) + '%') if r.get('deltaPct') is not None else '—'))
        else:
            out.append('| 项目 | 值 |')
            out.append('|---|---|')
            for r in sec.get('rows') or []:
                out.append('| %s | %s |' % (r.get('label'), r.get('value')))
        out.append('')
    b = report.get('baseline') or {}
    out.append('## 基线对照')
    out.append('')
    if not b.get('exists'):
        out.append('尚无上一版合并结果（首次生成）。')
    elif b.get('sameRun'):
        out.append('基线与本次为同一份数据集（没有更早的合并结果）。')
    else:
        out.append('基线：%s（仿真 %s s）' % (b.get('generatedAt'), b.get('simSeconds')))
        out.append('')
        out.append('| 项目 | 基线 | 本次 | 差值 |')
        out.append('|---|---:|---:|---:|')
        for r in b.get('rows') or []:
            out.append('| %s | %s | %s | %s |' % (
                r.get('label'), r.get('baseline'), r.get('current'), r.get('delta')))
    out.append('')
    out.append('> 本报告由合并后的 dataset.json 生成，不是任一后端 CLI 的原始报告。')
    return '\n'.join(out) + '\n'


def _csv(report):
    rows = [('section,label,value,note')]
    def esc(v):
        s = '' if v is None else str(v)
        return '"' + s.replace('"', '""') + '"'
    for sec in report.get('sections') or []:
        for r in sec.get('rows') or []:
            if sec.get('type') == 'compare':
                rows.append('%s,%s,%s,%s' % (
                    esc(sec.get('title')), esc(r.get('label')), esc(r.get('passenger')),
                    esc('ops=%s; delta=%s' % (r.get('ops'), r.get('delta')))))
            else:
                rows.append('%s,%s,%s,%s' % (
                    esc(sec.get('title')), esc(r.get('label')), esc(r.get('value')), ''))
    return '\n'.join(rows) + '\n'


def write_all(ds=None):
    """生成并原子写入 report.json/txt/md/csv；成功后更新基线快照。永不抛异常。"""
    try:
        ds = ds if isinstance(ds, dict) else _dataset()
        rep = build(ds)
        if not rep.get('ok'):
            return rep
        okj = _write_json_atomic(REPORT_JSON, rep)
        okt = _write_atomic(REPORT_TXT, _txt(rep))
        okm = _write_atomic(REPORT_MD, _md(rep))
        okc = _write_atomic(REPORT_CSV, _csv(rep))
        # 只有报告写成功才推进基线，避免"报告失败但基线被吃掉"
        if okj:
            _ensure_dir(BASELINE_DIR)
            _write_json_atomic(BASELINE, ds)
        return {'ok': True, 'json': okj, 'txt': okt, 'md': okm, 'csv': okc,
                'baseline': os.path.isfile(BASELINE)}
    except Exception as e:                                   # noqa: BLE001
        return {'ok': False, 'error': '报告写入失败：%s' % e}


def get(force=False):
    """页面用：优先读已写报告；报告缺失/过期时现场重建（不写盘）。"""
    ds = _dataset()
    if not ds:
        return {'ok': False, 'error': '尚未导出数据集，无法生成报告'}
    stored = _load(REPORT_JSON)
    if stored and stored.get('ok') and not force:
        if (stored.get('dataset') or {}).get('generatedAt') == _meta(ds).get('generatedAt'):
            return stored
    return build(ds)


def text(fmt='txt'):
    rep = get()
    if fmt == 'md':
        return _md(rep)
    if fmt == 'csv':
        return _csv(rep)
    return _txt(rep)


def filename(fmt='txt'):
    ds = _dataset() or {}
    m = _meta(ds)
    eng = m.get('engine') or 'dataset'
    sec = m.get('simSeconds') or 0
    ts = time.strftime('%Y%m%d_%H%M%S')
    return 'report_%s_%ss_%s.%s' % (eng, sec, ts, fmt)


def diff():
    """基线对照：以已生成报告里的 baseline 为准（它记录的是本次生成时用的上一版）。"""
    rep = get()
    if not rep.get('ok'):
        return rep
    b = rep.get('baseline') or {'exists': False}
    return {'ok': True, 'baseline': b, 'rows': b.get('rows') or []}


def source(backend='yyf'):
    """后端原生报告原文（只作附录；不是本次报告主数据）。"""
    root = os.path.join(os.path.dirname(BASE), '02_backend_yyf' if backend == 'yyf' else '01_backend_test01')
    p = os.path.join(root, 'output', 'simulation_report.txt')
    out = {'ok': False, 'backend': backend, 'path': p, 'label': '后端原文（附录）'}
    try:
        st = os.stat(p)
        with io.open(p, 'r', encoding='utf-8', errors='replace') as f:
            text_data = f.read(80000)
        out.update({'ok': True, 'size': st.st_size, 'mtime': int(st.st_mtime),
                    'text': text_data,
                    'note': '该文件由后端 CLI 生成，前端主机不会刷新它；仅供对照，不作为报告主数据'})
    except (IOError, OSError) as e:
        out['reason'] = '后端原文不存在：%s' % e
    return out
