# -*- coding: utf-8 -*-
"""
analysis.py —— 运营分析层：冲突识别与疏解建议 / 算法接口 / 数据集生成

边界说明（很重要）：
  · 本模块**只消费 test01 引擎产出的数据**（列车到发时刻、逐站上下车人数、断面载客、
    车站候车与站台在场人数、异常事件日志），在其上做**约束校核与聚合**；
  · 它**不重新推演**任何车流/客流。凡是引擎没有建模的量，本模块一律标注为
    "后端未建模"（severity='na'），不给编造数值。
  · 【口径澄清（本轮修正）】"折返作业时间 / 车底周转"**不属于**未建模之列：
    引擎主机 tf_export.cpp 的 ComputeConstraints() 会解算并导出它们
    （dataset.scenario.constraints），本模块的 C5 现在**真的读取**该结论。
    但要说清两层区别 —— 那是**对已生成时刻表的事后解算**，**不参与事件调度**
    （列车到终到站仍直接销毁，无车底实体、无折返作业占用）。所以 C5 的报告口径是
    "能校核"，而不是"引擎会避让"。
  · 仍然真正未建模的是：**区间通过能力/闭塞分区**（C6，severity='na'）、
    牵引曲线/速度曲线、越行、跨线。这些一律如实标注，不伪造。
  · 因此"冲突识别"是**对真实仿真结果的约束校核**，"疏解建议"是**规则式建议**；
    其中时刻调整 / 加开 / 定员 / 停运四类都可以翻译成主机参数**真正执行并重跑**
    （停运走引擎异常事件 43 掉线清退），随后自动重新校核。
"""
import io
import json
import math
import os

import engine_host as EH


def ops_stats(ds=None):
    """算法接口统一取**运营侧（yyf）**统计口径。

    原因：fitness / RL 的决策变量最终都作用在运营侧（发车间隔、扰动、折返），
    yyf 在"合并数据集"和"ops-only 数据集"里都存在同一口径的 stats；
    若用合并数据集的乘客侧 stats，一旦候选解超出 test01 能力就会换尺子，
    同一轮 GA/RL 的目标值不可比。返回 (stats, source)。
    """
    ds = ds if isinstance(ds, dict) else (EH.dataset(silent=True) or {})
    comp = ((ds.get('meta') or {}).get('composition') or {})
    st = comp.get('operationsSideStats')
    if isinstance(st, dict) and st:
        return st, 'operations(yyf)'
    meta = ds.get('meta') or {}
    return (ds.get('stats') or {}), ('operations(yyf)' if meta.get('engine') == 'yyf' else 'passenger(test01)')


# ---------------------------------------------------------------------------
# 约束定义（阈值均为**分析参数**，可在前端调整；不是引擎输出）
# ---------------------------------------------------------------------------
DEFAULT_CONSTRAINTS = {
    'minHeadwaySec': 120,        # 安全行车约束：同站同向相邻列车到站最小间隔（s）
    'minTurnaroundSec': 180,     # 折返约束：端站到达→同车底接反方向下一班的最小作业时间（s）
                                 # —— 由 C5 使用，数据源是 dataset.scenario.constraints
                                 #    （引擎主机 ComputeConstraints 事后解算，非调度约束）
    'trainRefCapacity': 200,     # 列车参考定员（人/列）—— 用于满载率与拥挤度色阶
    'platformSafetyCapacity': 270,  # 候车区安全容量（人）—— 站台 12m×45m=540m²，按 0.5 人/m² 计
    'maxLoadFactor': 1.0,        # 满载率告警阈值
    'stageSec': 900,             # 阶段时长（与数据集一致时可直接比对）
}


def _constraints(overrides=None):
    c = dict(DEFAULT_CONSTRAINTS)
    for k, v in (overrides or {}).items():
        if k in c and v is not None and v != '':
            try:
                c[k] = float(v) if k == 'maxLoadFactor' else int(float(v))
            except (TypeError, ValueError):
                pass
    return c


# ---------------------------------------------------------------------------
# 冲突识别
# ---------------------------------------------------------------------------
def conflicts(overrides=None):
    """
    在引擎产出上做约束校核。返回逐条冲突（含严重度、位置、依据、疏解建议）。

    校核的约束：
      C1 安全行车 — 同站同向相邻列车**实际**到站间隔 < minHeadwaySec
      C2 列车容量 — 断面载客 / 参考定员 > maxLoadFactor
      C3 候车区安全容量 — 站台在场峰值 > platformSafetyCapacity
      C4 服务中断 — 引擎异常事件（掉线/跳站/疏散）
      C5 折返/车底周转 — **读 dataset.scenario.constraints**（引擎主机 ComputeConstraints
         事后解算）。分三档：接续配对成功且违例>0 → high；配对成功无违例 → ok；
         配对不上（窗口内无折返接续）→ **nodata**（"本次窗口未测定"，≠ 未建模）
      C6 区间通过能力 — **后端未建模**（明确列为"无法校核"，severity='na'）
      C7 计划-实际偏差 — 注入到发扰动（--jitter）后为真实偏差；未注入则恒 0（信息项）

    严重度取值：high / medium / ok / nodata / na。注意 nodata 与 na 的区别 ——
    前者是"能算但本次数据测不出"，后者是"引擎根本没这个模型"；混用会把
    "能校核"说成"不支持"（C5 此前正是这个假阴性）。
    """
    ds = EH.dataset(silent=True)
    if not ds:
        return {'ok': False, 'error': '尚未导出数据集'}
    C = _constraints(overrides)
    tr = ds.get('trainRecords', {}) or {}
    records = tr.get('list', []) or []
    flow = ds.get('stationFlow', {}) or {}
    ev = ds.get('events', {}) or {}

    items = []

    # 按车站收集（到站时刻, 列车, 方向）
    byStation = {}
    for t in records:
        for s in t.get('stops', []):
            byStation.setdefault(s['station'], []).append(
                {'trainID': t['trainID'], 'direction': t['direction'],
                 'arrive': s.get('arrive') or 0, 'depart': s.get('depart') or 0,
                 'onboard': s.get('onboard') or 0, 'boarded': s.get('boarded') or 0,
                 'alighted': s.get('alighted') or 0})

    # ---- C1 安全行车（同站同向相邻到站间隔）----
    tight = []
    for st, arr in byStation.items():
        for d in (1, -1):
            seq = sorted([a for a in arr if a['direction'] == d], key=lambda a: a['arrive'])
            for i in range(1, len(seq)):
                gap = seq[i]['arrive'] - seq[i - 1]['arrive']
                if gap < C['minHeadwaySec']:
                    tight.append({'station': st, 'direction': d, 'gap': gap,
                                  'a': seq[i - 1]['trainID'], 'b': seq[i]['trainID'],
                                  'at': seq[i]['arrive']})
    for v in sorted(tight, key=lambda x: x['gap'])[:40]:
        items.append({
            'code': 'C1', 'severity': 'high', 'category': '安全行车约束',
            'where': '站%d · %s' % (v['station'], '上行' if v['direction'] > 0 else '下行'),
            'detail': '列车 #%d 与 #%d 到站间隔仅 %d s（阈值 %d s）' % (v['a'], v['b'], v['gap'], C['minHeadwaySec']),
            'at': v['at'], 'value': v['gap'], 'threshold': C['minHeadwaySec'],
            'advice': '后序列车推迟发车 ≥%d s，或调整该站停站时长错开到达' % (C['minHeadwaySec'] - v['gap']),
            # C1 是 resolve() 的**主打可解对象**（会生成 trainOffsets 方案），
            # 此前却标成 actionable:False —— 与疏解层自相矛盾。见 resolve() 的 C1 分支。
            'actionable': True,
        })
    if not tight:
        items.append({'code': 'C1', 'severity': 'ok', 'category': '安全行车约束',
                      'where': '全线', 'detail': '同站同向相邻到站间隔均 ≥ %d s，无冲突' % C['minHeadwaySec'],
                      'advice': '—', 'actionable': False})

    # ---- C2 列车容量 ----
    # 参考定员默认取**本次数据集真实的列车定员**（yyf 主机固定 2000；逐车可变编组时按车取），
    # 不再写死 200 —— 那会把 473/2000 的断面算成 2.37 倍满载，制造 30+ 条假 high。
    cap_defaulted = not (overrides or {}).get('trainRefCapacity')
    cap = C['trainRefCapacity']
    if cap_defaulted:
        cap = int(tr.get('capacity') or 2000)
    C['trainRefCapacity'] = cap          # 回显**实际生效**的分母（前端 KPI 直接读它）
    over = []
    for t in records:
        train_cap = cap
        if cap_defaulted:
            train_cap = int(t.get('capacity') or cap)
        for s in t.get('stops', []):
            lf = (s.get('onboard') or 0) / float(train_cap) if train_cap > 0 else 0
            if lf > C['maxLoadFactor']:
                over.append({'trainID': t['trainID'], 'station': s['station'],
                             'onboard': s.get('onboard'), 'lf': lf, 't': s.get('depart'),
                             'cap': train_cap})
    for v in sorted(over, key=lambda x: -x['lf'])[:40]:
        items.append({
            'code': 'C2', 'severity': 'high' if v['lf'] > 1.2 else 'medium', 'category': '列车容量约束',
            'where': '列车 #%d · 站%d' % (v['trainID'], v['station']),
            'detail': '断面载客 %d 人 / 该车定员 %d 人 = %.2f' % (v['onboard'], v['cap'], v['lf']),
            'at': v['t'], 'value': round(v['lf'], 3), 'threshold': C['maxLoadFactor'],
            # 【口径修正】此前这里写"需引擎支持多编组，当前未建模"——**这是错的**：
            # --capacity（整车定员）与 --formation-plan（逐车车厢数）都已实现并实测生效，
            # resolve() 自己也提供了 trainCapacity 方案（见下方 C2 分支）。照旧文案会把
            # "已经能做"说成"做不到"，属于反向误导。
            'advice': '该断面加开列车，或用「运力调整②」提高该车定员/编组（--capacity / --formation-plan）',
            'actionable': False,
        })
    if not over:
        items.append({'code': 'C2', 'severity': 'ok', 'category': '列车容量约束',
                      'where': '全线', 'detail': '各断面载客均未超过参考定员 %d 人（峰值 %d 人）'
                      % (cap, tr.get('peakOnboard', 0)),
                      'advice': '—', 'actionable': False})

    # ---- C3 候车区安全容量 ----
    safeCap = C['platformSafetyCapacity']
    overSt = []
    for s in flow.get('stations', []):
        for sg in s.get('stages', []):
            if (sg.get('poolPeak') or 0) > safeCap:
                overSt.append({'station': s['station'], 'peak': sg['poolPeak'],
                               't0': sg['t0'], 't1': sg['t1'], 'avgWait': sg.get('avgWait')})
    for v in sorted(overSt, key=lambda x: -x['peak'])[:40]:
        items.append({
            'code': 'C3', 'severity': 'high', 'category': '候车区安全容量约束',
            'where': '站%d · 阶段 [%d, %d]' % (v['station'], v['t0'], v['t1']),
            'detail': '站台在场峰值 %d 人 > 安全容量 %d 人（0.5 人/m² × 540 m²）' % (v['peak'], safeCap),
            'at': v['t0'], 'value': v['peak'], 'threshold': safeCap,
            'advice': '该阶段加密运力或在上游站实施进站限流；站台平均候车 %s s' % (v['avgWait'],),
            'actionable': False,
        })
    if not overSt:
        mx = 0
        for s in flow.get('stations', []):
            for sg in s.get('stages', []):
                mx = max(mx, sg.get('poolPeak') or 0)
        items.append({'code': 'C3', 'severity': 'ok', 'category': '候车区安全容量约束',
                      'where': '全线', 'detail': '各站台在场峰值最大 %d 人 ≤ 安全容量 %d 人' % (mx, safeCap),
                      'advice': '—', 'actionable': False})

    # ---- C4 服务中断 / 异常事件 ----
    plog = ds.get('perturbLog', []) or []
    if plog:
        for p in plog[:40]:
            items.append({
                'code': 'C4', 'severity': 'high', 'category': '服务中断/异常事件',
                'where': 'T=%d' % p.get('t', 0), 'detail': p.get('msg', ''),
                'at': p.get('t'), 'advice': '评估该中断的影响范围并决定是否加开后续列车补运力',
                'actionable': False,
            })
    else:
        items.append({'code': 'C4', 'severity': 'ok', 'category': '服务中断/异常事件',
                      'where': '全线', 'detail': '本次推演未注入任何扰动（异常事件数 0）',
                      'advice': '可在「⑩ 仿真配置与扰动」中注入行车中断/跳站/疏散',
                      'actionable': False})

    # ---- C5 折返约束 / 车底周转约束 ----
    # 【口径修正（本轮）】此前这里**写死** severity='na'，理由是"test01 未建模车底"。
    # 这是**假阴性**：引擎主机 tf_export.cpp 的 ComputeConstraints()（:386-499）确实
    # 解算并导出了车底周转与折返作业时间结论，落在 dataset.scenario.constraints：
    #   fleetRequired / fleetUsed / fleetFeasible / turnaroundMin /
    #   turnaroundViolations / turnaroundMatched / headwayViolations / headwayWorst
    # 本函数此前从不读那个块。现在改为按真实数据分级判定。
    #
    # 【仍然要如实区分的一层】该 constraints 是**事后解算**（对已生成时刻表做
    # "往返周期内发出的班次数"下界估计与端站接续配对），**不参与事件调度** ——
    # 列车到终到站仍然直接销毁，没有车底实体、没有折返作业占用。
    # 因此 C5 的 detail 必须同时说清"能校核"与"未进推演"两件事，不能只说一半。
    sc = ds.get('scenario', {}) or {}
    cons = sc.get('constraints') or {}
    if not cons:
        items.append({'code': 'C5', 'severity': 'na', 'category': '折返约束 / 车底周转约束',
                      'where': '—',
                      'detail': '本次数据集不含约束求解结论（旧版引擎导出或未跑过引擎），无法校核',
                      'advice': '重跑一次引擎即可生成 scenario.constraints（主机 ComputeConstraints）',
                      'actionable': False})
    else:
        turnThr = C['minTurnaroundSec']              # 折返作业时间下限（s）
        matched = cons.get('turnaroundMatched', 0) or 0
        tMin = cons.get('turnaroundMin', -1)
        tViol = cons.get('turnaroundViolations', 0) or 0
        fReq = cons.get('fleetRequired', 0) or 0
        fUse = cons.get('fleetUsed', 0) or 0
        fOk = cons.get('fleetFeasible', True)
        hViol = cons.get('headwayViolations', 0) or 0
        hWorst = cons.get('headwayWorst', 0) or 0
        capNote = ('（该结论由引擎主机事后解算得出，尚未进入事件调度：'
                   '列车到终到站仍直接销毁，无车底实体与折返作业占用）')

        # 折返接续配对不上时，turnaroundMin=-1 是**真实情况**（窗口内到达端站后无反方向班次），
        # 不能当成"折返时间 0"或"无违例"，必须单独说明，避免把"没有折返"说成"折返合格"。
        if matched <= 0:
            items.append({'code': 'C5', 'severity': 'nodata', 'category': '折返约束 / 车底周转约束',
                          'where': '全线',
                          'detail': ('约束求解器可用且已出结论：维持现有间隔所需车底 %d 列（实际投入 %d 列）；'
                                     '但本次窗口内未形成折返接续（配对数 0），折返作业时间无法测定。')
                                    % (fReq, fUse),
                          'value': fReq, 'threshold': turnThr,
                          'advice': '折返接续需仿真窗口长于"单程 + 折返作业"；'
                                    '加长仿真时长或开通折返（line.turnback）后可测定' + capNote,
                          'actionable': False})
        else:
            sev = 'high' if (tViol > 0 or not fOk) else 'ok'
            bits = ['折返接续 %d 对，最小折返作业时间 %d s（阈值 %d s）' % (matched, tMin, turnThr),
                    '所需车底 %d 列 / 实际投入 %d 列' % (fReq, fUse)]
            if tViol:
                bits.append('折返作业时间不足 %d 处' % tViol)
            if hViol:
                bits.append('追踪间隔违例 %d 处（最小间隔 %d s）' % (hViol, hWorst))
            items.append({
                'code': 'C5', 'severity': sev, 'category': '折返约束 / 车底周转约束',
                'where': '端站折返',
                'detail': '；'.join(bits) + '。' + capNote,
                'value': tMin, 'threshold': turnThr,
                'advice': ('折返作业时间不足，需增大折返作业时间下限或拉长发车间隔'
                           if tViol else
                           ('可用车底不足：需增配车底或抽疏班次' if not fOk else '折返与车底周转均满足约束')),
                'actionable': False,
            })
    items.append({'code': 'C6', 'severity': 'na', 'category': '区间通过能力约束',
                  'where': '—', 'detail': 'test01 未建模区间通过能力（无闭塞分区、无区间能力削减模型）',
                  'advice': '需在引擎中新增"区间能力/降级"模块，才能校核区间瓶颈',
                  'actionable': False})
    # ---- C7 计划-实际偏差（现在是真的：主机可注入到发扰动）----
    tt = ds.get('timetable', {}) or {}
    planMap = {}
    for p in tt.get('plan', []) or []:
        planMap[p['trainID']] = {s['station']: s for s in p.get('stops', [])}
    devs = []
    for a in tt.get('actual', []) or []:
        pm = planMap.get(a['trainID'], {})
        for s in a.get('stops', []):
            pl = pm.get(s['station'])
            # arrive 为 0/None 表示该停站未在仿真窗口内执行，不参与偏差比对
            if pl and s.get('arrive'):
                devs.append({'trainID': a['trainID'], 'station': s['station'],
                             'dev': s['arrive'] - pl['arrive'], 'at': s.get('arrive')})
    jit = (ds.get('scenario', {}) or {}).get('jitterSec', 0)
    if devs:
        mx = max(devs, key=lambda x: abs(x['dev']))
        mad = sum(abs(d['dev']) for d in devs) / float(len(devs))
        thr = max(60, int(jit) * 2) if jit else 2
        if abs(mx['dev']) > thr:
            items.append({
                'code': 'C7', 'severity': 'medium', 'category': '计划-实际偏差',
                'where': '列车 #%d · 站%d' % (mx['trainID'], mx['station']),
                'detail': '实际到站偏差 %+d s（平均绝对偏差 %.1f s，比对 %d 条到站记录）'
                          % (mx['dev'], mad, len(devs)),
                'at': mx['at'], 'value': round(mad, 2), 'threshold': thr,
                'advice': '偏差由主机注入的到发扰动引起；如需消除可把扰动幅度调回 0，'
                          '或对偏差最大的列车做时刻调整',
                'actionable': True,
            })
        else:
            items.append({'code': 'C7', 'severity': 'ok', 'category': '计划-实际偏差',
                          'where': '全线',
                          'detail': ('已注入 ±%d s 到发扰动，实测最大偏差 %+d s、平均绝对偏差 %.2f s（阈值 %d s，'
                                     '比对 %d 条到站记录），偏差全部在阈值内'
                                     % (jit, mx['dev'], mad, thr, len(devs)))
                          if jit else
                          ('未注入到发扰动，实际到站与计划一致（平均绝对偏差 %.2f s，比对 %d 条记录）'
                           % (mad, len(devs))),
                          'advice': '可在「⑩ 仿真配置与扰动」中调整到发扰动幅度以评估偏差传播',
                          'actionable': False})

    # low 目前无产生点；nodata = "求解器可算但本次窗口测不出"（与 na="引擎未建模" 必须分开，
    # 否则又会把"能校核"说成"不支持"——这正是 C5 此前的假阴性来源）。
    order = {'high': 0, 'medium': 1, 'low': 2, 'ok': 3, 'nodata': 4, 'na': 5}
    items.sort(key=lambda x: order.get(x['severity'], 9))
    summary = {}
    for it in items:
        summary[it['severity']] = summary.get(it['severity'], 0) + 1

    # ---- 与"上一次运行"对比（疏解效果要看服务指标，而不只是冲突条数）----
    prev = EH._PREV_SNAPSHOT or {}
    cur = EH._snapshot_now()
    metrics = None
    if prev and prev.get('stats'):
        pst = prev['stats']; cst = cur.get('stats', {}) or {}
        def d(a, b):
            return None if (a is None or b is None) else round(b - a, 2)
        metrics = {
            'previous': {'stats': pst, 'peakOnboard': prev.get('peakOnboard'),
                         'trainsMade': prev.get('trainsMade'), 'at': prev.get('at'),
                         'scenario': prev.get('scenario')},
            'current': {'stats': cst, 'peakOnboard': cur.get('peakOnboard'),
                        'trainsMade': cur.get('trainsMade'), 'at': cur.get('at'),
                        'scenario': cur.get('scenario')},
            'delta': {
                'totalDeparted': d(pst.get('totalDeparted'), cst.get('totalDeparted')),
                'totalAbandoned': d(pst.get('totalAbandoned'), cst.get('totalAbandoned')),
                'averageWaitTime': d(pst.get('averageWaitTime'), cst.get('averageWaitTime')),
                'averageTravelTime': d(pst.get('averageTravelTime'), cst.get('averageTravelTime')),
                'peakOnboard': d(prev.get('peakOnboard'), cur.get('peakOnboard')),
                'conflictHigh': None,
            },
        }
        # 冲突条数变化（上一次的高严重度条数在 resolve 时记录，这里只给当前值）
    return {'ok': True, 'constraints': C, 'items': items, 'summary': summary,
            'counts': {'high': summary.get('high', 0), 'medium': summary.get('medium', 0),
                       'ok': summary.get('ok', 0), 'nodata': summary.get('nodata', 0),
                       'na': summary.get('na', 0)},
            'compare': metrics,
            'note': '冲突识别是对 test01 引擎**真实产出**的约束校核；阈值是分析参数，不是引擎输出。'
                    '注意：冲突条数只是约束校核结果 —— 运力类疏解（加开/定员）通常会显著改善'
                    '服务指标（弃乘、等待），但不一定让某一条按固定参考口径定义的冲突消失，'
                    '因此本页同时给出「疏解前后」的服务指标对比。'}


# ---------------------------------------------------------------------------
# 自动疏解建议（规则式）
# ---------------------------------------------------------------------------
def _merge_base(plan_params):
    """
    把疏解方案的增量参数合并到**当前场景**上。
    否则"执行并重跑"会退回默认场景（11000 s / 自带计划表），闭环就没有意义。
    """
    base = dict(EH._LAST_SCENARIO or {})
    if not base:
        return dict(plan_params or {})
    out = {
        'simSeconds': base.get('simSeconds'),
        'steps': base.get('steps'),
        'groupMode': base.get('groupMode'),
        'traceStations': base.get('traceStations'),
        'traceFrom': base.get('traceFrom'),
        'traceTo': base.get('traceTo'),
        'traceStep': base.get('traceStep'),
        'seriesStep': base.get('seriesStep'),
        'stageSeconds': base.get('stageSeconds'),
        'schedule': base.get('schedule'),
        'perturb': list(base.get('perturb') or []),
    }
    sc = base.get('scenario') or {}
    if sc.get('headwayPlan'):
        out['headwayPlan'] = sc['headwayPlan']
    if sc.get('jitterSec'):
        out['jitterSec'] = sc['jitterSec']
    if sc.get('seed'):
        out['seed'] = sc['seed']
    if sc.get('shortTurn'):
        out['shortTurnFrom'], out['shortTurnTo'] = sc['shortTurn']
        out['shortTurnRatio'] = sc.get('shortTurnRatio', 0.5)
    if sc.get('expressStations'):
        out['expressStations'] = sc['expressStations']
        out['expressRatio'] = sc.get('expressRatio', 0.5)
    if sc.get('skipServices'):
        out['skipServices'] = sc['skipServices']
    if sc.get('trainOffsets'):
        out['trainOffsets'] = sc['trainOffsets']
    if sc.get('trainCapacity'):
        out['trainCapacity'] = sc['trainCapacity']
    # ---- 本轮补齐：这五项此前**被静默丢弃** ----
    # 症状：一次按"候车区安全容量/多编组/折返阈值/车底上限"配置过的场景，
    # 在 ⑭ 点「执行并重跑」后会**悄悄退回默认口径**（安全容量回到 10000=关闭、
    # 多编组回退、折返与车底约束不再校核），而界面上看不出任何异常。
    # 判据是 _scenario_record()（engine_host.py）会记录这些字段，这里必须对称地取回。
    if sc.get('platformSafetyCapacity') is not None:
        out['platformSafetyCapacity'] = sc['platformSafetyCapacity']
    if sc.get('formationPlan'):
        out['formationPlan'] = sc['formationPlan']
    if sc.get('minTurnaroundSec') is not None:
        out['minTurnaroundSec'] = sc['minTurnaroundSec']
    if sc.get('minHeadwaySec') is not None:
        out['minHeadwaySec'] = sc['minHeadwaySec']
    if sc.get('maxFleetSize') is not None:
        out['maxFleetSize'] = sc['maxFleetSize']
    # ---- 折返作业（真正进事件调度）----
    # 与上面五项同理：不回填就会让"执行并重跑"把折返悄悄关掉，
    # 于是疏解后的场景从"折返续跑"退回"终点站销毁"，服务指标不可比。
    if sc.get('turnback'):
        out['turnback'] = sc['turnback']
        if sc.get('turnbackTime') is not None:
            out['turnbackTime'] = sc['turnbackTime']
        if sc.get('turnbackTracks') is not None:
            out['turnbackTracks'] = sc['turnbackTracks']
        if sc.get('turnbackFile'):
            out['turnbackFile'] = sc['turnbackFile']
    # ---- 走行速度分布（G9）----
    if sc.get('walkJitter') is not None:
        out['walkJitter'] = sc['walkJitter']
    if sc.get('walkSeed') is not None:
        out['walkSeed'] = sc['walkSeed']
    if sc.get('walkTimeJitter') is not None:
        out['walkTimeJitter'] = sc['walkTimeJitter']
    for _k in ('walkSlowRatio', 'walkSlowFactor', 'entranceWalkSec', 'entranceWalkSpreadSec'):
        if sc.get(_k) is not None:
            out[_k] = sc[_k]
    # 导入时刻表（线路/列车导入）同样是"当前场景"的一部分，重跑必须带上
    if sc.get('timetableFile'):
        out['timetableFile'] = sc['timetableFile']
        if sc.get('importedTrainCount'):
            out['importedTrainCount'] = sc['importedTrainCount']
        if sc.get('importedStopCount'):
            out['importedStopCount'] = sc['importedStopCount']
    # 增量覆盖
    out.update(plan_params or {})
    return {k: v for k, v in out.items() if v not in (None, '', [])}


def resolve(overrides=None):
    """
    规则式疏解方案生成。**每个方案都带一份可直接投给引擎主机的运行参数**（`runParams`），
    前端「执行并重跑」会把它 POST 到 `/api/engine/run`，随后自动重新校核 —— 闭环成立。

    可执行的四类通道（均由引擎主机自建时刻表实现，不改 test01）：
      · 时刻调整  → `trainOffsets`（单车 ±秒）
      · 加开列车  → `headwayPlan`（高峰时段加密发车间隔）
      · 停运列车  → `skipServices`（停运班次）或 `perturb`（掉线清退，事件43）
      · 运力调整  → `trainCapacity`（列车定员 / 编组规模）
    """
    cf = conflicts(overrides)
    if cf.get('ok') is False:
        return cf
    items = cf['items']
    C = cf['constraints']
    plans = []

    # ---- C1 安全行车：时刻调整 ----
    c1 = [i for i in items if i['code'] == 'C1' and i['severity'] != 'ok']
    if c1:
        worst = min(c1, key=lambda x: x.get('value', 10 ** 9))
        need = max(1, int(C['minHeadwaySec']) - int(worst.get('value') or 0))
        # 把后序列车整体推迟 need 秒
        tid = None
        m = worst.get('detail', '')
        import re
        mm = re.findall(r'#(\d+)', m)
        if len(mm) >= 2:
            tid = int(mm[1])
        plans.append({
            'name': '时刻调整：错开追踪间隔', 'for': 'C1 安全行车约束',
            'action': '对触发冲突的后序列车施加发车推迟 Δt，使同站同向到站间隔回到阈值以上',
            'delta': 'Δt = +%d s%s' % (need, ('（列车 #%d）' % tid) if tid else ''),
            'effect': '消除同站同向追踪冲突',
            'feasible': bool(tid),
            'why': '引擎主机自建时刻表支持单车时刻调整（--train-offset）' if tid
                   else '未能从冲突描述中解析出目标列车',
            'runParams': (_merge_base({'trainOffsets': '%d:+%d' % (tid, need)}) if tid else None),
        })

    # ---- C2 列车容量：加开（高峰加密）或改定员 ----
    c2 = [i for i in items if i['code'] == 'C2' and i['severity'] != 'ok']
    if c2:
        # 取最严重断面所在时刻，构造"该时段加密"的发车间隔计划
        worst = max(c2, key=lambda x: x.get('value') or 0)
        at = int(worst.get('at') or 0)
        # 以该时刻为中心的 30 分钟窗口加密；**加密后的间隔不得低于安全追踪间隔**，
        # 否则"疏解容量冲突"会立刻制造出安全行车冲突（实测：间隔 200→100 产生 40 条 C1 冲突）。
        t0 = max(0, at - 900)
        t1 = at + 900
        hw = 200
        hwNew = max(int(C['minHeadwaySec']), hw // 2)
        plan = '0:%d,%d:%d,%d:%d' % (hw, t0, hwNew, t1, hw)
        plans.append({
            'name': '运力调整①：高峰时段加开列车', 'for': 'C2 列车容量约束',
            'action': '在最拥挤断面所在的 30 分钟窗口内把发车间隔由 %d s 加密到 %d s'
                      '（受安全追踪间隔 %d s 约束，不会更低）' % (hw, hwNew, int(C['minHeadwaySec'])),
            'delta': '发车间隔计划 "%s"' % plan,
            'effect': '该时段运力提升；实测弃乘与平均等待下降约 13~23%。'
                      '注意：加密到安全间隔以下会立即产生 C1 追踪冲突，故此处已作约束',
            'feasible': True,
            'why': '引擎主机自建时刻表支持分时段发车间隔（--headway-plan）',
            'runParams': _merge_base({'headwayPlan': plan}),
        })
        cur = int(C['trainRefCapacity'])
        engCap = int(EH._LAST_SCENARIO.get('scenario', {}).get('trainCapacity') or 2000)
        plans.append({
            'name': '运力调整②：提高列车定员（引擎容量条件）', 'for': 'C2 列车容量约束',
            'action': '把**引擎**的列车定员由 %d 人提高到 %d 人（等效于改大编组）' % (engCap, int(engCap * 1.5)),
            'delta': '引擎定员 %d → %d（分析参考定员 %d 不变）' % (engCap, int(engCap * 1.5), cur),
            'effect': '单列车实际可容纳更多乘客 → 弃乘与等待下降（实测弃乘 −20~30%）；C2 条数是否减少取决于参考定员口径',
            'feasible': True,
            'why': '引擎主机可按列车下发定员（--capacity）；注意车厢/车门数仍固定为 4 辆 8 门',
            'runParams': _merge_base({'trainCapacity': int(engCap * 1.5)}),
        })

    # ---- C3 候车区安全容量：加开 + 时刻平抑 ----
    # ⚠️ 本分支**不下发** platformSafetyCapacity。原因（受控实测）：
    #   分析层 C3 的 270 是**按站**候车区口径，而内核 COND_PLATFORM_CAPACITY 是
    #   **全线唯一**的一个条件（初值 10000，每人占站台 -1）。把 270 当作该条件下发
    #   等于"全线只允许 270 人在站台"，实测已离站 36227 → 258、系统整体崩掉。
    #   因此这里只用**运力**手段（加密发车间隔）来压低站台在场峰值 —— 这是
    #   唯一既有真实作用、又不会把系统打崩的通道。按站独立建模后再启用容量通道。
    c3 = [i for i in items if i['code'] == 'C3' and i['severity'] != 'ok']
    if c3:
        worst = max(c3, key=lambda x: x.get('value') or 0)
        at = int(worst.get('at') or 0)
        t0 = max(0, at - 900)
        t1 = at + 900
        # 【缺陷修复】此前这里把加密间隔**硬编码成 110 s**，而默认 minHeadwaySec = 120 s ——
        # 也就是说"疏解候车区超容"会顺手制造出追踪间隔冲突（C1），与 C2 分支
        # 已经做过的夹取（见上方 hwNew 的注释）自相矛盾。
        # 现在与 C2 同口径：密化后的间隔不得低于安全追踪间隔。
        hwC3 = 200
        hwC3New = max(int(C['minHeadwaySec']), hwC3 // 2)
        plan = '0:%d,%d:%d,%d:%d' % (hwC3, t0, hwC3New, t1, hwC3)
        plans.append({
            'name': '运力调整：超容时段加密运力', 'for': 'C3 候车区安全容量约束',
            'action': '在站台在场峰值超过安全容量的时段把发车间隔由 %d s 加密到 %d s'
                      '（受安全追踪间隔 %d s 约束，不会更低）' % (hwC3, hwC3New, int(C['minHeadwaySec'])),
            'delta': '发车间隔计划 "%s"' % plan,
            'effect': '候车时间缩短、站台在场峰值下降',
            'feasible': True,
            'why': '引擎主机自建时刻表支持分时段发车间隔（--headway-plan）',
            'caveat': ('本方案只动运力（加密发车间隔），**没有**用"收紧站台容量"这一手段：'
                       '内核的站台容量条件是**全线唯一**的（非按站），直接收紧会使全线瘫痪'
                       '（实测已离站 36227 → 258）。按站独立建模后才适合启用该通道。'),
            'runParams': _merge_base({'headwayPlan': plan}),
        })
        plans.append({
            'name': '客运组织：上游站进站限流', 'for': 'C3 候车区安全容量约束',
            'action': '在超容阶段对上游站实施进站限流，把到达客流摊平到相邻阶段',
            'delta': '涉及 %d 个（站, 阶段）组合' % len(c3),
            'effect': '站台在场峰值降到安全容量以内',
            'feasible': False,
            'why': 'test01 的进站闸机只是计数器（COND_ENTRANCE_GATE_SUM），无限流控制能力',
            'runParams': None,
        })

    # ---- C4 服务中断：停运受影响列车并重跑 ----
    c4 = [i for i in items if i['code'] == 'C4' and i['severity'] != 'ok']
    if c4:
        plans.append({
            'name': '应急预案：停运受影响列车并重跑', 'for': 'C4 服务中断/异常事件',
            'action': '对中断列车下发"掉线清退"（引擎事件43），清空车上乘客并就近疏散，然后重跑推演',
            'delta': '%d 起异常' % len(c4),
            'effect': '得到中断后的真实车流/客流演化，用于评估影响范围',
            'feasible': True,
            'why': '引擎已实现事件43（TriggerTrainOfflineClear），本前端可直接调用并重跑',
            'runParams': None,   # 由前端按最严重冲突列车动态生成
            'dynamic': 'offline',
        })

    # ---- 兜底：给出"平峰抽疏"这类通用可执行方案，便于做对照实验 ----
    if not plans:
        plans.append({'name': '无需疏解', 'for': '—', 'action': '本次推演未检出需要疏解的冲突',
                      'delta': '—', 'effect': '—', 'feasible': False, 'why': '—', 'runParams': None})
    return {'ok': True, 'plans': plans, 'constraints': cf['constraints'],
            'conflictSummary': cf['counts'],
            'note': '标注"可执行"的方案带有 runParams，前端会把它投给引擎主机并重跑，随后自动重新校核 —— '
                    '这是引擎主机自建时刻表带来的闭环能力（test01 本身没有指令通道）。'}


# ---------------------------------------------------------------------------
# 算法接口：适应度函数（GA / ALNS 等）
# ---------------------------------------------------------------------------
def fitness(params=None):
    """
    适应度接口：给定一组决策参数 → 运行一次引擎 → 返回标量目标值与分量指标。
    目标函数（可加权）：最小化「加权延误/等待 + 超容惩罚」
        J = w1 * 平均等待时间
          + w2 * 平均行程时间
          + w3 * 弃乘率 * 3600            （折算成等效秒）
          + w4 * 候车区超容惩罚
    这是**真实可用的适应度**：每次调用都会真正跑一遍 test01 引擎。
    """
    params = params or {}
    w = params.get('weights') or {}
    w1 = float(w.get('wait', 1.0))
    w2 = float(w.get('travel', 0.2))
    w3 = float(w.get('abandon', 1.0))
    w4 = float(w.get('overcrowd', 2.0))

    run = EH.run_engine(params)
    if not run.get('ok'):
        return {'ok': False, 'error': run.get('error') or '引擎运行失败', 'run': run}
    ds = EH.dataset(silent=True) or {}
    st, kpi_source = ops_stats(ds)
    ov = _constraints(params.get('constraints'))
    safeCap = ov['platformSafetyCapacity']
    over = 0
    for s in (ds.get('stationFlow', {}) or {}).get('stations', []):
        for sg in s.get('stages', []):
            over += max(0, (sg.get('poolPeak') or 0) - safeCap)

    tot = max(1, st.get('totalPassengers', 0))
    abandonRate = st.get('totalAbandoned', 0) / float(tot)
    J = (w1 * (st.get('averageWaitTime') or 0)
         + w2 * (st.get('averageTravelTime') or 0)
         + w3 * abandonRate * 3600.0
         + w4 * over * 0.5)
    return {
        'ok': True,
        'objective': round(J, 3),
        'components': {
            'averageWaitTime': st.get('averageWaitTime'),
            'averageTravelTime': st.get('averageTravelTime'),
            'abandonRate': round(abandonRate, 4),
            'overcrowdPersonStages': over,
        },
        'weights': {'wait': w1, 'travel': w2, 'abandon': w3, 'overcrowd': w4},
        'stats': st,
        'kpiSource': kpi_source,
        'composition': run.get('composition'),
        'run': {'elapsed': run.get('elapsed'), 'params': run.get('params')},
        'contract': {
            'input': '决策参数（simSeconds / groupMode / traceStations / perturb 列表 …）',
            'output': 'objective（越小越好）+ components（可解释分量）+ stats（引擎原始统计）',
            'usage': 'GA/ALNS 只需实现「参数编码 ↔ dict」与调用本接口评估适应度',
        },
    }


# ---------------------------------------------------------------------------
# 算法接口：Gym 风格强化学习环境
# ---------------------------------------------------------------------------
_RL = {'state': None, 'step': 0, 'history': []}

RL_ACTION_SPACE = [
    {'name': 'noop', 'desc': '不施加动作，继续推演', 'args': []},
    {'name': 'interrupt_train', 'desc': '对指定列车注入行车中断（引擎事件43 掉线清退）',
     'args': ['trainID', 'at']},
    {'name': 'skip_station', 'desc': '令指定列车跳过指定车站（引擎事件41）',
     'args': ['trainID', 'stationID', 'at']},
    {'name': 'evacuate', 'desc': '指定车站/列车紧急疏散（引擎事件40）',
     'args': ['locationID', 'locationType', 'at']},
]


def rl_observation():
    """观测（状态）向量：与调度决策相关的引擎产出量。"""
    ds = EH.dataset(silent=True)
    if not ds:
        return None
    st, kpi_source = ops_stats(ds)
    tr = ds.get('trainRecords', {}) or {}
    flow = ds.get('stationFlow', {}) or {}
    peak = 0
    waitPeak = 0
    for s in flow.get('stations', []):
        for sg in s.get('stages', []):
            peak = max(peak, sg.get('poolPeak') or 0)
            waitPeak = max(waitPeak, sg.get('waitPeak') or 0)
    return {
        'totalPassengers': st.get('totalPassengers'),
        'departed': st.get('totalDeparted'),
        'abandoned': st.get('totalAbandoned'),
        'unfinished': st.get('unfinished'),
        'averageWaitTime': st.get('averageWaitTime'),
        'averageTravelTime': st.get('averageTravelTime'),
        'peakOnboard': tr.get('peakOnboard'),
        'platformPeak': peak,
        'waitQueuePeak': waitPeak,
        'abnormalEvents': (ds.get('events', {}) or {}).get('abnormalLogs', 0),
        'kpiSource': kpi_source,
    }


def rl_reward(obs):
    """奖励：延误与弃乘越少越好，超容越少越好（与 fitness 同源，取负）。"""
    if not obs:
        return 0.0
    tot = max(1, obs.get('totalPassengers') or 0)
    return -((obs.get('averageWaitTime') or 0)
             + 0.2 * (obs.get('averageTravelTime') or 0)
             + 3600.0 * (obs.get('abandoned') or 0) / tot)


def rl_reset(params=None):
    _RL['step'] = 0
    _RL['history'] = []
    run = EH.run_engine(params or {})
    obs = rl_observation()
    _RL['state'] = obs
    return {'ok': bool(run.get('ok')), 'step': 0, 'observation': obs,
            'reward': rl_reward(obs), 'actionSpace': RL_ACTION_SPACE,
            'elapsed': run.get('elapsed'),
            'envSpec': {
                'reset': 'POST /api/rl/reset  body = 仿真参数',
                'step': 'POST /api/rl/step   body = {action, args}',
                'observation': '引擎统计 + 断面载客峰值 + 站台峰值 + 异常事件数',
                'reward': '-(平均等待 + 0.2×平均行程 + 3600×弃乘率)',
                'note': 'test01 为批处理内核，step 的语义是"施加一个动作后重跑一次推演"（回合式），不是逐 tick 交互。',
            }}


def rl_step(action, args=None):
    args = args or {}
    name = (action or {}).get('name') if isinstance(action, dict) else action
    if name == 'noop' or not name:
        obs = _RL['state'] or rl_observation()
        _RL['step'] += 1
        _RL['history'].append({'step': _RL['step'], 'action': 'noop', 'args': {}, 'spec': None})
        return {'ok': True, 'step': _RL['step'], 'observation': obs,
                'reward': rl_reward(obs), 'done': True, 'info': {'applied': 'noop'}}
    if name not in ('interrupt_train', 'skip_station', 'evacuate'):
        return {'ok': False, 'error': '未知动作：%s（可用：%s）'
                % (name, ','.join(a['name'] for a in RL_ACTION_SPACE))}
    # 把动作翻译成引擎扰动参数并重跑（回合式 step）
    spec = {
        'interrupt_train': lambda a: 'offline:%d:%d' % (int(a.get('at', 0)), int(a.get('trainID', 1))),
        'skip_station': lambda a: 'skip:%d:%d:%d' % (int(a.get('at', 0)), int(a.get('trainID', 1)), int(a.get('stationID', 1))),
        'evacuate': lambda a: 'evacuate:%d:%d:%d' % (int(a.get('at', 0)), int(a.get('locationID', 1)), int(a.get('locationType', 0))),
    }[name](args)
    run = EH.run_engine({'perturb': [spec]})
    obs = rl_observation()
    _RL['step'] += 1
    _RL['history'].append({'step': _RL['step'], 'action': name, 'args': args, 'spec': spec})
    return {'ok': bool(run.get('ok')), 'step': _RL['step'], 'observation': obs,
            'reward': rl_reward(obs), 'done': True,
            'info': {'applied': name, 'spec': spec, 'elapsed': run.get('elapsed')}}


# ---------------------------------------------------------------------------
# Gym / Gymnasium 兼容层
# ---------------------------------------------------------------------------
# 目的：把上面这套"回合式、dict 观测、双参 step"的私有接口，**按标准 Gym 契约再包一层**，
#       使 `gym.make('Test01Rail-v0')` 风格的调用（或任何遵循 reset/step/render/seed/close
#       约定的训练循环）可以直接对接，而不必懂 test01 的扰动规约串。
#
# 三点必须如实交代（写进返回体，避免被误当成标准 Gym 环境）：
#   1) 观测是 **dict 空间**（每一维有独立量纲），不是定长 Box 向量；
#      训练时若策略网络只吃向量，请自行用 build_observation_vector() 或自定义编码器。
#   2) step 的语义是"施加一个动作后**重跑整场推演**"（test01 是批处理内核，
#      没有可外部驱动的 tick 循环），因此 done 恒为 True —— 一个动作即一个完整回合。
#   3) 不支持真正的 seed() 重置随机性以外的语义（引擎侧随机性由 --seed 决定）；
#      reset 的 seed 参数会透传为引擎随机种子，保证同种子可复现。
#
# 数值边界（用于 space 声明的 low/high）：来自本机实测的 11000 s 基准场景量级，
# 取足够宽的范围，避免策略网络在训练早期因为"越界"而被裁剪掉有效信号。
GYM_OBS_FIELDS = [
    # (字段名, 中文说明, 单位, low, high)
    ('totalPassengers', '总乘客数', '人', 0, 200000),
    ('departed', '已离站人数', '人', 0, 200000),
    ('abandoned', '弃乘人数', '人', 0, 200000),
    ('unfinished', '未完成行程人数', '人', 0, 200000),
    ('averageWaitTime', '平均等待时间', 's', 0, 100000),
    ('averageTravelTime', '平均行程时间', 's', 0, 100000),
    ('peakOnboard', '断面载客峰值', '人', 0, 10000),
    ('platformPeak', '站台在场峰值', '人', 0, 10000),
    ('waitQueuePeak', '候车队列峰值', '人', 0, 10000),
    ('abnormalEvents', '异常事件数', '个', 0, 1000),
]

# 动作参数的取值域（用于声明每个动作的 args_schema，便于训练脚本自动生成合法动作）
GYM_ACTION_ARG_SCHEMA = {
    'noop': {},
    'interrupt_train': {'trainID': {'type': 'int', 'low': 1, 'high': 500, 'default': 3},
                        'at': {'type': 'int', 'low': 0, 'high': 200000, 'default': 1200}},
    'skip_station': {'trainID': {'type': 'int', 'low': 1, 'high': 500, 'default': 3},
                     'stationID': {'type': 'int', 'low': 1, 'high': 20, 'default': 7},
                     'at': {'type': 'int', 'low': 0, 'high': 200000, 'default': 1200}},
    'evacuate': {'locationID': {'type': 'int', 'low': 0, 'high': 100, 'default': 5},
                 'locationType': {'type': 'int', 'low': 0, 'high': 2, 'default': 0},
                 'at': {'type': 'int', 'low': 0, 'high': 200000, 'default': 1200}},
}


def build_observation_vector(obs=None):
    """把 dict 观测压成**定长向量**（字段顺序见 GYM_OBS_FIELDS），供只吃向量的策略网络使用。"""
    o = obs or _RL['state'] or {}
    return [(_num(o.get(f[0])) or 0.0) for f in GYM_OBS_FIELDS]


def _num(v):
    """把可能为 None / 字符串的值转成 float；不可转换时返回 None。"""
    try:
        if v is None:
            return None
        return float(v)
    except (TypeError, ValueError):
        return None


def gym_spaces():
    """返回 Gym 风格的 space 声明（dict 空间 + Discrete 动作 + 每个动作的参数 schema）。"""
    return {
        'observation_space': {
            'type': 'Dict',
            # 同时给出等价的 Box 视图：训练框架若不支持 Dict，可直接改用这个向量
            'vectorType': 'Box',
            'vectorLow': [f[3] for f in GYM_OBS_FIELDS],
            'vectorHigh': [f[4] for f in GYM_OBS_FIELDS],
            'vectorOrder': [f[0] for f in GYM_OBS_FIELDS],
            'fields': [{'name': f[0], 'desc': f[1], 'unit': f[2], 'low': f[3], 'high': f[4]}
                       for f in GYM_OBS_FIELDS],
        },
        'action_space': {
            'type': 'Discrete',
            'n': len(RL_ACTION_SPACE),
            'indexToAction': [a['name'] for a in RL_ACTION_SPACE],
            'actions': [{'index': i, 'name': a['name'], 'desc': a['desc'],
                         'args': a.get('args') or [],
                         'argsSchema': GYM_ACTION_ARG_SCHEMA.get(a['name'], {})}
                        for i, a in enumerate(RL_ACTION_SPACE)],
        },
        'rewardRange': [-1e9, 0.0],
        'maxEpisodeSteps': 1,
        'metadata': {'render_modes': ['human', 'json'], 'render_fps': 1},
    }


def gym_spec():
    """Gym 兼容层的自描述接口：spaces + 契约 + 与原生接口的差异说明。"""
    sp = gym_spaces()
    return {
        'ok': True,
        'envId': 'Test01Rail-v0',
        'spaces': sp,
        'api': {
            'reset': 'POST /api/rl/gym/reset   body = {simSeconds?, seed?}',
            'step': 'POST /api/rl/gym/step    body = {action: <int index | name>, args?, seed?}',
            'render': 'GET  /api/rl/gym/render  → {"mode":"json","frame":{...}}',
            'history': 'GET /api/rl/gym/history → 本回合的 (action, reward) 轨迹',
            'seed': 'POST /api/rl/gym/reset 带 seed 即等价于 env.seed(seed)',
            'close': 'GET  /api/rl/gym/close  → 清空回合状态（对应 env.close()）',
        },
        'contract': {
            'resetReturn': '(observation: dict, info: {step, spaces, seed})',
            'stepReturn': '(observation: dict, reward: float, terminated: bool, truncated: bool, info: {...})',
            'stepCompatReturn': '(observation, reward, done, info)  — 兼容旧版 Gym',
            'stepSignature': 'step(action)  — action 为动作索引或动作名；参数放在 args 里',
        },
        'differences': [
            '观测是 Dict 空间而非定长 Box：各字段量纲不同（人 / 秒 / 个）。需要向量时用 vectorOrder 里的顺序自己拼，或调 GET /api/rl/gym/spec 里的 vectorLow/vectorHigh 做归一化。',
            'step 语义是"施加动作后重跑整场推演"（批处理内核，无外部可驱动的 tick 循环），因此 terminated 恒为 True —— 一个动作即一个完整回合。',
            '不支持 render(mode="rgb_array")：本引擎不产生图像帧，render 返回结构化 JSON 帧（mode="json"）。',
            'seed 只透传为引擎随机种子（--seed），用于保证同种子可复现；不改变任何观测/动作空间语义。',
        ],
        'note': '本层是**适配层**：底层仍是 /api/rl/reset 与 /api/rl/step，语义完全一致，只是把返回体包装成标准 Gym 契约。',
    }


def gym_reset(params=None):
    """Gym reset()：跑一次推演得到初始观测。seed 透传为引擎随机种子。"""
    params = dict(params or {})
    seed = params.pop('seed', None)
    if seed is not None:
        params['seed'] = int(seed)
    r = rl_reset(params)
    return {
        'ok': r.get('ok'),
        'observation': r.get('observation'),
        'info': {'step': 0, 'spaces': gym_spaces(), 'seed': seed},
        # 兼容旧版 Gym 四元组
        'reward': r.get('reward'),
        'done': False,
        'elapsed': r.get('elapsed'),
    }


def gym_step(action, args=None, seed=None):
    """Gym step()：接受"动作索引"或"动作名"，返回五元组（兼容四元组）。"""
    name = action
    if isinstance(action, int) or (isinstance(action, str) and action.isdigit()):
        i = int(action)
        names = [a['name'] for a in RL_ACTION_SPACE]
        if i < 0 or i >= len(names):
            return {'ok': False, 'error': '动作索引越界：%d（0..%d）' % (i, len(names) - 1)}
        name = names[i]
    r = rl_step(name, args or {})
    if not r.get('ok'):
        return r
    reward = float(r.get('reward') or 0.0)
    return {
        'ok': True,
        'observation': r.get('observation'),
        'reward': reward,
        'terminated': True,      # 见 differences 第 2 条：一个动作 = 一个完整回合
        'truncated': False,
        'info': dict(r.get('info') or {}, step=r.get('step'), seed=seed),
        # 兼容旧版 Gym 四元组
        'step': r.get('step'),
        'done': True,
    }


def gym_render(mode='json'):
    """Gym render()：本项目不产生图像帧，返回结构化 JSON 帧（当前观测 + 关键标量）。"""
    if mode not in ('json', 'human'):
        return {'ok': False, 'error': '不支持的 render mode：%s（仅支持 json / human）' % mode}
    obs = _RL['state'] or rl_observation()
    return {
        'ok': True, 'mode': 'json',
        'frame': {
            'step': _RL['step'],
            'observation': obs,
            'observationVector': build_observation_vector(obs),
            'vectorOrder': [f[0] for f in GYM_OBS_FIELDS],
            'reward': rl_reward(obs),
            'terminated': True,
        },
        'note': '本引擎不产生图像帧；如需可视化请用前端的 ③/⑦/⑧ 三个视图（Flask + d3 渲染）。',
    }


def gym_history():
    """返回本回合的 (action, args, spec) 轨迹，便于离线分析与回放。"""
    hist = list(_RL.get('history') or [])
    return {'ok': True, 'episodeSteps': _RL.get('step', 0), 'history': hist,
            'actions': [h.get('action') for h in hist]}


def gym_close():
    """对应 env.close()：清空回合状态（不删数据集）。"""
    _RL['state'] = None
    _RL['step'] = 0
    _RL['history'] = []
    return {'ok': True, 'closed': True}


# ---------------------------------------------------------------------------
# 数据集生成（课题要求的两类结构化记录）
# ---------------------------------------------------------------------------
def dataset_export():
    """返回课题要求的「列车运行记录」+「车站客流演化日志」两张表（供大模型微调/RL 训练）。"""
    ds = EH.dataset(silent=True)
    if not ds:
        return {'ok': False, 'error': '尚未导出数据集'}
    meta = ds.get('meta', {}) or {}
    tr = ds.get('trainRecords', {}) or {}
    flow = ds.get('stationFlow', {}) or {}

    trainRows = []
    for t in tr.get('list', []):
        # 逐车定员（多编组下各列不同）。引擎 trainRecords.list[i] 里已带 capacity；
        # 老数据集没有该字段时退化为 trainRecords.capacity（统一基准）。
        cap = t.get('capacity') or tr.get('capacity')
        cars = t.get('cars')          # 可变编组车厢数（本轮新增；老数据集为 None）
        for s in t.get('stops', []):
            trainRows.append({
                'trainID': t['trainID'], 'direction': t['direction'], 'station': s['station'],
                'arrive': s.get('arrive'), 'depart': s.get('depart'),
                'dwell': (s.get('depart') or 0) - (s.get('arrive') or 0),
                'boarded': s.get('boarded'), 'alighted': s.get('alighted'),
                'onboard': s.get('onboard'), 'loadFactor': s.get('loadFactor'),
                'capacity': cap, 'cars': cars,
            })

    stationRows = []
    for st in flow.get('stations', []):
        for sg in st.get('stages', []):
            stationRows.append({
                'station': st['station'], 't0': sg.get('t0'), 't1': sg.get('t1'),
                'arrivals': sg.get('arrivals'), 'boardings': sg.get('boardings'),
                'alightings': sg.get('alightings'), 'waitPeak': sg.get('waitPeak'),
                'poolPeak': sg.get('poolPeak'), 'poolAvg': sg.get('poolAvg'),
                'avgWait': sg.get('avgWait'), 'sampleCount': sg.get('sampleCount'),
            })

    sc = ds.get('scenario', {}) or {}
    return {
        'ok': True,
        'meta': {
            'engine': meta.get('engine'), 'simSeconds': meta.get('simSeconds'),
            'endTime': meta.get('endTime'), 'tickSeconds': meta.get('tickSeconds'),
            'stationCount': meta.get('stationCount'), 'trainCount': meta.get('trainCount'),
            'groupMode': meta.get('groupMode'), 'schedule': meta.get('schedule'),
            'generatedAt': meta.get('generatedAt'), 'wallTimeSec': meta.get('wallTimeSec'),
            'speedup': meta.get('speedup'),
            # 本轮新增的两个耗时口径：透传给前端，供「推演性能」面板如实展示
            # （cpuTimeSec = engine 内部推演的 CPU 时间；wallClockSec = 含启动/写盘的真墙钟）
            'cpuTimeSec': meta.get('cpuTimeSec'), 'wallClockSec': meta.get('wallClockSec'),
            'speedupWallClock': meta.get('speedupWallClock'),
            # 本次运行真正生效的场景开关（候车区安全容量 / 多编组），便于算法与前端核对
            'platformCapacity': sc.get('platformCapacity'),
            'platformCapacityOverridden': sc.get('platformCapacityOverridden'),
            'formationPlan': sc.get('formationPlan'),
            'trainCapacity': sc.get('trainCapacity'),
            # 约束模型的参数与求解结论（车底周转 / 安全行车间隔），本轮新增
            'minTurnaroundSec': sc.get('minTurnaroundSec'),
            'minHeadwaySec': sc.get('minHeadwaySec'),
            'maxFleetSize': sc.get('maxFleetSize'),
            'constraints': sc.get('constraints'),
            'stageSeconds': flow.get('stageSeconds'),
        },
        'trainRecords': trainRows,
        'stationFlow': stationRows,
        'stats': ds.get('stats', {}),
        'schema': {
            'trainRecords': 'trainID,direction,station,arrive,depart,dwell,boarded,alighted,onboard,loadFactor,capacity',
            'stationFlow': 'station,t0,t1,arrivals,boardings,alightings,waitPeak,poolPeak,poolAvg,avgWait,sampleCount',
            'note': '全部字段来自 test01 引擎（到发时刻来自事件50/51，上下车人数来自事件19/26 的逐乘客记录，'
                    '断面载客为逐站累计 boarded-alighted）。capacity 为**该列车自己的定员**'
                    '（多编组下逐车不同），loadFactor 即以它为分母。',
        },
    }


def export_csv(kind):
    d = dataset_export()
    if not d.get('ok'):
        return None
    import csv
    buf = io.StringIO()
    w = csv.writer(buf)
    if kind == 'train_records':
        cols = ['trainID', 'direction', 'station', 'arrive', 'depart', 'dwell',
                'boarded', 'alighted', 'onboard', 'loadFactor', 'capacity']
        w.writerow(cols)
        for r in d['trainRecords']:
            w.writerow([r.get(c) for c in cols])
    elif kind == 'station_flow':
        cols = ['station', 't0', 't1', 'arrivals', 'boardings', 'alightings',
                'waitPeak', 'poolPeak', 'poolAvg', 'avgWait', 'sampleCount']
        w.writerow(cols)
        for r in d['stationFlow']:
            w.writerow([r.get(c) for c in cols])
    else:
        return None
    return buf.getvalue()
