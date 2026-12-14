# -*- coding: utf-8 -*-
"""probe_line_topology.py —— 定点验证 ⑰「线路拓扑」面板（真实 Edge + CDP）

背景：站数原先是引擎编译期常量，"增删车站"做不了。现在改成运行期可配
（内核 SetLineStationCount + 主机 --station-count + /api/line/topology），
于是必须有一条断言把"界面真的能改拓扑"钉住 —— 否则它很容易退化成
"界面有个输入框，但改了不生效"这种最难发现的假功能。

断言：
  ① ⑰ 面板里存在「线路拓扑」区块与站数输入框，且 min/max 与引擎上下限一致（2/64）；
  ② 状态区真的渲染出 KPI（含「当前站数」），而不是一直停在「加载中…」；
  ③ 输入框初值 == /api/line/topology 报告的 stationCount（界面与后端同源，不各说各话）；
  ④ 两个按钮（应用并重跑 / 恢复 20 站）都在，且可点；
  ⑤ 页面不再出现过时文案「拓扑固定」「增删站需要改 C++」；
  ⑥ API.lineTopology() 的字段契约齐全（stationCount / min / max / traceStations / oneWaySec）。

用法：python tools/probe_line_topology.py [--port 9226] [--expect 20]
退出码：0 = 全部通过。
"""
import argparse
import json
import os
import sys
import time
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import edge_cdp as EC  # noqa: E402

EDGE = r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
RESULTS = []


def check(name, ok, detail=''):
    RESULTS.append((name, bool(ok), detail))
    print('  [%s] %s%s' % ('OK ' if ok else 'FAIL', name, ('  — ' + str(detail)) if detail else ''))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, default=9226)
    ap.add_argument('--base', default='http://127.0.0.1:5010')
    ap.add_argument('--expect', type=int, default=0, help='期望的当前站数（0=不校验）')
    ap.add_argument('--apply', type=int, default=0,
                    help='走界面路径把拓扑改成该站数并重跑（0=不改）')
    ap.add_argument('--no-headed', action='store_true')
    args = ap.parse_args()

    profile = os.path.join(os.environ.get('TEMP', '.'), 'probe_topo_%d' % os.getpid())
    EC.launch_edge(EDGE, args.port, profile, 'about:blank', headed=not args.no_headed)
    with urllib.request.urlopen('http://127.0.0.1:%d/json/list' % args.port, timeout=10) as r:
        tabs = json.loads(r.read().decode('utf-8'))
    page = next((t for t in tabs if t.get('type') == 'page'), None)
    if not page:
        raise SystemExit('没有可用的 page 标签页')
    cdp = EC.ReconnectingCDP(page['webSocketDebuggerUrl'], timeout=40)
    cdp.call('Emulation.setDeviceMetricsOverride',
             {'width': 1680, 'height': 1050, 'deviceScaleFactor': 1, 'mobile': False})
    cdp.call('Page.navigate', {'url': args.base + '/#view=trainline'})

    t0 = time.time()
    while time.time() - t0 < 45:
        st = cdp.eval("(function(){var p=document.querySelectorAll('.mpane');"
                      "return {n:p.length, ready:!!(window.RSApp&&RSApp.app&&RSApp.app.view)};})()")
        if st and st.get('n', 0) >= 16 and st.get('ready'):
            break
        time.sleep(0.4)

    # 切到 ⑰ 并等它把拓扑面板画出来（renderTopology 是异步的）
    cdp.eval("RSApp.navigate('trainline')")
    time.sleep(0.6)
    t0 = time.time()
    info = None
    while time.time() - t0 < 25:
        info = cdp.eval(
            "(function(){var i=document.querySelector('#rs-tl-topoinfo');"
            "return i?{text:(i.textContent||'').replace(/\\s+/g,' ').trim(),len:i.innerHTML.length}:null;})()")
        if info and info.get('len', 0) > 30 and '加载中' not in (info.get('text') or ''):
            break
        time.sleep(0.4)

    # ---- 可选：走真实用户路径改拓扑（输入框 → 点「应用并重跑」→ 等结论）----
    # 这一段是"界面真的能改拓扑"的**唯一可信证据**：它不调 HTTP，只点按钮，
    # 然后看状态区是否给出「完成」，最后再回读 /api/line/topology 对账。
    if args.apply:
        cdp.eval("(function(){var i=document.querySelector('#rs-tl-nstation');"
                 "if(i) i.value='%d'; return !!i;})()" % args.apply)
        cdp.eval("(function(){var b=document.querySelector('#rs-tl-topoapply');"
                 "if(b){b.click(); return true;} return false;})()")
        t0 = time.time()
        done = ''
        while time.time() - t0 < 150:
            s = cdp.eval("(function(){var e=document.querySelector('#rs-tl-topostate');"
                         "return e?e.textContent:'';})()")
            if s and ('完成' in s or '失败' in s):
                done = s
                break
            time.sleep(1.0)
        check('点「应用并重跑」后状态区给出结论', ('完成' in (done or '')),
              (done or '(超时)')[:140])
        # 应用后**拓扑信息区必须自己刷新**（否则会出现"按钮说完成、KPI 还是旧站数"）
        t0 = time.time()
        info_txt = ''
        while time.time() - t0 < 20:
            info_txt = cdp.eval("(function(){var e=document.querySelector('#rs-tl-topoinfo');"
                                "return e?(e.textContent||'').replace(/\\s+/g,' ').trim():'';})()") or ''
            if ('当前站数%d' % args.apply) in info_txt:
                break
            time.sleep(0.5)
        check('应用后拓扑信息区自己刷新到 %d 站' % args.apply,
              ('当前站数%d' % args.apply) in info_txt, info_txt[:120])
        time.sleep(0.5)

    # ---- ① 区块与输入框 ----
    box = cdp.eval(
        "(function(){var h=document.querySelector('#view-trainline');"
        "if(!h) return null;"
        "var i=h.querySelector('#rs-tl-nstation');"
        "var a=h.querySelector('#rs-tl-topoapply');"
        "var b=h.querySelector('#rs-tl-topo20');"
        "var t=h.textContent||'';"
        "return {hasSec:t.indexOf('线路拓扑')>=0,"
        "        hasInput:!!i, min:i?i.getAttribute('min'):null, max:i?i.getAttribute('max'):null,"
        "        val:i?i.value:null,"
        "        hasApply:!!a, hasReset:!!b,"
        "        raw:t.replace(/\\s+/g,' ')};})()")
    check('⑰ 面板出现「线路拓扑」区块', bool(box and box.get('hasSec')))
    check('存在站数输入框 #rs-tl-nstation', bool(box and box.get('hasInput')))
    check('输入框上下限与引擎一致（min=2 / max=64）',
          box and box.get('min') == '2' and box.get('max') == '64',
          'min=%s max=%s' % (box.get('min'), box.get('max')))
    check('两个按钮都在（应用并重跑 / 恢复 20 站）',
          bool(box and box.get('hasApply') and box.get('hasReset')))

    # ---- ② 状态区真的渲染了 ----
    text = (info or {}).get('text') or ''
    check('拓扑状态区渲染出 KPI（非「加载中…」）',
          ('当前站数' in text) and ('加载中' not in text),
          text[:120])

    # ---- ③ 界面与后端同源 ----
    api = cdp.eval("(function(){return API.lineTopology();})()")
    if isinstance(api, dict):
        api = api.get('result') or api
    # CDP 的 awaitPromise 未必开，这里退化为直接读接口（与界面读同一路由）
    try:
        with urllib.request.urlopen(args.base + '/api/line/topology', timeout=15) as r:
            topo = json.loads(r.read().decode('utf-8'))
    except Exception as e:      # noqa: BLE001
        topo = {}
        check('读取 /api/line/topology', False, e)

    n_topo = topo.get('stationCount')
    check('输入框初值 == 后端 stationCount',
          box and str(box.get('val')) == str(n_topo),
          'input=%s backend=%s' % (box.get('val') if box else None, n_topo))
    if args.expect:
        check('当前站数 == 期望值 %d' % args.expect, n_topo == args.expect, 'backend=%s' % n_topo)

    # ---- ④ 过时文案防回归 ----
    raw = (box or {}).get('raw') or ''
    i_old = raw.find('拓扑固定')
    check('页面不再出现「拓扑固定」', i_old < 0,
          raw[max(0, i_old - 70):i_old + 70] if i_old >= 0 else '')
    check('页面不再出现「增删站需要改 C++」', '增删站需要改' not in raw)

    # ---- ⑤ 接口字段契约 ----
    need = ['ok', 'stationCount', 'min', 'max', 'traceStations', 'oneWaySec', 'scheduleInfo']
    miss = [k for k in need if k not in topo]
    check('lineTopology 字段契约齐全', not miss, '缺少 %s' % miss if miss else '')

    # ---- ⑥ 需求表与拓扑一致 ----
    ti = topo.get('scheduleInfo') or {}
    if n_topo == 20:
        check('20 站时用的是引擎自带需求表（未重映射）',
              ti.get('remapped') is False, 'remapped=%s' % ti.get('remapped'))
    else:
        check('非 20 站时需求表已按比例重映射',
              ti.get('remapped') is True and ti.get('rows', 0) > 0,
              'rows=%s' % ti.get('rows'))
        ts = [int(x) for x in str(topo.get('traceStations') or '0').split(',') if x.strip().isdigit()]
        check('默认轨迹站台全部落在 1..N 内',
              bool(ts) and max(ts) <= n_topo, 'trace=%s N=%s' % (ts, n_topo))

    ok = sum(1 for _n, o, _d in RESULTS if o)
    print('-' * 78)
    print('断言 %d 条：通过 %d，失败 %d' % (len(RESULTS), ok, len(RESULTS) - ok))
    return 0 if ok == len(RESULTS) else 1


if __name__ == '__main__':
    sys.exit(main())
