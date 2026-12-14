# -*- coding: utf-8 -*-
"""
demand.py —— 随机客流生成（非齐次泊松到达 + 走行/等待/换乘属性分布）

定位：test01 的乘客生成是"读 CSV 里的固定到达时刻"。本模块**不改引擎**，
      而是生成符合随机客流假设的计划表 CSV，交给引擎读取 —— 于是
      「到达分布」这一项不确定性就被真正引入了。

空间分布（OD）默认**复用现有计划表的经验 OD 分布**：时间随机、空间结构保持，
这样客流总量与流向都可控，便于与固定计划表做对照实验。
"""
import csv
import io
import json
import math
import os
import random

import engine_host as EH


# ---------------------------------------------------------------------------
# λ(t) 时段到达率预设（单位：人/秒，全线合计）
# 参考：test01 自带计划表在 0~10000 s 内到达 40000 人 → 平均 λ ≈ 4.0 人/秒
# ---------------------------------------------------------------------------
PROFILES = {
    'flat': {
        'label': '平峰（恒定 λ）',
        'desc': '全日恒定到达率，作为对照基线',
        'points': [(0, 4.0)],
    },
    'am_peak': {
        'label': '早高峰（单峰）',
        'desc': '7:00 前低平、7:00–9:00 高峰、之后回落（按仿真秒折算）',
        'points': [(0, 2.0), (1800, 2.5), (2400, 9.0), (5400, 8.0), (6600, 3.0), (9000, 2.0)],
    },
    'pm_peak': {
        'label': '晚高峰（单峰）',
        'desc': '晚高峰形态，峰值后移',
        'points': [(0, 2.0), (3600, 2.5), (6000, 3.0), (7200, 9.0), (9600, 8.0), (11000, 2.5)],
    },
    'double_peak': {
        'label': '双峰（早+晚）',
        'desc': '早晚各一个高峰，中间平峰',
        'points': [(0, 2.0), (1800, 3.0), (3600, 8.5), (5400, 2.5), (7200, 3.0), (9000, 8.5), (11000, 2.0)],
    },
    'ramp': {
        'label': '线性增长',
        'desc': '到达率从低到高线性增长，用于压力测试',
        'points': [(0, 1.0), (11000, 9.0)],
    },
}


def profiles():
    return {'ok': True, 'profiles': [
        {'key': k, 'label': v['label'], 'desc': v['desc'], 'points': v['points'],
         'avgLambda': round(sum(p[1] for p in v['points']) / len(v['points']), 2)}
        for k, v in PROFILES.items()],
        'note': 'λ 单位为人/秒（全线合计）。test01 自带计划表的平均 λ ≈ 4.0 人/秒，'
                '全周期 40000 人，可作为对照基准。'}


def _lambda_at(points, t):
    """分段线性插值 λ(t)。"""
    if not points:
        return 0.0
    if t <= points[0][0]:
        return points[0][1]
    for i in range(1, len(points)):
        t0, v0 = points[i - 1]
        t1, v1 = points[i]
        if t <= t1:
            if t1 == t0:
                return v1
            return v0 + (v1 - v0) * (t - t0) / float(t1 - t0)
    return points[-1][1]


def _poisson(rng, lam):
    """Knuth 算法（λ 较小时高效；本场景 λ ≤ 10）。"""
    if lam <= 0:
        return 0
    if lam > 30:                      # 兜底：正态近似
        return max(0, int(rng.gauss(lam, math.sqrt(lam)) + 0.5))
    L = math.exp(-lam)
    k, p = 0, 1.0
    while True:
        k += 1
        p *= rng.random()
        if p <= L:
            return k - 1


def _load_od_reference():
    """从 test01 自带计划表提取经验 OD 分布（起点站、终点站、等待容忍）。"""
    p = EH.nt_profile().get('schedule') or os.path.join(EH.TEST01, 'passenger_schedule.csv')   # [nt]
    od = {}
    waits = []
    mtcs = []
    if not os.path.isfile(p):
        return None
    n = 0
    with io.open(p, 'r', encoding='utf-8-sig', errors='replace', newline='') as f:
        rdr = csv.reader(f)
        next(rdr, None)
        for row in rdr:
            if len(row) < 4 or not (row[0] or '').strip():
                continue
            try:
                ss = int(row[1]); ds = int(row[2])
                mw = int(row[3]) if row[3] else 600
                mtc = int(row[4]) if len(row) > 4 and row[4] else 1
            except ValueError:
                continue
            if ss <= 0 or ds <= 0 or ss == ds:
                continue
            od[(ss, ds)] = od.get((ss, ds), 0) + 1
            if len(waits) < 20000:
                waits.append(mw)
                mtcs.append(mtc)
            n += 1
            if n >= 60000:
                break
    if not od:
        return None
    keys = list(od.keys())
    weights = [od[k] for k in keys]
    tot = float(sum(weights))
    cum = []
    acc = 0.0
    for w in weights:
        acc += w / tot
        cum.append(acc)
    return {'keys': keys, 'cum': cum, 'waits': waits or [600], 'mtcs': mtcs or [1],
            'odSize': len(keys), 'samples': n}


def generate(params=None):
    """
    生成随机客流的乘客计划表 CSV。

    params:
      profileKey   时段到达率预设（flat/am_peak/pm_peak/double_peak/ramp）或 'custom'
      profile      自定义 λ 折线 [{t, lambda}, ...]（profileKey='custom' 时使用）
      simSeconds   覆盖时长（秒）
      scale        总体倍率（1.0 = 预设原值）
      seed         随机种子（默认 20261006）
      waitMean/waitStd   最大等待容忍的正态参数（默认沿用经验分布）
      maxTransfer        最大换乘次数（默认沿用经验分布）
      outName      输出文件名（默认 generated_schedule.csv）
    """
    params = params or {}
    sim_seconds = int(params.get('simSeconds') or 11000)
    scale = float(params.get('scale') or 1.0)
    seed = int(params.get('seed') or 20261006)
    out_name = params.get('outName') or 'generated_schedule.csv'
    if not out_name.endswith('.csv'):
        out_name += '.csv'

    # ---- λ(t) ----
    key = params.get('profileKey') or 'flat'
    if key == 'custom' and params.get('profile'):
        pts = [(int(p['t']), float(p['lambda'])) for p in params['profile']]
        pts.sort()
        label = '自定义'
    elif key in PROFILES:
        pts = list(PROFILES[key]['points'])
        label = PROFILES[key]['label']
    else:
        return {'ok': False, 'error': '未知的到达率预设：%s（可用：%s）'
                % (key, ','.join(PROFILES.keys()))}
    pts = [(t, v * scale) for t, v in pts]

    # ---- 空间分布 ----
    ref = _load_od_reference()
    if ref is None:
        return {'ok': False, 'error': '无法读取 test01 计划表以提取 OD 经验分布'}
    rng = random.Random(seed)

    # ---- 逐秒抽样 ----
    rows = []
    lam_sum = 0.0
    peak_lam = 0.0
    per_stage = {}
    stage = int(params.get('stageSeconds') or 900)
    stage_counts = {}

    for t in range(sim_seconds):
        lam = _lambda_at(pts, t)
        if lam <= 0:
            continue
        lam_sum += lam
        if lam > peak_lam:
            peak_lam = lam
        n = _poisson(rng, lam)
        if n <= 0:
            continue
        si = t // stage
        stage_counts[si] = stage_counts.get(si, 0) + n
        for _ in range(n):
            r = rng.random()
            # 二分查累积分布
            lo, hi = 0, len(ref['cum']) - 1
            while lo < hi:
                mid = (lo + hi) // 2
                if ref['cum'][mid] < r:
                    lo = mid + 1
                else:
                    hi = mid
            ss, ds = ref['keys'][lo]
            if 'waitMean' in params and params.get('waitMean'):
                mw = max(30, int(rng.gauss(float(params['waitMean']),
                                           float(params.get('waitStd') or 120))))
            else:
                mw = rng.choice(ref['waits'])
            mtc = int(params.get('maxTransfer')) if params.get('maxTransfer') is not None \
                else rng.choice(ref['mtcs'])
            rows.append((t, ss, ds, mw, mtc))

    rows.sort(key=lambda x: x[0])
    out_path = os.path.join(EH.DATA, out_name)
    with io.open(out_path, 'w', encoding='utf-8', newline='') as f:
        w = csv.writer(f)
        w.writerow(['ArrivalTime', 'StartStationID', 'DestinationStationID',
                    'MaxWaitTime', 'MaxTransferCount'])
        for r in rows:
            w.writerow(r)

    total = len(rows)
    st = os.stat(out_path)
    # 分阶段到达量（供前端画对照曲线）
    stages = [{'stage': k, 't0': k * stage, 't1': (k + 1) * stage - 1, 'arrivals': v}
              for k, v in sorted(stage_counts.items())]
    return {
        'ok': True, 'file': out_name, 'path': out_path,
        'relPath': os.path.relpath(out_path, EH.ROOT),
        'sizeBytes': st.st_size,
        'totalPassengers': total,
        'simSeconds': sim_seconds,
        'profileKey': key, 'profileLabel': label, 'profilePoints': pts,
        'scale': scale, 'seed': seed,
        'avgLambda': round(total / float(sim_seconds), 3),
        'peakLambda': round(peak_lam, 3),
        'odSize': ref['odSize'], 'odSamples': ref['samples'],
        'stageSeconds': stage, 'stages': stages,
        'preview': rows[:12],
        'note': '已生成非齐次泊松到达的需求计划表。用它替换 test01 自带的计划表即可让引擎'
                '在随机客流下推演（引擎本身不做随机化，随机性在到达时刻的分布上）。',
        'compare': {'builtinAvgLambda': 4.0,
                    'builtinTotal': 40000,
                    'hint': '自带计划表约 40000 人 / 平均 λ≈4.0 人/秒，可用于对照。'},
    }


def list_generated():
    out = []
    for name in sorted(os.listdir(EH.DATA)):
        if name.endswith('.csv'):
            p = os.path.join(EH.DATA, name)
            s = EH._stat(p)
            if s:
                s['name'] = name
                out.append(s)
    return {'ok': True, 'files': out}
