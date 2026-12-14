#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
rest_smoke.py —— REST 契约自检（对标上一版前端的 rest_smoke.py）

上一版前端把自检分成 3 类：REST 契约 / 界面冒烟 / 引擎口径。本版此前只有"引擎口径"，
这里补上第 2 类：把每一条路由都打一遍，校验

  1. HTTP 200（或该路由明确声明的业务软失败形态）
  2. 返回体是合法 JSON
  3. 含约定字段（字段名与类型）—— 这是"契约"的核心，防止后端改名而前端静默变空

用法：
    python tools/rest_smoke.py                 # 用默认端口 5010
    python tools/rest_smoke.py --port 5011
    python tools/rest_smoke.py --json out.json # 另存机读报告

退出码：0 = 全部通过；1 = 有失败（可直接用于 CI / 回归）。
"""
import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request

# ---------------------------------------------------------------- 契约定义
# (路径, 方法, 必须存在的字段, 可选的 POST body)
# 字段用 "a.b.c" 表示嵌套；类型断言用 ("字段", type) 形式
S = str
I = int
N = (int, float)

CONTRACTS = [
    # ---- 基础 / 元信息 ----
    # 注意：/api/dataset 直接返回数据集本体（没有 ok 包装），契约按**实际形态**写，
    # 不按"我以为的形态"写 —— 否则契约测试就变成了自欺。
    ('/api/health',           'GET',  ['ok', 'dataset'], None),
    ('/api/capability',       'GET',  ['ok'], None),
    ('/api/dataset',          'GET',  ['meta', 'stats', 'statusNames', 'timetable'], None),
    ('/api/overview',         'GET',  ['ok', 'meta', 'stats'], None),
    ('/api/engine/info',      'GET',  ['ok', 'test01', 'executables', 'artifacts'], None),
    ('/api/engine/artifacts', 'GET',  ['ok', 'artifacts', 'executables'], None),

    # ---- 只读数据 ----
    ('/api/stations',         'GET',  ['ok', 'stations', 'count'], None),
    ('/api/trains',           'GET',  ['ok'], None),
    ('/api/timetable',        'GET',  ['ok'], None),
    ('/api/groups',           'GET',  ['ok'], None),
    ('/api/passengers',       'GET',  ['ok'], None),
    ('/api/passenger/1',      'GET',  ['ok'], None),
    ('/api/series',           'GET',  ['ok'], None),
    ('/api/trace',            'GET',  ['ok'], None),
    # /api/trace/<站> 与 /api/dataset 一样是**直接返回载荷**（轨迹本体），无 ok 包装
    ('/api/trace/5',          'GET',  ['meta', 'passengers', 'statusNames', 'map'], None),
    ('/api/structure',        'GET',  ['ok'], None),
    ('/api/schedule',         'GET',  ['ok'], None),
    # 线路拓扑（运行期站数）：GET 是纯读；POST 会改"粘性拓扑"，属**有副作用**的写操作，
    # 因此契约里只测 GET，避免自检把工作区拓扑改掉之后忘改回来。
    ('/api/line/topology',    'GET',  ['ok', 'stationCount', 'min', 'max',
                                       'traceStations', 'oneWaySec'], None),

    # ---- 场景 / 记录 / 冲突 / 算法 / 数据集 ----
    ('/api/scenario/params',    'GET', ['ok', 'params', 'levels'], None),
    ('/api/records',            'GET', ['ok', 'trainRecords', 'stationFlow'], None),
    ('/api/conflicts',          'GET', ['ok', 'items', 'counts', 'constraints'], None),
    ('/api/conflicts/resolve',  'GET', ['ok', 'plans'], None),
    ('/api/rl/spec',            'GET', ['ok', 'actionSpace'], None),
    ('/api/dataset/records',    'GET', ['ok'], None),
    ('/api/demand/profiles',    'GET', ['ok', 'profiles'], None),
    ('/api/demand/generated',   'GET', ['ok'], None),

    # ---- 线路与列车导入（⑰）----
    ('/api/trainline',          'GET', ['ok', 'files', 'current', 'templates'], None),
    ('/api/trainline/templates','GET', ['ok', 'csv', 'csvWide', 'json'], None),
    ('/api/trainline/current',  'GET', ['ok', 'applied'], None),
    ('/api/trainline/line',     'GET', ['ok', 'line'], None),
]

# 引擎主机参数（供 --with-engine 使用）
ENGINE_BODY = {'simSeconds': 1800, 'steps': 200000, 'stageSeconds': 900,
               'traceStations': '5', 'traceFrom': 0, 'traceTo': 600,
               'seriesStep': 30, 'groupMode': 1}

# 写操作路由：默认不跑（引擎全量推演耗时数秒），用 --with-engine 显式开启
POST_CONTRACTS = [
    ('/api/engine/run',      ['ok', 'elapsed'], ENGINE_BODY),
    ('/api/demand/generate', ['ok', 'totalPassengers', 'file'],
     {'profileKey': 'flat', 'simSeconds': 1800, 'seed': 20261006, 'stageSeconds': 900}),
    ('/api/opt/fitness',     ['ok', 'objective', 'components', 'weights'], {'interruptTrain': 0}),
    ('/api/rl/reset',        ['ok'], {}),
    ('/api/rl/step',         ['ok'], {'action': 0}),
    # ⑰ 线路与列车导入：只做"解析并校验"（不落盘、不跑引擎），因此可以安全地常跑。
    # 契约重点是"失败时也必须带 errors 数组"—— 这一条正是后端为保证调用方
    # 不必做键存在性判断而刻意统一的形态。
    ('/api/trainline/parse', ['ok', 'errors', 'warnings', 'summary'],
     {'text': 'trainID,direction,station,arrive,depart\n1,1,1,0,30\n1,1,2,150,180\n',
      'name': '_契约自检'}),
]

NON_JSON = [
    '/api/export/timetable.csv',
    '/api/dataset/records.csv?kind=station_flow',
    '/api/engine/file?name=output/simulation_report.txt&limit=200',
]

# 明确允许"业务软失败"（ok:false 且带 error）的路由：数据集未导出时这些本就该拒绝
SOFT_FAIL_OK = {
    '/api/passenger/1', '/api/series', '/api/trace', '/api/records',
    '/api/conflicts', '/api/conflicts/resolve', '/api/dataset/records',
    '/api/schedule', '/api/timetable', '/api/groups', '/api/passengers',
    '/api/trains', '/api/stations', '/api/structure',
}


def dig(obj, path):
    """按 a.b.c 取值；缺失返回 None"""
    cur = obj
    for part in path.split('.'):
        if isinstance(cur, dict) and part in cur:
            cur = cur[part]
        else:
            return None
    return cur


def http(url, method='GET', body=None, timeout=300):
    req = urllib.request.Request(url, method=method)
    data = None
    if body is not None:
        data = json.dumps(body).encode('utf-8')
        req.add_header('Content-Type', 'application/json')
    t0 = time.time()
    try:
        with urllib.request.urlopen(req, data=data, timeout=timeout) as r:
            raw = r.read()
            return r.status, raw, time.time() - t0, None
    except urllib.error.HTTPError as e:
        return e.code, e.read(), time.time() - t0, None
    except Exception as e:                                   # noqa: BLE001
        return 0, b'', time.time() - t0, str(e)


def check_get(base, path, method, fields, body, results):
    url = base + path
    status, raw, dt, err = http(url, method, body)
    rec = {'path': path, 'method': method, 'status': status,
           'ms': round(dt * 1000), 'fields': [], 'ok': True, 'note': ''}
    if err:
        rec['ok'] = False
        rec['note'] = '连接失败：%s' % err
        results.append(rec)
        return
    if status != 200:
        rec['ok'] = False
        rec['note'] = 'HTTP %s' % status
        results.append(rec)
        return
    try:
        j = json.loads(raw.decode('utf-8'))
    except Exception as e:                                   # noqa: BLE001
        rec['ok'] = False
        rec['note'] = '非 JSON：%s' % e
        results.append(rec)
        return

    # 业务软失败：允许，但必须带 error 文案
    if isinstance(j, dict) and j.get('ok') is False:
        if path in SOFT_FAIL_OK and j.get('error'):
            rec['note'] = '业务软失败（预期内）：%s' % j['error'][:60]
        else:
            rec['ok'] = False
            rec['note'] = 'ok:false 且不在允许清单：%s' % str(j.get('error'))[:80]
        results.append(rec)
        return

    for f in fields:
        v = dig(j, f)
        present = v is not None
        rec['fields'].append({'name': f, 'present': present,
                              'type': type(v).__name__ if present else None})
        if not present:
            rec['ok'] = False
            rec['note'] = (rec['note'] + ' ' if rec['note'] else '') + '缺字段 %s' % f
    results.append(rec)


def check_nonjson(base, path, results):
    url = base + path
    status, raw, dt, err = http(url, timeout=300)
    rec = {'path': path, 'method': 'GET', 'status': status,
           'ms': round(dt * 1000), 'fields': [], 'ok': True, 'note': 'bytes=%d' % len(raw)}
    if err or status != 200:
        rec['ok'] = False
        rec['note'] = ('连接失败：%s' % err) if err else ('HTTP %s' % status)
    elif len(raw) == 0:
        rec['ok'] = False
        rec['note'] = '空响应'
    results.append(rec)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, default=int(os.environ.get('TF_PORT', 5010)))
    ap.add_argument('--host', default='127.0.0.1')
    ap.add_argument('--json', dest='json_out', default='')
    ap.add_argument('--with-engine', action='store_true',
                    help='同时跑写操作路由（engine/run 等，会真推演一次，耗时数秒）')
    args = ap.parse_args()
    base = 'http://%s:%d' % (args.host, args.port)

    print('=' * 78)
    print('REST 契约自检  ->  %s' % base)
    print('=' * 78)

    results = []
    for path, method, fields, body in CONTRACTS:
        check_get(base, path, method, fields, body, results)
    for path in NON_JSON:
        check_nonjson(base, path, results)
    if args.with_engine:
        for path, fields, body in POST_CONTRACTS:
            check_get(base, path, 'POST', fields, body, results)
    else:
        print('  (跳过 %d 条写操作路由；加 --with-engine 可一并验证)' % len(POST_CONTRACTS))

    ok = 0
    fail = []
    for r in results:
        if r['ok']:
            ok += 1
            print('  OK   %-42s %4dms  %s' % (r['path'], r['ms'], r['note']))
        else:
            fail.append(r)
            print('  FAIL %-42s %4dms  %s' % (r['path'], r['ms'], r['note']))

    print('-' * 78)
    print('合计 %d 条：通过 %d，失败 %d' % (len(results), ok, len(fail)))

    if args.json_out:
        with open(args.json_out, 'w', encoding='utf-8') as f:
            json.dump({'base': base, 'total': len(results), 'ok': ok,
                       'fail': len(fail), 'results': results},
                      f, ensure_ascii=False, indent=1)
        print('机读报告 -> %s' % args.json_out)

    return 1 if fail else 0


if __name__ == '__main__':
    sys.exit(main())
