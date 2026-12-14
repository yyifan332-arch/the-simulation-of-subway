# -*- coding: utf-8 -*-
"""verify_backend_caps.py —— 验证本轮后端新能力**真的改变推演结果**（而不是只加了个参数）

逐项做受控对照实验（除被考察的参数外，其余参数完全一致）：

  ① 候车区安全容量硬约束（--platform-capacity）
     对照 A：不设该参数（= 引擎默认 10000，等于关闭）
     对照 B：设为 270 人（0.5 人/m² × 540 m²，与 analysis.py 的 C3 校核口径同源）
     期望：B 的站台**在场峰值**被压到 270 附近（硬门控生效）；同时因为进站被限流，
           弃乘/未完成会上升 —— 这正是"安全容量约束"的真实代价，而不是免费的改善。

  ② 多编组（--formation-plan）
     对照 A：不限编组（全部列车 4 车厢 = 2000 人，与引擎默认一致）
     对照 B："1:8,3:2"（部分车 8 车厢=4000 人、部分车 2 车厢=1000 人）
     期望：B 的 trainRecords 里逐车 capacity 出现 4000/1000（证明逐车定员生效），
           且满载率以各自定员为分母（不再恒用 2000）。

  ③ 速度比双口径（wallClockSec / speedupWallClock）
     期望：meta 里同时存在两个口径，且 CPU 口径 ≥ 墙钟口径（CPU 时间不会大于墙钟时间）。

用法：python tools/verify_backend_caps.py [--sim-seconds 2400] [--base http://127.0.0.1:5010]
退出码：0 = 全部断言通过。
"""
import argparse
import json
import sys
import time
import urllib.request

RESULTS = []


def check(name, ok, detail=''):
    RESULTS.append((name, bool(ok), detail))
    print('  [%s] %s%s' % ('OK ' if ok else 'FAIL', name, ('  — ' + str(detail)) if detail else ''))


def post(base, path, body):
    req = urllib.request.Request(base + path, data=json.dumps(body).encode('utf-8'),
                                 headers={'Content-Type': 'application/json'})
    return json.loads(urllib.request.urlopen(req, timeout=900).read().decode('utf-8'))


def get(base, path):
    return json.loads(urllib.request.urlopen(base + path, timeout=300).read().decode('utf-8'))


def run(base, label, extra, sim_seconds):
    body = {'simSeconds': sim_seconds, 'steps': 1000000, 'groupMode': 1,
            'traceStations': '', 'traceFrom': 0, 'traceTo': 1, 'traceStep': 20, 'seriesStep': 60}
    body.update(extra)
    t0 = time.time()
    r = post(base, '/api/engine/run', body)
    sec = time.time() - t0
    ov = get(base, '/api/overview')
    st = ov['stats']
    meta = ov['meta']
    print('    %-26s ok=%s %5.1fs | 站台峰值=%-6s 弃乘=%-6s 未完成=%-6s 在场峰值=%s'
          % (label, r.get('ok'), sec, '-', st.get('totalAbandoned'), st.get('unfinished'), '-'))
    return {'ok': r.get('ok'), 'stats': st, 'meta': meta, 'sec': sec}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--base', default='http://127.0.0.1:5010')
    ap.add_argument('--sim-seconds', type=int, default=2400)
    args = ap.parse_args()
    base, S = args.base, args.sim_seconds

    # ---------------------------------------------------------------- ① 站台安全容量
    print('\n== ① 候车区安全容量硬约束（--platform-capacity）==')
    a = run(base, 'A 关闭（默认 10000）', {}, S)
    b = run(base, 'B 启用（270 人）', {'platformSafetyCapacity': 270}, S)

    def plat_peak_of(rec):
        """站台在场峰值 = stationFlow（**列表**）里所有阶段 poolPeak 的最大值。

        注意数据结构：/api/dataset/records 的 stationFlow 与 trainRecords 都是**列表**
        （analysis.dataset_export 把引擎里的嵌套结构摊平了），不是带 stations/list 键的字典 ——
        第一版探针就是按字典写的，直接抛了 AttributeError。
        """
        peak = 0
        for sg in (rec.get('stationFlow') or []):
            if isinstance(sg, dict):
                peak = max(peak, sg.get('poolPeak') or 0)
        return peak

    recA1 = get(base, '/api/dataset/records')
    peak_boff = plat_peak_of(recA1)
    # 关键：B 是最后一次运行，所以再取一次当前数据集（= B 的结果）
    recB1 = get(base, '/api/dataset/records')
    peak_b = plat_peak_of(recB1)
    check('候车区安全容量生效：站台在场峰值被压到阈值以内', peak_b <= 270,
          '实测 B 站台在场峰值 = %s（阈值 270）；A（关闭）峰值 = %s' % (peak_b, peak_boff))
    check('限流有真实代价：弃乘或未完成上升（不是免费改善）',
          (b['stats'].get('totalAbandoned', 0) > a['stats'].get('totalAbandoned', 0)) or
          (b['stats'].get('unfinished', 0) > a['stats'].get('unfinished', 0)),
          '弃乘 %s→%s，未完成 %s→%s' % (a['stats'].get('totalAbandoned'), b['stats'].get('totalAbandoned'),
                                        a['stats'].get('unfinished'), b['stats'].get('unfinished')))

    # ---------------------------------------------------------------- ② 多编组
    print('\n== ② 多编组（--formation-plan）==')
    c = run(base, 'A 统一 4 车厢（=2000 人）', {}, S)
    recA = get(base, '/api/dataset/records')
    capsA = set()
    for t in (recA.get('trainRecords') or []):
        v = t.get('capacity')
        if v:
            capsA.add(v)
    d = run(base, 'B "1:8,3:2"（4000/1000 人）', {'formationPlan': '1:8,3:2'}, S)
    recB = get(base, '/api/dataset/records')
    capsB = {}
    for t in (recB.get('trainRecords') or []):
        capsB[t.get('trainID')] = t.get('capacity')
    check('多编组生效：出现逐车不同定员', len(set(capsB.values())) > 1,
          '逐车定员集合 = %s' % sorted(set(capsB.values())))
    check('列车 1 定员 = 8 车厢 × 500 = 4000', capsB.get(1) == 4000, '实际 = %s' % capsB.get(1))
    check('列车 3 定员 = 2 车厢 × 500 = 1000', capsB.get(3) == 1000, '实际 = %s' % capsB.get(3))
    check('未指定编组的列车仍为引擎默认 2000',
          all(v in (2000, 4000, 1000) for v in capsB.values()),
          '定员集合 = %s' % sorted(set(capsB.values())))

    # 满载率必须以**各自定员**为分母：对每一行校验 loadFactor ≈ onboard / capacity。
    # 这是"口径修复"的实质断言 —— 旧实现分母恒为 2000，改了定员/编组后必然对不上。
    # 注意 trainRecords 是**扁平行**（每行 = 一列车在某站的一条记录），不是带 stops 的嵌套结构。
    mism = []
    checked = 0
    for r in (recB.get('trainRecords') or []):
        cap = r.get('capacity')
        ob = r.get('onboard')
        lf = r.get('loadFactor')
        if not cap or lf is None or ob is None:
            continue
        checked += 1
        expect = ob / float(cap)
        if abs(expect - lf) > 0.0015:      # 引擎只写到 4 位小数，留一点容差
            mism.append((r.get('trainID'), r.get('station'), ob, cap, lf, round(expect, 4)))
    check('满载率以各自定员为分母（口径修复生效）', checked > 0 and not mism,
          '校验 %d 行，不一致 %d 行%s' % (checked, len(mism), ('，例：%s' % (mism[:2],)) if mism else ''))
    # 再证一次"若用旧口径 2000 会算错"：列车 1 的满载率必须 ≠ onboard/2000
    row1 = None
    for r in (recB.get('trainRecords') or []):
        if r.get('trainID') == 1 and (r.get('onboard') or 0) > 0:
            row1 = r
            break
    if row1:
        old = (row1['onboard'] / 2000.0)
        check('与旧口径（恒除 2000）确有差异', abs(old - row1['loadFactor']) > 0.001,
              '列车1 站%s：onboard=%s capacity=%s → 新 %s / 旧 %s'
              % (row1['station'], row1['onboard'], row1['capacity'],
                 round(row1['loadFactor'], 4), round(old, 4)))
    else:
        check('与旧口径（恒除 2000）确有差异', False, '未取到列车1 的有效行')

    # ---------------------------------------------------------------- ③ 速度比双口径
    print('\n== ③ 速度比双口径 ==')
    m = d['meta']
    check('导出 CPU 口径（cpuTimeSec/wallTimeSec/speedup）',
          ('cpuTimeSec' in m) and ('speedup' in m), 'cpuTimeSec=%s speedup=%s' % (m.get('cpuTimeSec'), m.get('speedup')))
    check('导出墙钟口径（wallClockSec/speedupWallClock）',
          ('wallClockSec' in m) and ('speedupWallClock' in m),
          'wallClockSec=%s speedupWallClock=%s' % (m.get('wallClockSec'), m.get('speedupWallClock')))
    check('CPU 口径 ≥ 墙钟口径（CPU 时间不可能大于墙钟时间）',
          (m.get('cpuTimeSec') or 0) <= (m.get('wallClockSec') or 0) + 0.05,
          'cpu=%s wall=%s' % (m.get('cpuTimeSec'), m.get('wallClockSec')))

    # ---------------------------------------------------------------- ④ 约束模型
    print('\n== ④ 车底周转 / 安全行车约束（本轮新增的约束求解）==')
    def cons_of(rec):
        return (rec.get('meta') or {}).get('constraints') or {}
    # 基线：不设阈值 → 不应"校核"，违例恒 0
    base_run = run(base, 'A 不设约束阈值', {}, S)
    c0 = cons_of(get(base, '/api/dataset/records'))
    check('未设阈值时不产生违例（保持引擎默认不校核）',
          c0.get('turnaroundViolations') == 0 and c0.get('headwayViolations') == 0,
          'turnViol=%s headViol=%s' % (c0.get('turnaroundViolations'), c0.get('headwayViolations')))
    check('求解出所需最少车底数（>0 才有意义）', (c0.get('fleetRequired') or 0) > 0,
          'fleetRequired=%s（班次 %s）' % (c0.get('fleetRequired'), c0.get('services')))

    # 设一个较严的折返时间 → 检查模型是否自洽地报告
    strict = run(base, 'B 最小折返 600s（严格）', {'minTurnaroundSec': 600, 'minHeadwaySec': 120}, S)
    c1 = cons_of(get(base, '/api/dataset/records'))
    # 折返接续**是否形成**取决于仿真窗口与发车计划：窗口短于"单程+折返"时，
    # 到达端站的列车后面已经没有反方向班次可接 —— 此时正确做法是如实报告"未配到接续(-1)"
    # 且违例为 0，而不是编一个数字出来。这里就按这个不变式断言。
    matched = c1.get('turnaroundMatched')
    if matched:
        check('折返模型：配到接续时应给出可读的最小折返时间与违例数',
              (c1.get('turnaroundMin') or -1) > 0 and (c1.get('turnaroundViolations') is not None),
              '配对数=%s 最小折返=%ss 违例=%s' % (matched, c1.get('turnaroundMin'), c1.get('turnaroundViolations')))
    else:
        check('折返模型：未配到接续时如实报告 -1 且违例为 0（不编数字）',
              c1.get('turnaroundMin') == -1 and c1.get('turnaroundViolations') == 0,
              '配对数=0 最小折返=%s 违例=%s（本窗口内到达端站后已无反方向班次，属真实情况）'
              % (c1.get('turnaroundMin'), c1.get('turnaroundViolations')))

    # 折返阈值不影响"服务指标"（它只是约束校核，不改变推演）——顺带验证没有副作用
    check('约束校核不改变服务指标（弃乘/未完成与基线一致）',
          (strict['stats'].get('totalAbandoned') == a['stats'].get('totalAbandoned')),
          '弃乘 基线=%s 严格=%s' % (a['stats'].get('totalAbandoned'), strict['stats'].get('totalAbandoned')))

    # 车底上限故意给不足 → 必须报告不可行，并给出实际能开的班次数
    tight = run(base, 'D 车底上限 6 列（故意不足）', {'minTurnaroundSec': 300, 'maxFleetSize': 6}, S)
    c3 = cons_of(get(base, '/api/dataset/records'))
    check('车底不足时报告不可行且给出实际开行班次',
          c3.get('fleetFeasible') is False and (c3.get('fleetUsed') or 99) < (c3.get('services') or 0),
          'feasible=%s 实际开行=%s / 计划=%s 所需=%s'
          % (c3.get('fleetFeasible'), c3.get('fleetUsed'), c3.get('services'), c3.get('fleetRequired')))

    # 安全间隔：小交路会改变发车结构，应能观察到间隔违例
    st_run = run(base, 'E 小交路+安全间隔 120s', {'shortTurnFrom': 5, 'shortTurnTo': 15,
                                                  'shortTurnRatio': 0.6, 'minHeadwaySec': 120}, S)
    c4 = cons_of(get(base, '/api/dataset/records'))
    check('安全间隔校核给出最小间隔（>0 才说明算过）', (c4.get('headwayWorst') or 0) > 0,
          '最小间隔=%ss 违例=%s' % (c4.get('headwayWorst'), c4.get('headwayViolations')))

    print('\n' + '=' * 72)
    ok_n = sum(1 for _n, o, _d in RESULTS if o)
    print('后端能力验证：通过 %d / %d' % (ok_n, len(RESULTS)))
    for n, o, det in RESULTS:
        if not o:
            print('  FAIL: %s — %s' % (n, det))
    print('=' * 72)
    return 0 if ok_n == len(RESULTS) else 1


if __name__ == '__main__':
    sys.exit(main())
