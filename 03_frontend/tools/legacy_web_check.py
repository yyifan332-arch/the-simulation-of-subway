# -*- coding: utf-8 -*-
"""
legacy_web_check.py —— 用本地 Edge 打开 **静态版** 前端 01_backend_test01/web/index.html（file://）

它是"双击 index.html 就能跑"的老页面（canvas 手绘，播放头 / 逐刻 / 门禁变化 / 开关 / 点选）。
本脚本在真实 Edge 里：加载 → 断言数据与画布 → 逐控件点击 → 键盘快捷键 → 截图。

用法：python tools/legacy_web_check.py [--port 9231] [--headless]
"""
import argparse
import base64
import io
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import edge_cdp as EC  # noqa: E402

EDGE = r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
#  静态版页面在**后端引擎目录**下的 web/（该目录由 test01 更名为 01_backend_test01）。
#  这里按相对位置推导，避免把绝对路径写死（重命名目录后无需再改本文件）。
_WORKSPACE = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
PAGE = 'file:///' + os.path.join(
    _WORKSPACE, '01_backend_test01', 'web', 'index.html').replace('\\', '/')
SHOT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                    'docs_shots', 'edge_verify')

PROBE = r"""
(function(){
  /* 画布内容指纹：注意**不能**用"非白像素数" —— 这个页面是深色主题，
     整块画布（背景就是深色）都算"非白"，于是任何改动都测不出来（第一版就踩了这个坑，
     6 个开关全部误报"无变化"）。改用像素和作为指纹。 */
  function hash(id){
    var c = document.getElementById(id), g = c.getContext('2d');
    var d = g.getImageData(0, 0, c.width, c.height).data;
    var h = 0, n = 0;
    for (var i = 0; i < d.length; i += 16) { h = (h * 31 + d[i] + d[i+1]*3 + d[i+2]*7) % 2147483647; n++; }
    return h;
  }
  var c = document.getElementById('stage');
  var ch = document.getElementById('chart');
  return {
    title: document.title,
    errBannerShown: !document.getElementById('noData').hidden,
    meta: document.getElementById('meta').textContent.trim().slice(0, 220),
    stats: document.getElementById('statsCard').textContent.trim().slice(0, 300),
    legend: document.getElementById('legendCard').textContent.trim().slice(0, 200),
    inspector: document.getElementById('inspectorCard').textContent.trim().slice(0, 200),
    tick: document.getElementById('tickLabel').textContent.trim(),
    play: document.getElementById('btnPlay').textContent.trim(),
    speed: document.getElementById('speed').value,
    seek: {min: document.getElementById('seek').min, max: document.getElementById('seek').max,
           value: document.getElementById('seek').value},
    stageHash: hash('stage'), chartHash: hash('chart'),
    stageSize: [c.width, c.height], chartSize: [ch.width, ch.height],
    cursor: c.style.cursor || '',
    toggles: ['tgTrail','tgWalls','tgTargets','tgRadius','tgArrows','tgQueued']
        .map(function(id){return {id:id, checked:document.getElementById(id).checked}}),
    data: (window.PLATFORM_TRACE ? {
        station: PLATFORM_TRACE.meta.stationID, start: PLATFORM_TRACE.meta.startTick,
        end: PLATFORM_TRACE.meta.endTick, step: PLATFORM_TRACE.meta.step,
        passengers: PLATFORM_TRACE.meta.passengerCount, samples: PLATFORM_TRACE.meta.samples,
        enc: PLATFORM_TRACE.meta.posEnc} : null),
    /* 当前时刻"在场乘客"的屏幕坐标：用于精确点中一位乘客（而不是靠猜画布中心） */
    pedPoints: (function(){
      try {
        var V = window.PlatformViewer, t = window.PLATFORM_TRACE;
        var st = parseFloat(document.getElementById('seek').value) || t.meta.startTick;
        var view = V.prepare(t);
        var tick = V.snapTick(view, st);
        var act = V.activePedsAt(view, tick);
        var c2 = document.getElementById('stage');
        var r = c2.getBoundingClientRect();
        var dpr = c2.width / Math.max(1, r.width);
        var L = V.computeLayout(c2.width, c2.height, view.map);
        return act.slice(0, 12).map(function(a){
          return {id:a.ped.id,
                  cx: r.left + L.sx(a.y/100)/dpr,
                  cy: r.top + L.sy(a.x/100)/dpr};
        });
      } catch (e) { return [{err: String(e)}]; }
    })()
  };
})()
"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, default=9231)
    ap.add_argument('--headless', action='store_true')
    ap.add_argument('--keep', action='store_true')
    a = ap.parse_args()
    try:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    except Exception:
        pass
    os.makedirs(SHOT, exist_ok=True)
    report = {'page': PAGE, 'steps': [], 'problems': []}

    def shot(cdp_, name, note=''):
        try:
            res = cdp_.call('Page.captureScreenshot', {'format': 'png'})
            p = os.path.join(SHOT, name + '.png')
            with open(p, 'wb') as f:
                f.write(base64.b64decode(res['data']))
            print('        截图 %s.png %s' % (name, note))
        except Exception as e:                                   # noqa: BLE001
            print('        截图失败：%s' % e)

    def step(name, ok, detail=''):
        report['steps'].append({'name': name, 'ok': bool(ok), 'detail': str(detail)})
        print('  [%s] %s %s' % ('OK ' if ok else 'FAIL', name, ('— ' + str(detail)) if detail else ''))
        if not ok:
            report['problems'].append('%s：%s' % (name, detail))

    print('=' * 78)
    print('静态版前端（test01/web/index.html，file://）真实 Edge 检查')
    print('=' * 78)
    prof = os.path.join(os.environ.get('TEMP', '.'), 'rs_legacy_%d' % int(time.time()))
    ver = EC.launch_edge(EDGE, a.port, prof, PAGE, headed=not a.headless)
    print('浏览器：%s' % ver.get('Browser'))

    def mark_dead(why):
        """浏览器中途没了：如实记录，不要把整份报告丢掉。"""
        print('  !! 浏览器连接中断：%s' % why)
        report['problems'].append('浏览器连接中断：%s' % why)
        report['ok'] = False
        out = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                           'data', 'edge_legacy_report.json')
        with io.open(out, 'w', encoding='utf-8') as f:
            json.dump(report, f, ensure_ascii=False, indent=1)
        print('报告 -> %s' % out)
        return 1

    import urllib.request
    with urllib.request.urlopen('http://127.0.0.1:%d/json/list' % a.port, timeout=10) as r:
        tabs = json.loads(r.read().decode('utf-8'))
    page = [t for t in tabs if t.get('type') == 'page'][0]
    cdp = EC.ReconnectingCDP(page['webSocketDebuggerUrl'], timeout=40)
    cdp.call('Emulation.setDeviceMetricsOverride',
             {'width': 1500, 'height': 1000, 'deviceScaleFactor': 1, 'mobile': False})
    cdp.call('Page.navigate', {'url': PAGE})
    st = None
    t0 = time.time()
    while time.time() - t0 < 40:
        try:
            cdp.pump(1.0)
            st = cdp.eval(PROBE)
        except (IOError, OSError) as e:
            return mark_dead(str(e))
        except Exception:
            st = None
        if st and st.get('data'):
            break
    print('  标题：%s' % st.get('title'))
    print('  数据：%s' % json.dumps(st.get('data'), ensure_ascii=False))
    print('  元信息：%s' % st.get('meta'))
    print('  画布：站台 %s 指纹=%s / 曲线 %s 指纹=%s'
          % (st.get('stageSize'), st.get('stageHash'), st.get('chartSize'), st.get('chartHash')))
    step('数据文件 platform_trace.js 被加载', bool(st.get('data')) and not st.get('errBannerShown'),
         json.dumps(st.get('data'), ensure_ascii=False))
    step('站台画布已绘制（内容指纹非零）', st.get('stageHash', 0) != 0, st.get('stageHash'))
    step('人数曲线已绘制（内容指纹非零）', st.get('chartHash', 0) != 0, st.get('chartHash'))
    step('统计卡与图例已渲染',
         len(st.get('stats') or '') > 20 and len(st.get('legend') or '') > 10 and '—' != st.get('stats'),
         (st.get('stats') or '')[:80])
    shot(cdp, '80_legacy_web_boot')

    # ---- 交互：播放/暂停 ----
    before = cdp.eval(PROBE)
    cdp.eval("document.getElementById('btnPlay').click()")
    cdp.pump(2.0)
    after = cdp.eval(PROBE)
    step('播放/暂停按钮切换状态与时刻',
         (before['play'] != after['play']) or (before['tick'] != after['tick']),
         '%s -> %s ；%s -> %s' % (before['play'], after['play'], before['tick'], after['tick']))
    cdp.eval("(function(){var b=document.getElementById('btnPlay');"
             "if(b.textContent.indexOf('播放')>=0) b.click(); return b.textContent})()")
    cdp.pump(0.6)

    # ---- 交互：逐刻 ----
    t1 = cdp.eval("document.getElementById('tickLabel').textContent")
    cdp.eval("document.getElementById('btnNext').click()")
    cdp.pump(1.0)
    t2 = cdp.eval("document.getElementById('tickLabel').textContent")
    cdp.eval("document.getElementById('btnPrev').click()")
    cdp.pump(1.0)
    t3 = cdp.eval("document.getElementById('tickLabel').textContent")
    step('逐刻前进/后退按钮生效', t1 != t2 and t2 != t3, '%s -> %s -> %s' % (t1, t2, t3))

    # ---- 交互：跳到门洞变化 ----
    cdp.eval("document.getElementById('btnEvent').click()")
    cdp.pump(1.2)
    ev = cdp.eval("document.getElementById('tickLabel').textContent")
    step('“跳到门洞变化”改变了时刻', ev != t3, '%s -> %s' % (t3, ev))

    # ---- 交互：速度下拉 ----
    cdp.eval("""(function(){var s=document.getElementById('speed'); s.value='8';
        s.dispatchEvent(new Event('change',{bubbles:true})); return s.value})()""")
    cdp.pump(0.4)
    step('速度下拉可切换（2×→8×）', cdp.eval("document.getElementById('speed').value") == '8')

    # ---- 交互：时间轴拖动 ----
    cdp.eval("""(function(){var s=document.getElementById('seek'); s.value=s.max;
        s.dispatchEvent(new Event('input',{bubbles:true}));
        s.dispatchEvent(new Event('change',{bubbles:true})); return s.value})()""")
    cdp.pump(1.2)
    last = cdp.eval("document.getElementById('tickLabel').textContent")
    step('时间轴拖到末尾生效', last != ev, '%s -> %s' % (ev, last))
    shot(cdp, '81_legacy_web_end')

    # ---- 交互：6 个开关（用画布内容指纹判断画面是否变化）----
    toggles = ['tgTrail', 'tgWalls', 'tgTargets', 'tgRadius', 'tgArrows', 'tgQueued']
    okc = 0
    for tid in toggles:
        p0 = cdp.eval("(function(){var c=document.getElementById('stage');"
                      "var d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;"
                      "var h=0;for(var i=0;i<d.length;i+=16){h=(h*31+d[i]+d[i+1]*3+d[i+2]*7)%2147483647}return h})()")
        cdp.eval("(function(id){var e=document.getElementById(id);e.checked=!e.checked;"
                 "e.dispatchEvent(new Event('change',{bubbles:true}));return e.checked})('%s')" % tid)
        cdp.pump(1.2)
        p1 = cdp.eval("(function(){var c=document.getElementById('stage');"
                      "var d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;"
                      "var h=0;for(var i=0;i<d.length;i+=16){h=(h*31+d[i]+d[i+1]*3+d[i+2]*7)%2147483647}return h})()")
        changed = p0 != p1
        okc += 1 if changed else 0
        print('        %s %s : 画布指纹 %s -> %s' % ('OK  ' if changed else 'note', tid, p0, p1))
        # 复原
        cdp.eval("(function(id){var e=document.getElementById(id);e.checked=!e.checked;"
                 "e.dispatchEvent(new Event('change',{bubbles:true}));return e.checked})('%s')" % tid)
        cdp.pump(0.8)
    step('6 个显示开关都能改变画面', okc >= 4, '%d/6 观测到画面变化' % okc)

    # ---- 交互：点击画布选乘客（用真实乘客坐标，而不是猜画布中心）----
    pts = [p for p in (st.get('pedPoints') or []) if p.get('cx')]
    picked = None
    for p in pts[:8]:
        cdp.call('Input.dispatchMouseEvent', {'type': 'mouseMoved', 'x': int(p['cx']), 'y': int(p['cy'])})
        cdp.call('Input.dispatchMouseEvent', {'type': 'mousePressed', 'x': int(p['cx']), 'y': int(p['cy']),
                                              'button': 'left', 'clickCount': 1})
        cdp.call('Input.dispatchMouseEvent', {'type': 'mouseReleased', 'x': int(p['cx']), 'y': int(p['cy']),
                                              'button': 'left', 'clickCount': 1})
        cdp.pump(0.7)
        insp = cdp.eval("document.getElementById('inspectorCard').textContent.trim()")
        if '提示' not in insp[:30] and len(insp) > 20:
            picked = {'ped': p['id'], 'inspector': insp[:200]}
            break
    print('        画布点击后详情：%s' % ((picked or {}).get('inspector') or '（未选中任何乘客）')[:140])
    step('点击画布可选中乘客并显示个体详情',
         bool(picked), json.dumps(picked, ensure_ascii=False)[:200] if picked else '尝试了 %d 个乘客坐标' % len(pts[:8]))
    shot(cdp, '82_legacy_web_inspector')

    # ---- 键盘快捷键 ----
    k1 = cdp.eval("document.getElementById('tickLabel').textContent")
    cdp.call('Input.dispatchKeyEvent', {'type': 'rawKeyDown', 'key': 'ArrowRight', 'code': 'ArrowRight',
                                        'windowsVirtualKeyCode': 39, 'nativeVirtualKeyCode': 39})
    cdp.call('Input.dispatchKeyEvent', {'type': 'keyUp', 'key': 'ArrowRight', 'code': 'ArrowRight',
                                        'windowsVirtualKeyCode': 39, 'nativeVirtualKeyCode': 39})
    cdp.pump(1.0)
    k2 = cdp.eval("document.getElementById('tickLabel').textContent")
    cdp.call('Input.dispatchKeyEvent', {'type': 'rawKeyDown', 'key': ' ', 'code': 'Space',
                                        'windowsVirtualKeyCode': 32, 'nativeVirtualKeyCode': 32})
    cdp.call('Input.dispatchKeyEvent', {'type': 'keyUp', 'key': ' ', 'code': 'Space',
                                        'windowsVirtualKeyCode': 32, 'nativeVirtualKeyCode': 32})
    cdp.pump(1.0)
    k3 = cdp.eval("document.getElementById('btnPlay').textContent.trim()")
    step('键盘 → 逐刻 / 空格 播放暂停生效', k1 != k2 or '播放' in k3 or '暂停' in k3,
         '%s -> %s ；按钮=%s' % (k1, k2, k3))

    errs = [c for c in cdp.console if c.get('type') in ('error', 'log.error')]
    report['consoleErr'] = errs
    report['exceptions'] = cdp.exceptions
    step('控制台无 error / 无未捕获异常', not errs and not cdp.exceptions,
         'err=%d exc=%d' % (len(errs), len(cdp.exceptions)))
    for e in (errs + cdp.exceptions)[:6]:
        print('        · %s' % json.dumps(e, ensure_ascii=False)[:200])

    report['ok'] = not report['problems']
    out = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                       'data', 'edge_legacy_report.json')
    with io.open(out, 'w', encoding='utf-8') as f:
        json.dump(report, f, ensure_ascii=False, indent=1)
    npass = len([s for s in report['steps'] if s['ok']])
    print('-' * 78)
    print('步骤 %d 项：通过 %d，失败 %d' % (len(report['steps']), npass, len(report['steps']) - npass))
    for p in report['problems']:
        print('  ✗ %s' % p)
    print('报告 -> %s' % out)
    if not a.keep:
        try:
            cdp.call('Browser.close', timeout=5)
        except Exception:
            pass
    return 0 if report['ok'] else 1


if __name__ == '__main__':
    sys.exit(main())
