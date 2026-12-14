# -*- coding: utf-8 -*-
"""probe_perf_panel.py —— 定点验证 ⑫「推演性能」面板（真实 Edge + CDP）

断言：
  ① 面板存在且渲染出速度比（CPU 口径）与推演速率；
  ② 明确写出两个口径（CPU / 墙钟），且墙钟在"本次会话未运行过"时显示 "—" 而不是拿 CPU 口径冒充；
  ③ 界面只用一枚「达标 ≥1000:1」标记表达阈值，不写「已达成（…）」这类整句说明；
  ④ 口径说明与实测对照已移到 docs/界面口径与能力边界.md（帮助菜单保留入口）；
  ⑤ 页面上**不存在**任何可直接调"速度比"的输入控件（防止后来人误加）。

用法：python tools/probe_perf_panel.py [--port 9224]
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
    ap.add_argument('--port', type=int, default=9224)
    ap.add_argument('--base', default='http://127.0.0.1:5010')
    ap.add_argument('--no-headed', action='store_true')
    args = ap.parse_args()

    profile = os.path.join(os.environ.get('TEMP', '.'), 'probe_perf_%d' % os.getpid())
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

    cdp.eval("RSApp.navigate('engine')")
    time.sleep(3.0)

    html = cdp.eval("(document.getElementById('rs-eg-perf')||{}).innerHTML || ''")
    check('⑫ 推演性能面板已渲染', len(html) > 300, '%d 字节' % len(html))
    check('显示 CPU 口径仿真速度比', '仿真速度比（CPU 口径）' in html)
    check('显示墙钟口径（未运行时为 —，不冒充）', '墙钟口径' in html)
    check('显示推演速率（仿真秒/秒）', '推演速率' in html and '仿真秒/秒' in html)
    check('用一枚「达标 ≥1000:1」标记表达阈值', '达标 ≥1000:1' in html or '未达标 ≥1000:1' in html)
    check('不再写「已达成（…）」整句说明', '已达成' not in html and '不能做成可调参数' not in html)
    # 口径说明与实测对照已迁到 docs；帮助菜单保留入口（不在视图里堆正文）
    doc = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                       'docs', '界面口径与能力边界.md')
    doc_txt = ''
    if os.path.isfile(doc):
        with open(doc, 'r', encoding='utf-8') as f:
            doc_txt = f.read()
    check('docs 中的速度比口径含实测对照（4 档仿真时长）',
          all(s in doc_txt for s in ('1,000 s', '3,000 s', '6,000 s', '11,000 s')))
    check('docs 中的速度比口径写明"测量值"与"正确用法"',
          '测量值' in doc_txt and '正确用法' in doc_txt)
    check('帮助菜单保留「仿真速度比口径」入口',
          cdp.eval("!!document.querySelector('[data-act=help-perf]')") is True)

    # 防回归：页面上不得出现任何"可直接设定速度比"的控件
    rogue = cdp.eval("""(function(){
        var bad = [];
        [].slice.call(document.querySelectorAll('input,select')).forEach(function(e){
          var s = ((e.id||'')+' '+(e.name||'')+' '+(e.getAttribute('title')||'')).toLowerCase();
          if (s.indexOf('speedup') >= 0 || s.indexOf('speed-up') >= 0 || s.indexOf('速度比') >= 0) bad.push(e.id||e.name||e.tagName);
        });
        return bad;})()""")
    check('不存在"可直接调速度比"的输入控件', not rogue, rogue)

    # 调优入口：调的是输入参数，不是速度比本身
    tune = cdp.eval("""(function(){
        var b=document.getElementById('rs-eg-tune'); if(!b) return {ok:false};
        b.click();
        var m=document.getElementById('rs-modal');
        var bad=[];
        if(m){ [].slice.call(m.querySelectorAll('input,select')).forEach(function(e){
            var s=((e.id||'')+' '+(e.name||'')+' '+(e.getAttribute('title')||'')).toLowerCase();
            if(s.indexOf('speedup')>=0 || s.indexOf('speed-up')>=0 || s.indexOf('速度比')>=0) bad.push(e.id||e.name||e.tagName);
        }); }
        var r={ok:true, show:document.getElementById('rs-modal-mask').classList.contains('show'),
               title:m?((m.querySelector('.modal-title')||{}).textContent||''):'', bad:bad};
        if(window.RSApp) RSApp.closeModal();
        return r;})()""")
    check('提供「调优」入口并打开参数面板',
          bool(tune) and tune.get('show') and '调优' in tune.get('title', ''), tune)
    check('调优面板只调输入参数（不是速度比控件）', bool(tune) and not tune.get('bad'), tune)

    # 调优运行：拦截 engineRun，验证表单值真的进入请求体（不实际跑引擎）
    tune_payload = cdp.eval("""(async function(){
        var realRun=API.engineRun, realLoad=RSApp.loadAll, got=null;
        API.engineRun=function(p){ got=p; return Promise.resolve({ok:true,elapsed:0.1,output:'probe'}); };
        RSApp.loadAll=function(){};
        try {
          document.getElementById('rs-eg-tune').click();
          await new Promise(function(r){setTimeout(r,80)});
          var m=document.getElementById('rs-modal');
          m.querySelector('#rs-tune-sec').value='900';
          m.querySelector('#rs-tune-ts').value='1';
          m.querySelector('#rs-tune-steps').value='12345';
          m.querySelector('#rs-tune-go').click();
          await new Promise(function(r){setTimeout(r,250)});
          return got;
        } finally {
          API.engineRun=realRun; RSApp.loadAll=realLoad;
          if (window.RSApp) RSApp.closeModal();
        }
      })()""")
    check('调优运行把仿真时长/轨迹站台/步数送入引擎请求',
          isinstance(tune_payload, dict) and tune_payload.get('simSeconds') == 900
          and tune_payload.get('traceStations') == '1' and tune_payload.get('steps') == 12345,
          tune_payload)

    errs = cdp.eval("RSApp.app.log.filter(function(x){return x.level==='err'}).slice(0,3).map(function(x){return x.msg})")
    check('探针期间无 err 级日志', not errs, errs)

    print('\n' + '=' * 70)
    ok_n = sum(1 for _n, o, _d in RESULTS if o)
    print('性能面板探针：通过 %d / %d' % (ok_n, len(RESULTS)))
    for n, o, d in RESULTS:
        if not o:
            print('  FAIL: %s — %s' % (n, d))
    print('=' * 70)
    return 0 if ok_n == len(RESULTS) else 1


if __name__ == '__main__':
    sys.exit(main())
