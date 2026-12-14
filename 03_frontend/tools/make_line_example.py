# -*- coding: utf-8 -*-
"""make_line_example.py —— 生成「线路 + 班次」自动导入示例文件（并可一键导入）

背景：⑰「列车与线路导入」吃三种格式（JSON / 长表 CSV / 宽表 CSV），但"格式长什么样"
只用文字说明很容易写错一列 —— 于是踩过的坑会重复踩。本工具把三种格式**生成出来**，
并且能直接调 /api/trainline/parse 校验、/save 落盘、/apply 真跑一遍，
把"示例文件"从"看起来像"变成"确实能导入、确实能跑"。

站数默认取**当前线路拓扑**（/api/line/topology），所以换了站数也能生成匹配的示例
（站数不匹配会被 trainline.py 硬拒：`线路站数 X 与引擎口径 N 不一致`）。

用法：
    python tools/make_line_example.py                 # 生成三个示例文件到 examples/
    python tools/make_line_example.py --stations 24   # 为 24 站拓扑生成
    python tools/make_line_example.py --check         # 只校验（调 /api/trainline/parse）
    python tools/make_line_example.py --apply         # 生成并保存到 data/trains/（不跑引擎）
    python tools/make_line_example.py --apply --run   # 保存后立刻让引擎按它推演一遍
退出码：0 = 成功（--check/--apply 时要求全绿）。
"""
import argparse
import io
import json
import os
import sys
import urllib.error
import urllib.request

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))   # 03_frontend/
DEFAULT_SERVER = 'http://127.0.0.1:5010'
OUT_DIR = os.path.join(BASE, 'examples')

# 与引擎同口径：站间行程 100 s、停站 30 s、发车间隔 200 s（TRAIN_* 常量）
RUN_SEC = 100
STOP_SEC = 30
HEADWAY = 200


# ---------------------------------------------------------------- 生成
def build_line(n_st, interval_km, name):
    """线路表：只提供**展示口径**（站名/里程），站数必须与当前拓扑一致。"""
    return {
        'id': 'L1',
        'name': name,
        'stations': [{'id': s,
                      'name': '站%d' % s,
                      'km': round(interval_km * (s - 1), 3)}
                     for s in range(1, n_st + 1)],
    }


def build_trains(n_st, per_dir, headway, capacity, cars, run=RUN_SEC, stop=STOP_SEC):
    """每方向 per_dir 班次，逐站给出到发时刻。

    时刻公式与引擎的 GenerateTrainTimetable 完全一致：
        沿方向第 k 站（k 从 0 起）到达 = headway*i + (run+stop)*k，发车 = 到达 + stop
    这样"上一站发车 → 本站到达"恰好等于区间时分，不会触发
    「到达早于上一站发车」这类自相矛盾的警告。
    """
    trains = []
    tid = 0
    for i in range(per_dir):
        for d in (1, -1):
            tid += 1
            stops = []
            for k in range(n_st):
                st = (k + 1) if d > 0 else (n_st - k)
                arr = headway * i + (run + stop) * k
                stops.append({'station': st, 'arrive': arr, 'depart': arr + stop})
            trains.append({
                'trainID': tid,
                'service': ('1' if d > 0 else '2') + '%03d' % (i + 1),
                'direction': d,
                'capacity': capacity,
                'cars': cars,
                'stops': stops,
            })
    return trains


def build_json(n_st, per_dir, headway, capacity, cars, interval_km):
    return {
        'version': 1,
        'meta': {
            'name': '示例线路·%d站·每方向%d班' % (n_st, per_dir),
            'source': 'example',
            'note': '由 tools/make_line_example.py 生成。line 只提供站名/里程（展示口径）；'
                    '站数必须与当前线路拓扑一致（否则导入会被硬拒）；trains 里逐站给到发时刻。'
                    '注意：这是**格式示例**，班次规模不等于真实服务水平 —— 只有 %d 列车时'
                    '大量乘客会因等不到车而弃乘；要贴近真实请用 --trains 55（11000s / 200s 间隔）。'
                    % (per_dir * 2),
        },
        'defaults': {'capacity': capacity, 'cars': cars},
        'line': build_line(n_st, interval_km, '单线 %d 站示例线' % n_st),
        'trains': build_trains(n_st, per_dir, headway, capacity, cars),
    }


def build_csv_long(n_st, per_dir, headway, capacity, cars):
    """长表：一行一个停站（最通用，Excel 里最好编辑）。"""
    rows = ['trainID,direction,station,arrive,depart,capacity,cars']
    for t in build_trains(n_st, per_dir, headway, capacity, cars):
        for s in t['stops']:
            rows.append('%d,%d,%d,%d,%d,%d,%d' % (
                t['trainID'], t['direction'], s['station'],
                s['arrive'], s['depart'], t['capacity'], t['cars']))
    return '\n'.join(rows) + '\n'


def build_csv_wide(n_st, per_dir, headway, capacity, cars):
    """宽表：一行一列车，times 写 "站号:到达/发车"，空格分隔。"""
    rows = ['trainID,direction,capacity,cars,times']
    for t in build_trains(n_st, per_dir, headway, capacity, cars):
        times = ' '.join('%d:%d/%d' % (s['station'], s['arrive'], s['depart'])
                         for s in t['stops'])
        rows.append('%d,%d,%d,%d,%s' % (t['trainID'], t['direction'],
                                        t['capacity'], t['cars'], times))
    return '\n'.join(rows) + '\n'


# ---------------------------------------------------------------- HTTP
def _get(url, timeout=15):
    with urllib.request.urlopen(url, timeout=timeout) as r:
        return json.loads(r.read().decode('utf-8'))


def _rel(path, base=BASE):
    """跨盘符时 os.path.relpath 会抛 ValueError（C: 与 D:），此时退化为绝对路径。"""
    try:
        return os.path.relpath(path, base)
    except ValueError:
        return path


def _post(url, body, timeout=180):
    data = json.dumps(body).encode('utf-8')
    req = urllib.request.Request(url, data=data,
                                headers={'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode('utf-8'))
    except urllib.error.HTTPError as e:
        return {'ok': False, 'error': 'HTTP %s：%s' % (e.code, e.read()[:200])}
    except urllib.error.URLError as e:
        # 服务没起是最常见的情况：给一句能直接照做的提示，而不是甩一段 traceback
        return {'ok': False,
                'error': '连不上服务（%s）：先在 03_frontend 里跑 run.bat，或确认 --server 地址' % e.reason}


def server_topology(server):
    """取当前线路拓扑站数；服务没起就退回 20（并如实提示）。"""
    try:
        t = _get(server + '/api/line/topology')
        n = int(t.get('stationCount') or 0)
        if n > 0:
            return n, t
    except Exception:
        pass
    return 20, {}


# ---------------------------------------------------------------- 主流程
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--stations', type=int, default=0, help='站数（0=取当前拓扑）')
    ap.add_argument('--trains', type=int, default=12, help='每方向班次数（默认 12）')
    ap.add_argument('--headway', type=int, default=HEADWAY, help='发车间隔（秒，默认 200）')
    ap.add_argument('--capacity', type=int, default=2000, help='定员（默认 2000）')
    ap.add_argument('--cars', type=int, default=4, help='编组车厢数（默认 4）')
    ap.add_argument('--interval-km', type=float, default=2.0, help='站间距（km，默认 2.0）')
    ap.add_argument('--out-dir', default=OUT_DIR)
    ap.add_argument('--server', default=DEFAULT_SERVER)
    ap.add_argument('--check', action='store_true', help='调 /api/trainline/parse 校验三个文件')
    ap.add_argument('--apply', action='store_true', help='再把 JSON 保存到 data/trains/')
    ap.add_argument('--run', action='store_true', help='保存后按它真跑一遍引擎（隐含 --apply）')
    args = ap.parse_args()

    n_topo, topo = server_topology(args.server)
    n_st = args.stations or n_topo
    if args.stations and args.stations != n_topo:
        print('[warn] 你指定了 %d 站，但当前拓扑是 %d 站 —— 导入时会被硬拒（线路站数不一致）。'
              % (args.stations, n_topo))
        print('       要改拓扑：⑰「线路拓扑」→ 填 %d → 应用并重跑。' % args.stations)

    doc = build_json(n_st, args.trains, args.headway, args.capacity, args.cars, args.interval_km)
    # 三个文件：(格式, 文件名, 内容)。文件名用 ASCII，避免任何工具链把它当路径参数传下去
    files = [
        ('json', 'example_line_%dst.json' % n_st,
         json.dumps(doc, ensure_ascii=False, indent=1) + '\n'),
        ('csv', 'example_line_%dst_long.csv' % n_st,
         build_csv_long(n_st, args.trains, args.headway, args.capacity, args.cars)),
        ('csv', 'example_line_%dst_wide.csv' % n_st,
         build_csv_wide(n_st, args.trains, args.headway, args.capacity, args.cars)),
    ]

    if not os.path.isdir(args.out_dir):
        os.makedirs(args.out_dir)

    print('线路拓扑：%d 站%s' % (n_st, '（当前生效拓扑）' if not args.stations else '（指定）'))
    print('生成：%d 个班次/方向 × 2 方向 = %d 列车，每车 %d 站，共 %d 条停站记录'
          % (args.trains, args.trains * 2, n_st, args.trains * 2 * n_st))
    print('-' * 78)
    for fmt, name, text in files:
        path = os.path.join(args.out_dir, name)
        with io.open(path, 'w', encoding='utf-8', newline='') as f:
            f.write(text)
        print('  %-28s %-6s %8d 字符  %s' % (name, fmt, len(text),
                                             _rel(path)))
    print('-' * 78)

    if not (args.check or args.apply or args.run):
        print('提示：加 --check 校验格式；加 --apply 一键保存到 data/trains/；加 --run 再真跑一遍。')
        return 0

    # ---- 校验三个文件 ----
    ok_all = True
    for fmt, name, text in files:
        r = _post(args.server + '/api/trainline/parse',
                  {'text': text, 'format': fmt, 'name': os.path.splitext(name)[0],
                   'source': 'example'})
        if not isinstance(r, dict):
            r = {'ok': False, 'error': '响应异常'}
        good = bool(r.get('ok'))
        ok_all = ok_all and good
        print('  [%s] %-28s 错误 %s / 警告 %s%s' % (
            'OK ' if good else 'FAIL', name,
            r.get('errorTotal', '-'), r.get('warnTotal', '-'),
            '' if good else ('  — ' + str(r.get('error') or r.get('errors'))[:160])))
    print('-' * 78)
    if not ok_all:
        print('校验未全绿，后续保存/运行已跳过。')
        return 1

    json_name, json_text = files[0][1], files[0][2]
    if not (args.apply or args.run):
        print('校验通过（加 --apply 可一键保存到 data/trains/）。')
        return 0

    # ---- 保存 ----
    sv = _post(args.server + '/api/trainline/save',
               {'text': json_text, 'format': 'json',
                'name': os.path.splitext(json_name)[0], 'source': 'example'})
    if not sv.get('ok'):
        print('保存失败：%s' % (sv.get('error') or sv))
        return 1
    print('已保存：%s（stem=%s）' % (sv.get('json'), sv.get('stem')))
    if not args.run:
        print('提示：⑰ 里点「按导入时刻表运行」即让引擎按它铺事件；或加 --run 由本脚本代劳。')
        return 0

    # ---- 真跑 ----
    print('按导入时刻表运行引擎（约 10 s）…')
    rn = _post(args.server + '/api/trainline/apply', {'stem': sv.get('stem')}, timeout=900)
    if not rn.get('ok'):
        print('运行失败：%s' % (rn.get('error') or rn))
        return 1
    print('运行完成：returncode=%s elapsed=%ss' % (rn.get('returncode'), rn.get('elapsed')))
    print('去 ⑧ 列车运行图 / ① 仿真总览 看导入是否生效（dataset.scenario.timetableMode 应为 imported）。')
    return 0


if __name__ == '__main__':
    sys.exit(main())
