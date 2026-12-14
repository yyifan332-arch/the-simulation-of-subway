# -*- coding: utf-8 -*-
"""
compose_run.py —— 单后端「一次跑齐」

历史：这个文件原来是双后端合并脚本（运营侧 yyf + 乘客侧 test01 + 合并）。
2026-10-30 起换成新 test01 单后端：**一个 exe 直接写全 19 键**，不再有合并步骤。
文件名保留，是为了让 run.bat 等既有入口不用改。

用法：
    python tools/compose_run.py                      # 按 data/nt_profile.json 跑
    python tools/compose_run.py --sim-seconds 12000  # 覆盖仿真时长
    python tools/compose_run.py --rebuild            # 强制重编引擎主机
    python tools/compose_run.py --build-only         # 只编不跑

退出码：0 = 数据集可用；非 0 = 失败
"""
from __future__ import print_function

import argparse
import io
import json
import os
import subprocess
import sys
import time

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))   # 03_frontend/
ROOT = os.path.dirname(BASE)
DATA = os.path.join(BASE, 'data')
ENGINE = os.path.join(BASE, 'engine')
BACKEND = os.path.join(ROOT, '01_backend_test01')
SRC = os.path.join(ENGINE, 'nt_export.cpp')
EXE = os.path.join(ENGINE, 'nt_export.exe')
PROFILE = os.path.join(DATA, 'nt_profile.json')

COMPILERS = [
    r'D:\MinGW64\bin\g++.exe',
    r'C:\MinGW64\bin\g++.exe',
    r'D:\dev-c++\Dev-Cpp\MinGW64\bin\g++.exe',
    r'C:\msys64\mingw64\bin\g++.exe',
    r'C:\MinGW\bin\g++.exe',
    r'C:\TDM-GCC-64\bin\g++.exe',
]


def find_compiler():
    for c in COMPILERS:
        if os.path.isfile(c):
            return c
    for c in ('g++', 'g++.exe'):
        for p in os.environ.get('PATH', '').split(os.pathsep):
            f = os.path.join(p, c)
            if os.path.isfile(f):
                return f
    return None


def load_profile():
    prof = {}
    try:
        with io.open(PROFILE, 'r', encoding='utf-8') as f:
            prof = json.load(f) or {}
    except Exception:
        prof = {}
    for k in ('line', 'timetable', 'schedule'):
        v = prof.get(k)
        if v and not os.path.isabs(v):
            prof[k] = os.path.join(ROOT, v.replace('/', os.sep))
    return prof


def needs_build():
    if not os.path.isfile(EXE):
        return True
    exe_t = os.path.getmtime(EXE)
    for p in (SRC,
              os.path.join(ENGINE, 'nt_ops_export.h'),
              os.path.join(BACKEND, 'include', 'Simulation.h')):
        if os.path.isfile(p) and os.path.getmtime(p) > exe_t:
            return True
    return False


def build(force=False):
    if not force and not needs_build():
        print('[build] nt_export.exe 已是最新，跳过')
        return 0
    comp = find_compiler()
    if not comp:
        print('[err] 未找到 g++（请装 MinGW-w64）')
        return 1
    cmd = [comp, '-O2', '-std=c++11', '-w',
           '-I', os.path.join(BACKEND, 'include'), SRC, '-o', EXE]
    print('[build] %s' % ' '.join(cmd))
    t0 = time.time()
    p = subprocess.run(cmd, cwd=ENGINE, capture_output=True)
    out = (p.stdout or b'').decode('utf-8', 'replace') + (p.stderr or b'').decode('utf-8', 'replace')
    print('[build] rc=%d  %.1fs' % (p.returncode, time.time() - t0))
    if p.returncode != 0:
        print(out[-3000:])
    return p.returncode


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--sim-seconds', type=int, default=0, help='覆盖档案里的仿真时长')
    ap.add_argument('--series-step', type=int, default=0)
    ap.add_argument('--trace-stations', default='')
    ap.add_argument('--trace-from', type=int, default=-1)
    ap.add_argument('--trace-to', type=int, default=-1)
    ap.add_argument('--rebuild', action='store_true')
    ap.add_argument('--build-only', action='store_true')
    ap.add_argument('--schedule', default='', help=argparse.SUPPRESS)
    # 兼容旧参数：双后端时代的 --ops-only 现在没有意义，收下并忽略
    ap.add_argument('--ops-only', action='store_true', help=argparse.SUPPRESS)
    args = ap.parse_args()

    rc = build(force=args.rebuild)
    if rc != 0:
        return rc
    if args.build_only:
        return 0

    prof = load_profile()
    sim_seconds = args.sim_seconds or int(prof.get('simSeconds') or 11000)
    series_step = args.series_step or int(prof.get('seriesStep') or 10)
    trace_st = args.trace_stations or ','.join(str(x) for x in (prof.get('traceStations') or [5, 12, 17]))
    trace_from = args.trace_from if args.trace_from >= 0 else int(prof.get('traceFrom') or 300)
    trace_to = args.trace_to if args.trace_to >= 0 else int(prof.get('traceTo') or 2400)

    schedule = args.schedule or prof.get('schedule') or os.path.join(DATA, 'schedules', 'default.csv')
    if not os.path.isfile(schedule):
        print('[err] 需求表不存在：%s' % schedule)
        return 2

    cmd = [EXE,
           '--sim-seconds', str(sim_seconds),
           '--steps', '1000000',
           '--trace-stations', trace_st,
           '--trace-from', str(trace_from),
           '--trace-to', str(trace_to),
           '--trace-step', '1',
           '--series-step', str(series_step),
           '--stage-seconds', '900',
           '--schedule', schedule,
           '--out', DATA]
    if prof.get('line') and prof.get('timetable'):
        if not os.path.isfile(prof['line']):
            print('[err] 线路 CSV 不存在：%s' % prof['line'])
            return 2
        if not os.path.isfile(prof['timetable']):
            print('[err] 时刻表 CSV 不存在：%s' % prof['timetable'])
            return 2
        cmd += ['--line', prof['line'], '--timetable', prof['timetable']]
        print('[run] 场景=%s  线路=%s' % (prof.get('name') or '(未命名)', os.path.basename(prof['line'])))
    else:
        print('[run] 场景=%s（后端内置默认模型 20 站/200s）' % (prof.get('name') or '默认模型'))
    print('[run] %s' % ' '.join(cmd))

    t0 = time.time()
    p = subprocess.run(cmd, cwd=ENGINE, capture_output=True)
    out = (p.stdout or b'').decode('utf-8', 'replace')
    err = (p.stderr or b'').decode('utf-8', 'replace')
    print('[run] rc=%d  wall=%.2fs' % (p.returncode, time.time() - t0))
    for line in (out + err).splitlines():
        if line.strip() and not line.startswith('[capability]'):
            print('      ' + line)
    if p.returncode != 0:
        return p.returncode

    ds_path = os.path.join(DATA, 'dataset.json')
    if not os.path.isfile(ds_path):
        print('[err] 引擎没有写出 dataset.json')
        return 3
    with io.open(ds_path, 'r', encoding='utf-8') as f:
        ds = json.load(f)
    st = ds.get('stats') or {}
    cfg = ds.get('config') or {}
    print('[ok] 键数=%d  站点=%s  车次=%s  车底=%s' % (
        len(ds), (ds.get('meta') or {}).get('stationCount'),
        (cfg.get('train') or {}).get('serviceCount'), (cfg.get('train') or {}).get('trainSetCount')))
    print('     出站 %s / 弃乘 %s / 未完成 %s / 候车 %.2f s / 行程 %.2f s' % (
        st.get('totalDeparted'), st.get('totalAbandoned'), st.get('unfinished'),
        st.get('averageWaitTime') or 0, st.get('averageTravelTime') or 0))
    return 0


if __name__ == '__main__':
    sys.exit(main())
