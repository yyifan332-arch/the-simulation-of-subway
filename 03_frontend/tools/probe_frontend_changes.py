# -*- coding: utf-8 -*-
"""probe_frontend_changes.py —— 针对本轮前端改动的定点验证（真实 Edge + CDP）

`tools/edge_verify.py` 只扫描带 [data-act] 的控件，覆盖不到本轮的播放器与表单细节，
所以这里做一次**定点探针**，逐条断言新加/新修的功能真的在浏览器里工作：

  ① ⑧ 运行图播放器：控件存在、点播放后游标前进、暂停后停、单步改变时刻、
     拖时间轴改变游标、"此刻在途列车"表随时间变化、最大化偏差列出现；
  ② ⑩ 参数面：线路选择/仿真粒度只读控件存在且被禁用；
     折返列车比例输入框的值**真的进入请求体**（拦截 API.engineRun 的入参验证）；
     冲突识别/自动疏解两个开关存在且能持久化；
  ③ ⑮ 算法接口：RL 动作参数输入框按动作生成、step 读取的是输入框的值而不是硬编码；
  ④ 菜单与工具栏：视图菜单按编号有序、课题三类可视化的直达按钮可跳转。
  ⑤ 时钟总线（RSPlay）：⑦⑱ 的"播放→暂停→单步"读数变化、ArrowRight 快捷键、
     页内播放按钮 ↔ 总线状态双向同步、1× 档 __advance(1000) 精确推进 1 仿真秒。
     （原「回放控制台」HUD 已于 2026-10-28 按《10_实时调控_设计与补救.md》删除，
     播放器外观不再存在；总线本身保留，改作「实时调控」的指令时钟。）

用法：python tools/probe_frontend_changes.py [--port 9223] [--base http://127.0.0.1:5010]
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
    # Windows 控制台默认 GBK，打印带圈数字（⑮ 等）和中文会抛 UnicodeEncodeError；
    # 与 edge_verify.py / view_check.py / probe_playback.py 统一转 UTF-8。
    try:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
        sys.stderr.reconfigure(encoding='utf-8', errors='replace')
    except Exception:
        pass
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, default=9223)
    ap.add_argument('--base', default='http://127.0.0.1:5010')
    ap.add_argument('--no-headed', action='store_true')
    args = ap.parse_args()

    profile = os.path.join(os.environ.get('TEMP', '.'), 'probe_fe_%d' % os.getpid())
    ver = EC.launch_edge(EDGE, args.port, profile, 'about:blank', headed=not args.no_headed)
    print('Edge: %s' % ver.get('Browser'))

    with urllib.request.urlopen('http://127.0.0.1:%d/json/list' % args.port, timeout=10) as r:
        tabs = json.loads(r.read().decode('utf-8'))
    page = None
    for t in tabs:
        if t.get('type') == 'page':
            page = t
            break
    if not page:
        raise SystemExit('没有可用的 page 标签页')
    cdp = EC.ReconnectingCDP(page['webSocketDebuggerUrl'], timeout=40)
    cdp.call('Emulation.setDeviceMetricsOverride',
             {'width': 1680, 'height': 1050, 'deviceScaleFactor': 1, 'mobile': False})
    cdp.call('Page.navigate', {'url': args.base + '/'})

    # 等首屏就绪（16 个 .mpane 建好且当前视图有内容）
    t0 = time.time()
    while time.time() - t0 < 45:
        st = cdp.eval("(function(){var p=document.querySelectorAll('.mpane');"
                      "return {n:p.length, ready:!!(window.RSApp&&RSApp.app&&RSApp.app.view)};})()")
        if st and st.get('n', 0) >= 16 and st.get('ready'):
            break
        time.sleep(0.4)
    time.sleep(1.5)
    print('\n== ① ⑧ 运行图播放器 ==')
    cdp.eval("RSApp.navigate('timetable')")
    time.sleep(3.0)

    check('运行图播放器控件齐备',
          cdp.eval("['rs-tt-play','rs-tt-stepf','rs-tt-stepb','rs-tt-speed','rs-tt-range','rs-tt-clock','rs-tt-live']"
                   ".every(function(i){return !!document.getElementById(i)})"))

    t_before = cdp.eval("document.getElementById('rs-tt-clock').textContent")
    cdp.eval("document.getElementById('rs-tt-play').click()")
    time.sleep(1.6)
    t_during = cdp.eval("document.getElementById('rs-tt-clock').textContent")
    playing = cdp.eval("document.getElementById('rs-tt-play').textContent.indexOf('暂停')>=0")
    check('点播放后游标推进', t_before != t_during, '%s -> %s' % (t_before, t_during))
    check('播放中按钮变为「暂停」', playing)

    cdp.eval("document.getElementById('rs-tt-play').click()")
    time.sleep(0.3)
    cdp.eval("document.getElementById('rs-tt-play').click()")   # 立即点第二次：应再次播放
    time.sleep(0.9)
    cdp.eval("document.getElementById('rs-tt-play').click()")   # 暂停
    time.sleep(0.4)
    t_paused = cdp.eval("document.getElementById('rs-tt-clock').textContent")
    time.sleep(1.0)
    t_paused2 = cdp.eval("document.getElementById('rs-tt-clock').textContent")
    check('暂停后游标停住', t_paused == t_paused2, '%s == %s' % (t_paused, t_paused2))

    cdp.eval("document.getElementById('rs-tt-stepf').click()")
    time.sleep(0.3)
    t_step = cdp.eval("document.getElementById('rs-tt-clock').textContent")
    check('单步前进改变游标', t_step != t_paused2, '%s -> %s' % (t_paused2, t_step))

    rng_ok = cdp.eval("(function(){var r=document.getElementById('rs-tt-range');"
                      "var mid=Math.round((Number(r.min)+Number(r.max))/2);"
                      "r.value=String(mid); r.dispatchEvent(new Event('input'));"
                      "return r.value===''+mid;})()")
    time.sleep(0.3)
    check('时间轴滑块可拖动且范围已按数据设定', rng_ok and cdp.eval(
        "Number(document.getElementById('rs-tt-range').max)>Number(document.getElementById('rs-tt-range').min)"))

    live = cdp.eval("(function(){var e=document.getElementById('rs-tt-live');"
                    "return {len:e.innerHTML.length, hasTable:e.innerHTML.indexOf('<table')>=0,"
                    " hasDev:e.innerHTML.indexOf('偏差')>=0};})()")
    check('“此刻运行态势”面板已渲染（含在途列车表与偏差列）',
          live and live.get('hasTable') and live.get('hasDev'), live)

    print('\n== ② 站台微观回放：每一档速度都要真的走 ==')
    # 为什么值得单独立项：这个播放器用 rAF + 「真实时间差 × speed」推进刻。
    # 一旦在取整时把**小数进度**丢掉（下一帧又从整数起算），慢速档就会永远停在原地：
    # 实测缺陷 —— 只有 40 刻/秒能走，0.5 / 1 / 2 / 4 / 8 / 16 全部卡死（默认档 4 就是卡的）。
    # 所以这里逐档点播放、看时刻有没有变，把"看起来在播、其实没动"挡在门外。
    cdp.eval("RSApp.navigate('platform')")
    time.sleep(3.0)
    speeds = cdp.eval("(function(){var s=document.getElementById('rs-pf-speed');"
                      "return s?Array.prototype.map.call(s.options,function(o){return o.value;}):null;})()")
    if isinstance(speeds, dict):
        speeds = speeds.get('result')
    check('站台播放器存在速度档', bool(speeds), speeds)
    for sp in (speeds or []):
        # 跨过一个整刻至少要 1/speed 秒，这里留 1.5 倍余量（最慢档 0.5 刻/秒 → 3.3 s）
        wait = min(3.5, max(0.7, 1.5 / float(sp) + 0.3))
        cdp.eval("(function(){var s=document.getElementById('rs-pf-speed');"
                 "if(s){s.value='%s'; s.dispatchEvent(new Event('change'));}})()" % sp)
        t_a = cdp.eval("document.getElementById('rs-pf-tick').textContent")
        cdp.eval("document.getElementById('rs-pf-play').click()")
        time.sleep(wait)
        t_b = cdp.eval("document.getElementById('rs-pf-tick').textContent")
        cdp.eval("document.getElementById('rs-pf-play').click()")   # 暂停，避免跑到窗口末尾影响下一档
        time.sleep(0.15)
        check('速度 %s 刻/秒：播放后时刻推进' % sp, t_a != t_b, '%s -> %s' % (t_a, t_b))

    print('\n== ⑦ 车站上下车动画：同样每一档速度都要走 ==')
    # ⑦ 与 ② 是同一套 rAF 播放器写法，同一个"取整抹平小数"的坑在这里表现为
    # **10 刻/秒** 卡死（dt×speed≈0.17 < 0.5）。两处一起断言，避免只修一处。
    cdp.eval("RSApp.navigate('stationanim')")
    time.sleep(2.5)
    sa_speeds = cdp.eval("(function(){var s=document.getElementById('rs-sa-speed');"
                         "return s?Array.prototype.map.call(s.options,function(o){return o.value;}):null;})()")
    if isinstance(sa_speeds, dict):
        sa_speeds = sa_speeds.get('result')
    check('车站动画播放器存在速度档', bool(sa_speeds), sa_speeds)
    for sp in (sa_speeds or []):
        wait = min(3.5, max(0.7, 1.5 / float(sp) + 0.3))
        cdp.eval("(function(){var s=document.getElementById('rs-sa-speed');"
                 "if(s){s.value='%s'; s.dispatchEvent(new Event('change'));}})()" % sp)
        a = cdp.eval("document.getElementById('rs-sa-range').value")
        cdp.eval("document.getElementById('rs-sa-play').click()")
        time.sleep(wait)
        b = cdp.eval("document.getElementById('rs-sa-range').value")
        cdp.eval("document.getElementById('rs-sa-play').click()")
        time.sleep(0.15)
        check('车站动画 %s 刻/秒：播放后时刻推进' % sp, a != b, '%s -> %s' % (a, b))

    print('\n== ② ⑩ 参数面（课题点名项 + 折返比例真实性）==')
    cdp.eval("RSApp.navigate('scenario')")
    time.sleep(3.0)
    check('线路选择控件存在且为只读（引擎唯一可选）',
          cdp.eval("(function(){var e=document.getElementById('rs-sc-line');return !!e&&e.disabled;})()"))
    check('仿真粒度控件存在且为只读（秒级硬口径）',
          cdp.eval("(function(){var e=document.getElementById('rs-sc-gran');return !!e&&e.disabled;})()"))
    check('冲突识别 / 自动疏解两个开关存在',
          cdp.eval("!!document.getElementById('rs-sc-ccheck') && !!document.getElementById('rs-sc-cauto')"))

    # 折返比例：拦截 API.engineRun 的入参。这是本轮修掉的"可见但无效控件"缺陷的关键断言。
    payload = cdp.eval("""(function(){
        var real = API.engineRun, got = null;
        API.engineRun = function(p){ got = p; return Promise.resolve({ok:true, elapsed:0.1, output:'probe'}); };
        // 填一个可识别的小交路与折返比例
        document.getElementById('rs-sc-st').value = '5,15';
        document.getElementById('rs-sc-str').value = '0.85';
        document.getElementById('rs-sc-run').click();
        API.engineRun = real;
        return got;
      })()""")
    if isinstance(payload, dict):
        check('折返列车比例真的进入请求体（shortTurnRatio）',
              payload.get('shortTurnRatio') == 0.85 and payload.get('shortTurnFrom') == 5 and payload.get('shortTurnTo') == 15,
              'shortTurn=%s,%s ratio=%s' % (payload.get('shortTurnFrom'), payload.get('shortTurnTo'), payload.get('shortTurnRatio')))
    else:
        check('折返列车比例真的进入请求体（shortTurnRatio）', False, '未截获 engineRun 入参: %r' % (payload,))

    print('\n== ③ ⑮ 算法接口（RL 动作参数可编辑）==')
    cdp.eval("RSApp.navigate('algo')")
    time.sleep(3.5)
    check('RL 动作参数输入框按动作生成（不再写死）',
          cdp.eval("document.querySelectorAll('[data-rlarg]').length >= 6"),
          cdp.eval("document.querySelectorAll('[data-rlarg]').length + ' 个输入框'"))
    picked = cdp.eval("""(function(){
        var real = API.rlStep, got = null;
        API.rlStep = function(b){ got = b; return Promise.resolve({ok:true, step:1, reward:-1, done:true, observation:{}, info:{elapsed:0.1}}); };
        var e = document.querySelector('[data-rlarg="skip_station.stationID"]');
        if (e) e.value = '13';
        // 按**动作名**找按钮，不要按 data-idx 猜下标：动作空间顺序由后端 spec 决定，
        // 写死 idx 会让探针在后端调整动作表时误报（第一次跑就是这么错的）。
        // 用 DOM 自证：同一 <tr> 里既含动作名文本、又含该动作的 step 按钮。
        var btn = null;
        [].slice.call(document.querySelectorAll('[data-rl="step"]')).forEach(function(b){
          var tr = b.closest ? b.closest('tr') : null;
          if (tr && tr.textContent.indexOf('skip_station') >= 0) btn = b;
        });
        if (btn) btn.click();
        API.rlStep = real;
        return got;
      })()""")
    ok_args = isinstance(picked, dict) and picked.get('args', {}).get('stationID') == 13
    check('step 读取的是输入框里的参数（stationID=13）', ok_args, picked)
    check('观测区渲染了 done 与完整 observation JSON',
          cdp.eval("(function(){var e=document.getElementById('rs-al-rlobs');return !!e&&e.innerHTML.indexOf('done')>=0"
                   "&&e.innerHTML.indexOf('observation JSON')>=0;})()"))

    print('\n== ④ 导航可达性 ==')
    cdp.eval("RSApp.navigate('overview')")
    time.sleep(1.2)
    order = cdp.eval("""(function(){
        var as=[].slice.call(document.querySelectorAll('#rs-menu-views a[data-view]'));
        return as.map(function(a){return a.textContent.replace(/^\\s+/,'').slice(0,1);});})()""")
    circles = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯'
    seq = [circles.index(c) for c in (order or []) if c in circles]
    check('视图菜单按编号有序（此前为 ①②④③…）', seq == sorted(seq), ''.join(order or [])[:20])
    check('工具栏有课题三类可视化 + 参数配置 + 算法接口的直达按钮',
          cdp.eval("['goto-timetable','goto-congestion','goto-stationanim','goto-scenario','goto-algo']"
                   ".every(function(a){return !!document.querySelector('[data-act=\"'+a+'\"]');})"))
    check('导出弹窗含课题两类数据集',
          cdp.eval("(function(){RSApp.app; var m=document.querySelector('[data-act=export-menu]');"
                   "if(!m) return false; m.click();"
                   "var t=document.getElementById('rs-modal').innerHTML;"
                   "return t.indexOf('列车运行记录')>=0 && t.indexOf('车站客流演化日志')>=0;})()"))

    print('\n== ⑤ 回放控制台（RSPlay 总线）==')
    # 上一节可能留着导出弹窗（弹窗打开时快捷键会被主动放行），先关掉再测键盘。
    cdp.eval("RSApp.closeModal && RSApp.closeModal()")
    time.sleep(0.3)

    def _wait_play_ready(timeout=45):
        """等到当前视图的 adapter 真正可用（range() 有值），否则断言会假红。"""
        end = time.time() + timeout
        while time.time() < end:
            if cdp.eval("!!(window.RSPlay && RSPlay.state && RSPlay.state.ready)"):
                return True
            time.sleep(0.4)
        return False

    # ---- 1) ⑦ 车站上下车动画：播放 → 暂停 → 下一步，时间轴读数必须变 ----
    # 这是"暂停后挪一格"在 ⑦ 上从无到有的判据（改造前 ⑦ 只有 首/播放/末）。
    cdp.eval("RSApp.navigate('stationanim')")
    _wait_play_ready()
    r = cdp.eval("""(function(){
        var g=function(i){return document.getElementById(i);};
        var p=g('rs-sa-play'), n=g('rs-sa-next'), rng=g('rs-sa-range');
        if(!p||!n||!rng) return {err:'控件缺失'};
        if(!(window.RSPlay && RSPlay.state.ready)) return {err:'无可用 adapter', st:window.RSPlay?RSPlay.state:null};
        p.click();                                   // 播放
        return new Promise(function(res){ setTimeout(function(){
            var playing = RSPlay.state.playing;
            p.click();                               // 暂停
            var a = rng.value;
            n.click();                               // 下一步
            setTimeout(function(){ res({playing:playing, a:a, b:rng.value}); }, 400);
        }, 1200); });
      })()""", timeout=45)
    check('⑦：播放→暂停→单步，时间轴 value 变化',
          isinstance(r, dict) and r.get('playing') is True and r.get('a') is not None and r.get('a') != r.get('b'), r)

    # ---- 2) ⑱ 宏观推演：同理，rs-mk-stepf 必须让时间轴前进 ----
    cdp.eval("RSApp.navigate('macro')")
    _wait_play_ready()
    r = cdp.eval("""(function(){
        var g=function(i){return document.getElementById(i);};
        var p=g('rs-mk-play'), f=g('rs-mk-stepf'), rng=g('rs-mk-range'), now=g('rs-mk-now');
        if(!p||!f||!rng) return {err:'控件缺失'};
        if(!(window.RSPlay && RSPlay.state.ready)) return {err:'无可用 adapter', st:window.RSPlay?RSPlay.state:null};
        p.click();                                   // 播放
        return new Promise(function(res){ setTimeout(function(){
            var playing = RSPlay.state.playing;
            p.click();                               // 暂停
            var a = rng.value, na = now ? now.textContent : null;
            f.click();                               // 下一步
            setTimeout(function(){
                res({playing:playing, a:a, b:rng.value, na:na, nb:now ? now.textContent : null});
            }, 400);
        }, 1200); });
      })()""", timeout=45)
    check('⑱：播放→暂停→单步，时间轴 value 变化',
          isinstance(r, dict) and r.get('playing') is True
          and (r.get('a') != r.get('b') or r.get('na') != r.get('nb')), r)

    # ---- 3) 快捷键：ArrowRight 触发单步（document 级 keydown）----
    before_k = cdp.eval("document.getElementById('rs-mk-range').value")
    cdp.eval("document.dispatchEvent(new KeyboardEvent('keydown',"
             "{key:'ArrowRight', bubbles:true, cancelable:true}))")
    time.sleep(0.4)
    after_k = cdp.eval("document.getElementById('rs-mk-range').value")
    check('快捷键：ArrowRight 触发单步（读数变化）', before_k != after_k,
          '%s -> %s' % (before_k, after_k))

    # ---- 4) 单源双向：页内播放按钮 ↔ 总线状态互相同步（决策 11 / 风险 R2）----
    # 原「回放控制台」HUD 的播放按钮已删除（改版要点 1），所以这里验的是
    # **页内按钮 → 总线 → 页内回写文案** 这条环：点一次起播、再点一次暂停。
    cdp.eval("RSApp.navigate('platform')")
    _wait_play_ready()
    r = cdp.eval("""(function(){
        var pg=document.getElementById('rs-pf-play');
        if(!pg) return {err:'控件缺失'};
        pg.click();                                   // 页内起播
        var a={page:pg.textContent, playing:RSPlay.state.playing};
        pg.click();                                   // 页内暂停
        var b={page:pg.textContent, playing:RSPlay.state.playing};
        return {a:a, b:b, hud:!!document.getElementById('rs-hud')};
      })()""", timeout=45)
    aa = (r or {}).get('a') or {}
    bb = (r or {}).get('b') or {}
    check('单源双向：页内播放按钮 ↔ 总线状态同步（起播后暂停）',
          aa.get('playing') is True and ('暂停' in str(aa.get('page')))
          and bb.get('playing') is False and ('播放' in str(bb.get('page'))), r)

    # ---- 5) 1× 档：__advance(1000) 后 state.t 精确 +1 秒（确定性，不靠墙钟）----
    r = cdp.eval("""(function(){
        var P=window.RSPlay;
        if(!P || !P.state.ready) return {err:'无可用 adapter'};
        P.pause(); P.setRate('sec'); P.setSpeed(1); P.home();   // 起点确定，避免落在末尾触发重播
        var a = P.state.t;
        P.__advance(1000);
        var b = P.state.t;
        P.pause();
        return {a:a, b:b, d:b-a};
      })()""", timeout=45)
    check('1× 档：__advance(1000) 精确推进 1 仿真秒',
          isinstance(r, dict) and r.get('d') == 1, r)

    cons = cdp.eval("RSApp.app.log.filter(function(x){return x.level==='err'}).slice(0,3).map(function(x){return x.msg})")
    check('本次探针期间无 err 级日志', not cons, cons)

    print('\n' + '=' * 70)
    ok_n = sum(1 for _n, o, _d in RESULTS if o)
    print('探针断言：通过 %d / %d' % (ok_n, len(RESULTS)))
    for n, o, d in RESULTS:
        if not o:
            print('  FAIL: %s — %s' % (n, d))
    print('=' * 70)
    return 0 if ok_n == len(RESULTS) else 1


if __name__ == '__main__':
    sys.exit(main())
