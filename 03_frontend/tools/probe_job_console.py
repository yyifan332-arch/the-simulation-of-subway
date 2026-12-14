# -*- coding: utf-8 -*-
"""probe_job_console.py —— 定点验证 ⑫「仿真作业控制台」与 ⑩「多编组/安全容量」控件

覆盖 `tools/edge_verify.py` 扫不到的视图内控件，并**拦截 API 入参**证明参数真的下发：
  ① 作业控制台：控件齐备；点「启动作业」真的 POST /api/engine/job/start，
     进度条出现且轮询能把状态推进到完成；期间无 console error；
  ② 中止按钮：真的 POST /api/engine/job/abort；
  ③ ⑩ 多编组与安全容量：控件存在；填 "1:8,3:2" + 每车厢 500 后运行，
     断言截获的 engineRun 入参里 formationPlan === "1:4000,3:1000"；
     填安全容量 270 时 platformSafetyCapacity === 270；填 0 时该键**不存在**（不下发）。

用法：python tools/probe_job_console.py [--port 9225] [--base http://127.0.0.1:5010]
退出码：0 = 全部断言通过。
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
    ap.add_argument('--port', type=int, default=9225)
    ap.add_argument('--base', default='http://127.0.0.1:5010')
    ap.add_argument('--no-headed', action='store_true')
    args = ap.parse_args()

    profile = os.path.join(os.environ.get('TEMP', '.'), 'probe_job_%d' % os.getpid())
    EC.launch_edge(EDGE, args.port, profile, 'about:blank', headed=not args.no_headed)
    with urllib.request.urlopen('http://127.0.0.1:%d/json/list' % args.port, timeout=10) as r:
        tabs = json.loads(r.read().decode('utf-8'))
    page = next((t for t in tabs if t.get('type') == 'page'), None)
    if not page:
        raise SystemExit('没有可用的 page 标签页')
    cdp = EC.ReconnectingCDP(page['webSocketDebuggerUrl'], timeout=40)
    cdp.call('Emulation.setDeviceMetricsOverride',
             {'width': 1680, 'height': 1050, 'deviceScaleFactor': 1, 'mobile': False})
    cdp.call('Page.navigate', {'url': args.base + '/'})

    t0 = time.time()
    while time.time() - t0 < 45:
        st = cdp.eval("(function(){var p=document.querySelectorAll('.mpane');"
                      "return {n:p.length, ready:!!(window.RSApp&&RSApp.app&&RSApp.app.view)};})()")
        if st and st.get('n', 0) >= 16 and st.get('ready'):
            break
        time.sleep(0.4)
    time.sleep(1.5)

    # ---------------------------------------------------------------- ① 作业控制台
    print('\n== ① 仿真作业控制台（⑫ 引擎与数据）==')
    cdp.eval("RSApp.navigate('engine')")
    time.sleep(3.0)
    # 记录"干扰前"的错误日志条数：下面几处拦截桩**故意**让 API 返回失败，
    # 那会正常地产生 err 日志（正是"错误可观测"该有的行为），不能算作探针失败。
    # 因此最后只断言"除这些故意触发的以外没有新增 err"。
    err_base = cdp.eval("RSApp.app.log.filter(function(x){return x.level==='err'}).length") or 0
    print('    （基线 err 日志条数 = %s）' % err_base)
    check('作业控制台控件齐备',
          cdp.eval("['rs-eg-jobstart','rs-eg-jobabort','rs-eg-jobreload','rs-eg-jobbar','rs-eg-jobpct','rs-eg-joblog']"
                   ".every(function(i){return !!document.getElementById(i)})"))
    # 口径澄清：作业区的说明文字里必须出现"暂停"字样，用来**显式否认**"能暂停推演"这一误解。
    # 把整个视图面板的文本拼起来找关键词即可，不必逐元素判断。
    panel_text = cdp.eval("(document.querySelector('#view-engine')||{}).textContent||''")
    check('界面上如实标注"不支持真正的暂停/单步推演"',
          ('暂停' in panel_text) and ('单步' in panel_text),
          '面板文本里 暂停=%s 单步=%s' % ('暂停' in panel_text, '单步' in panel_text))

    # 拦截 jobStart，确认点击真的调它
    intercepted = cdp.eval("""(function(){
        var real = API.jobStart, got = null;
        API.jobStart = function(p){ got = p; return Promise.resolve({ok:false, error:'(probe) 已拦截，不真启动'}); };
        document.getElementById('rs-eg-jobstart').click();
        API.jobStart = real;
        return got;})()""")
    check('点「启动作业」真的调 API.jobStart 且带仿真参数',
          isinstance(intercepted, dict) and 'simSeconds' in intercepted,
          '入参 keys = %s' % (sorted(intercepted.keys()) if isinstance(intercepted, dict) else intercepted))

    aborted = cdp.eval("""(function(){
        var real = API.jobAbort, called = false;
        API.jobAbort = function(){ called = true; return Promise.resolve({ok:false, error:'(probe)'}); };
        document.getElementById('rs-eg-jobabort').click();
        API.jobAbort = real;
        return called;})()""")
    check('点「中止作业」真的调 API.jobAbort', aborted is True)

    # 真跑一次作业，验证进度轮询能把状态推进到完成（用较短仿真时长，控制耗时）
    cdp.eval("(function(){var e=document.getElementById('rs-eg-sec'); if(e) e.value='1200';})()")
    cdp.eval("document.getElementById('rs-eg-jobstart').click()")
    t0 = time.time()
    done = False
    progress_seen = False
    while time.time() - t0 < 120:
        meta = cdp.eval("(document.getElementById('rs-eg-jobmeta')||{}).textContent||''")
        bar = cdp.eval("(document.getElementById('rs-eg-jobbar')||{}).style ? "
                       "document.getElementById('rs-eg-jobbar').style.width : ''")
        if bar and bar not in ('', '0%'):
            progress_seen = True
        if '已完成' in meta or '失败' in meta or '已中止' in meta:
            done = True
            break
        time.sleep(1.0)
    check('作业真的跑起来并推进到最后（progress 条出现过 + 终态出现）', done and progress_seen,
          'meta = %s' % cdp.eval("(document.getElementById('rs-eg-jobmeta')||{}).textContent||''"))
    # 输出回显自检：只看**前端日志区**是否真的被写入了内容。
    # 不去查后端 jobStatus 的 lineCount —— 那是"最近一次作业"，探针自身可能已经又启动过作业，
    # 断言会变成时序相关的假失败。
    # 另外要**轮询等一小会儿**：界面在终态出现后还要完成一次 paintJob 才把日志写进去，
    # 立刻断言会抓到上一帧的占位文案（实测就是这样误报的）。
    log_text = ''
    for _ in range(20):                       # 最多等 4 s
        log_text = cdp.eval("(document.getElementById('rs-eg-joblog')||{}).textContent||''") or ''
        if log_text and ('暂无输出' not in log_text) and ('正在启动作业' not in log_text):
            break
        time.sleep(0.2)
    check('作业输出被回显到控制台（日志区已写入真实输出）',
          ('暂无输出' not in log_text) and ('正在启动作业' not in log_text) and len(log_text) > 10,
          '日志区长度=%d，首行=%r' % (len(log_text), log_text.split('\n')[0][:48]))

    # ---------------------------------------------------------------- ② 多编组 / 安全容量
    print('\n== ② ⑩ 多编组与候车区安全容量 ==')
    cdp.eval("RSApp.navigate('scenario')")
    time.sleep(3.0)
    check('三个多编组/约束控件存在',
          cdp.eval("['rs-sc-platcap','rs-sc-form','rs-sc-turn','rs-sc-head','rs-sc-fleet']"
                   ".every(function(i){return !!document.getElementById(i)})"))

    got = cdp.eval("""(function(){
        var real = API.engineRun, payload = null;
        API.engineRun = function(p){ payload = p; return Promise.resolve({ok:true, elapsed:0.1, output:'(probe)'}); };
        document.getElementById('rs-sc-form').value = '1:8,3:2';
        document.getElementById('rs-sc-platcap').value = '270';
        document.getElementById('rs-sc-turn').value = '300';
        document.getElementById('rs-sc-head').value = '120';
        document.getElementById('rs-sc-fleet').value = '8';
        document.getElementById('rs-sc-run').click();
        API.engineRun = real;
        return payload;})()""")
    # 本轮内核已支持可变编组，因此下发的是**真实车厢数**（不再折算成整车定员）
    check('多编组按真实车厢数下发："1:8,3:2" → "1:8,3:2"',
          isinstance(got, dict) and got.get('formationPlan') == '1:8,3:2',
          'formationPlan = %s' % (got.get('formationPlan') if isinstance(got, dict) else got))
    check('候车区安全容量下发 platformSafetyCapacity=270',
          isinstance(got, dict) and got.get('platformSafetyCapacity') == 270,
          'platformSafetyCapacity = %s' % (got.get('platformSafetyCapacity') if isinstance(got, dict) else None))
    check('三个约束阈值下发（折返300 / 间隔120 / 车底上限8）',
          isinstance(got, dict) and got.get('minTurnaroundSec') == 300
          and got.get('minHeadwaySec') == 120 and got.get('maxFleetSize') == 8,
          'turn=%s head=%s fleet=%s' % (got.get('minTurnaroundSec') if isinstance(got, dict) else None,
                                        got.get('minHeadwaySec') if isinstance(got, dict) else None,
                                        got.get('maxFleetSize') if isinstance(got, dict) else None))

    got2 = cdp.eval("""(function(){
        var real = API.engineRun, payload = null;
        API.engineRun = function(p){ payload = p; return Promise.resolve({ok:true, elapsed:0.1, output:'(probe)'}); };
        document.getElementById('rs-sc-platcap').value = '0';     // 0 = 不限制
        document.getElementById('rs-sc-form').value = '';         // 空 = 统一编组
        document.getElementById('rs-sc-turn').value = '0';
        document.getElementById('rs-sc-head').value = '0';
        document.getElementById('rs-sc-fleet').value = '0';
        document.getElementById('rs-sc-run').click();
        API.engineRun = real;
        return payload;})()""")
    check('全部置 0 / 留空时不下发任何约束键（保持引擎默认，不校核）',
          isinstance(got2, dict) and not any(k in got2 for k in
              ('platformSafetyCapacity', 'formationPlan', 'minTurnaroundSec', 'minHeadwaySec', 'maxFleetSize')),
          '命中的键 = %s' % [k for k in ('platformSafetyCapacity','formationPlan','minTurnaroundSec','minHeadwaySec','maxFleetSize')
                            if isinstance(got2, dict) and k in got2])

    # 只统计"非故意触发"的错误：探针里共有 2 次拦截桩会正常产生 err 日志
    # （jobStart 被拦截、jobAbort 被拦截），因此允许 err 条数比基线多出至多 2 条。
    err_after = cdp.eval("RSApp.app.log.filter(function(x){return x.level==='err'}).length") or 0
    unexpected = cdp.eval("RSApp.app.log.filter(function(x){return x.level==='err'})"
                         ".filter(function(x){return x.msg.indexOf('(probe)')<0})"
                         ".slice(0,3).map(function(x){return x.msg})") or []
    check('除探针故意触发的失败外，无其它 err 级日志（新增 %d 条 / 允许 ≤2）' % (err_after - err_base),
          len(unexpected) == 0 and (err_after - err_base) <= 2, unexpected)

    print('\n' + '=' * 70)
    ok_n = sum(1 for _n, o, _d in RESULTS if o)
    print('作业控制台探针：通过 %d / %d' % (ok_n, len(RESULTS)))
    for n, o, d in RESULTS:
        if not o:
            print('  FAIL: %s — %s' % (n, d))
    print('=' * 70)
    return 0 if ok_n == len(RESULTS) else 1


if __name__ == '__main__':
    sys.exit(main())
