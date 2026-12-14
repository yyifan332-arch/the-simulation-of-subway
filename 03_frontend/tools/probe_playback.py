# -*- coding: utf-8 -*-
"""probe_playback.py —— 「实时调控」面板端到端定点探针（真实 Edge + CDP）

2026-10-28 改版：原「回放控制台」（播放/暂停/单步/倍速/时间轴滑块）已按
《10_实时调控_设计与补救.md》删除，`playback.js` 保留的时间总线改作**调控时钟**，
右下角换成「实时调控」面板。因此本探针从"验播放器"改为"验调控台"：

  ① 结构：#rs-hud 存在，标题为「实时调控」，页面不再出现"回放控制台"；
     折叠胶囊文案匹配 `⚙ 调控 ·`，且 T=1500 时显示 `00:25:00`。
  ② 动作库：发车间隔 / 站台安全容量可勾选；折返在未开启时置灰；
     停运 / 跳站 / 组模式整行置灰且 title 写明"yyf 主机未支持"。
  ③ 真下发：勾选发车间隔 120 s、T=1500 → 点「下发并重跑」→ 等重跑完成，
     断言 `RSPlay.__lastControl()` 返回 ok，且 headwayPlan 含 `1500:120`
     （即引擎参数确实是 `--headway-plan "0:200,1500:120"`）。
  ④ 对比表：#rs-hud-cmp 里出现 6 行"基线 / 调控后 / Δ"，且至少一个 Δ 非 0。
  ⑤ 还原基线：点「还原基线」→ 等重跑完成 → /api/dataset 的 scenario.headwayPlan
     不再含 `1500:120`（数据集回到基线）。
  ⑥ 总线未被改坏：ArrowRight 仍能推动时钟（键盘保留，服务页内回放）。

为什么用 Input.dispatchKeyEvent 而不是 dispatchEvent(new KeyboardEvent)：
  后者是 `isTrusted=false` 的合成事件，测不出"页面滚动被 preventDefault 掉"这类真实行为。
  本探针只用它做一次"键盘还在"的冒烟，不重复原播放器的全套按键断言。

用法：
    python tools/probe_playback.py [--port 9247] [--base http://127.0.0.1:5016]
退出码：0 = 全部断言通过；非 0 = 有失败（便于 CI / 回归脚本判断）。
"""
import argparse
import base64
import json
import os
import sys
import time
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import edge_cdp as EC          # noqa: E402

EDGE = r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
RESULTS = []


def check(name, ok, detail=''):
    RESULTS.append((name, bool(ok), detail))
    print('  [%s] %s%s' % ('OK ' if ok else 'FAIL', name, ('  — ' + str(detail)) if detail else ''))


def key(cdp, k, code, vk, text=None):
    """发一次真实按键（keyDown + keyUp）。"""
    down = {'type': 'keyDown', 'key': k, 'code': code,
            'windowsVirtualKeyCode': vk, 'nativeVirtualKeyCode': vk}
    if text is not None:
        down['text'] = text
        down['unmodifiedText'] = text
    cdp.call('Input.dispatchKeyEvent', down)
    cdp.call('Input.dispatchKeyEvent', {
        'type': 'keyUp', 'key': k, 'code': code,
        'windowsVirtualKeyCode': vk, 'nativeVirtualKeyCode': vk})


def wait_for(cdp, expr, timeout=60.0, interval=0.25):
    """轮询等待 expr 为真；返回最后一次的值（超时返回 None）。"""
    end = time.time() + timeout
    last = None
    while time.time() < end:
        try:
            last = cdp.eval(expr)
        except Exception:                                    # noqa: BLE001
            last = None
        if last:
            return last
        time.sleep(interval)
    return last


def wait_text(cdp, elem_id, prefix, timeout=240.0):
    """等某个元素 textContent 以 prefix 开头（重跑是阻塞请求，最长给 4 分钟）。"""
    end = time.time() + timeout
    last = None
    while time.time() < end:
        last = cdp.eval("(function(){var e=document.getElementById('%s');return e?e.textContent:null;})()"
                        % elem_id)
        if last and str(last).startswith(prefix):
            return last
        time.sleep(0.5)
    return last


def state(cdp):
    return cdp.eval("(window.RSPlay ? RSPlay.state : null)") or {}


def dataset_scenario(base):
    """直接问后端要当前数据集的 scenario（不依赖浏览器缓存）。"""
    with urllib.request.urlopen(base + '/api/dataset', timeout=60) as r:
        d = json.loads(r.read().decode('utf-8'))
    return d.get('scenario') or {}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, default=9247)
    ap.add_argument('--base', default='http://127.0.0.1:5016')
    args = ap.parse_args()

    try:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    except Exception:                                        # noqa: BLE001
        pass

    profile = os.path.join(os.environ.get('TEMP', '.'), 'probe_control_%d' % os.getpid())
    ver = EC.launch_edge(EDGE, args.port, profile, 'about:blank', headed=False, size='1680,1050')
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
    cdp = EC.ReconnectingCDP(page['webSocketDebuggerUrl'], timeout=90)
    cdp.call('Emulation.setDeviceMetricsOverride',
             {'width': 1680, 'height': 1050, 'deviceScaleFactor': 1, 'mobile': False})
    cdp.call('Page.navigate', {'url': args.base + '/#view=platform'})

    # 等首屏外壳 + ② 的 3MB 轨迹加载完（ready = adapter 的 range() 已可用）
    ok = wait_for(cdp, "(function(){return !!(window.RSPlay && RSPlay.state && RSPlay.state.ready);})()",
                  timeout=90)
    check('② 站台微观回放已注册 adapter（时钟总线可用）', bool(ok), state(cdp))
    # 基线：首屏加载期间可能有与本功能无关的告警，只对"探针自己触发的"增量断言
    base_exc = len(cdp.exceptions)
    base_con = len([c for c in cdp.console if c.get('type') in ('error', 'log.error')])

    print('\n== ① 面板结构：标题 / 折叠文案 / 无播放器 UI ==')
    check('页面存在 #rs-hud（实时调控面板）', cdp.eval("!!document.getElementById('rs-hud')"))
    check('面板标题为「实时调控」',
          cdp.eval("(function(){var e=document.querySelector('#rs-hud .hud-title');"
                   "return e?e.textContent.trim():null;})()") == '实时调控')
    check('#rs-hud 内不再出现"回放控制台"字样',
          cdp.eval("document.getElementById('rs-hud').innerText.indexOf('回放控制台') < 0"))
    check('原播放器控件已全部移除（无 data-act=play-*）',
          cdp.eval("!document.querySelector('#rs-hud [data-act^=play-]')"))
    check('折叠胶囊文案匹配「⚙ 调控 ·」',
          str(cdp.eval("document.getElementById('rs-hud-fold-text').textContent")).startswith('⚙ 调控 ·'),
          cdp.eval("document.getElementById('rs-hud-fold-text').textContent"))

    # 把时钟定位到 1500 s，折叠文案应显示 00:25:00（HH:MM:SS）
    cdp.eval("(function(){RSPlay.pause(); RSPlay.seek(1500); return RSPlay.state.t})()")
    time.sleep(0.4)
    fold_txt = cdp.eval("document.getElementById('rs-hud-fold-text').textContent")
    check('T=1500 时折叠文案为「⚙ 调控 · 00:25:00」',
          str(fold_txt).strip() == '⚙ 调控 · 00:25:00', fold_txt)

    # 展开面板
    cdp.eval("document.getElementById('rs-hud-fold').click()")
    time.sleep(0.4)
    check('点折叠胶囊后展开（.open + body.hud-open）',
          cdp.eval("document.getElementById('rs-hud').classList.contains('open') && "
                   "document.body.classList.contains('hud-open')"))
    sub2 = cdp.eval("(function(){var e=document.querySelector('#rs-hud .hud-sub2');"
                    "return e?e.textContent:null;})()")
    check('副标题写明「T 生效 · 全量重跑（非续算）」',
          ('T 生效' in str(sub2)) and ('全量重跑' in str(sub2)) and ('非续算' in str(sub2)), sub2)

    print('\n== ② 动作库：受支持的才可勾选，未支持的置灰并注明 ==')
    check('受支持动作齐备（发车间隔 / 站台安全容量）',
          cdp.eval("!!document.getElementById('rs-hud-act-head') && "
                   "!!document.getElementById('rs-hud-act-cap')"))
    check('折返动作在未开启折返时置灰',
          cdp.eval("document.getElementById('rs-hud-act-tb').disabled === true"))
    na = cdp.eval("(function(){var e=document.querySelector('#rs-hud .ctl-act.off');"
                  "return e?{t:e.textContent.trim(),title:e.getAttribute('title')||''}:null;})()")
    check('停运/跳站/组模式整行置灰，且 title 写明 yyf 主机未支持',
          bool(na) and ('未支持' in str((na or {}).get('t'))) and
          ('yyf 主机未支持' in str((na or {}).get('title'))), na)

    print('\n== ③ 真下发：T=1500、发车间隔 120 s ==')
    cdp.eval("""(function(){
        document.getElementById('rs-hud-tin').value = '1500';
        var cb = document.getElementById('rs-hud-act-head'); cb.checked = true;
        document.getElementById('rs-hud-head').value = '120';
        RSPlay.applyControl();
        return true;
    })()""")
    status = wait_text(cdp, 'rs-hud-status', '✔', timeout=240)
    check('「下发并重跑」完成且状态为成功', bool(status) and str(status).startswith('✔'), status)
    lc = cdp.eval("RSPlay.__lastControl()") or {}
    check('后端返回 ok=true（真重跑完成）', lc.get('ok') is True,
          {k: lc.get(k) for k in ('ok', 'error', 'elapsed', 't')})
    check('返回的 t = 1500', lc.get('t') == 1500, lc.get('t'))
    hp = str(lc.get('headwayPlan') or '')
    php = str(((lc.get('params') or {}).get('scenario') or {}).get('headwayPlan') or '')
    check('headwayPlan 含「1500:120」', '1500:120' in hp, hp)
    check('params.scenario.headwayPlan 含「1500:120」（参数真的下发了）', '1500:120' in php, php)
    check('状态文案声明"已重跑全程"且"非断点续算"',
          ('已重跑全程' in str(status)) and ('非断点续算' in str(status)), status)

    print('\n== ④ 对比表：基线 vs 调控后（6 个指标 + Δ） ==')
    cmp_info = cdp.eval("""(function(){
        var host = document.getElementById('rs-hud-cmp');
        var t = host ? host.querySelector('table.ctl-table') : null;
        if (!t) return null;
        var heads = [].map.call(t.querySelectorAll('thead th'), function(x){return x.textContent.trim();});
        var rows = [].map.call(t.querySelectorAll('tbody tr'), function(tr){
            return [].map.call(tr.querySelectorAll('td'), function(td){return td.textContent.trim();});
        });
        return {heads:heads, rows:rows, txt:host.textContent};
    })()""") or {}
    rows = cmp_info.get('rows') or []
    check('对比表已渲染，且表头为 指标/基线/调控后/Δ',
          cmp_info.get('heads') == ['指标', '基线', '调控后', 'Δ'], cmp_info.get('heads'))
    check('对比表恰好 6 行（6 个指标）', len(rows) == 6, len(rows))
    nonzero = []
    for r in rows:
        if len(r) >= 4 and r[3] not in ('0', '—', ''):
            nonzero.append(r)
    check('至少一个 Δ 非 0（重跑确实改变了结果）', len(nonzero) > 0, nonzero[:3])
    check('对比表标注"已重跑（非续算）"', '已重跑（非续算）' in str(cmp_info.get('txt')))

    # 记录完整对比表（供报告引用）
    print('  对比表：')
    for r in rows:
        print('    ' + ' | '.join(r))

    print('\n== ⑤ 键盘仍可驱动时钟（总线未被改坏） ==')
    cdp.eval("(function(){var e=document.activeElement; if(e&&e.blur)e.blur(); return true;})()")
    t0 = (state(cdp) or {}).get('t')
    key(cdp, 'ArrowRight', 'ArrowRight', 39)
    time.sleep(0.4)
    t1 = (state(cdp) or {}).get('t')
    check('ArrowRight 仍能推动时钟（页内回放快捷键保留）', t0 != t1, '%s -> %s' % (t0, t1))

    print('\n== ⑥ 还原基线：按基线参数重跑，数据集回到基线 ==')
    time.sleep(1.5)      # 等上一次 apply 触发的 loadAll 完成
    cdp.eval("document.getElementById('rs-hud-restore').click()")
    rstatus = wait_text(cdp, 'rs-hud-status', '✔', timeout=240)
    check('「还原基线」完成且状态为成功', bool(rstatus) and str(rstatus).startswith('✔'), rstatus)
    rlc = cdp.eval("RSPlay.__lastControl()") or {}
    check('还原接口返回 ok=true', rlc.get('ok') is True,
          {k: rlc.get(k) for k in ('ok', 'error', 'elapsed', 'restoredFrom')})
    time.sleep(1.0)
    scen = dataset_scenario(args.base)
    hp2 = str(scen.get('headwayPlan') or '')
    check('还原后 /api/dataset 的 scenario.headwayPlan 不再含「1500:120」',
          '1500:120' not in hp2, hp2)
    check('还原后基线 KPI 与本次重跑一致（±0）',
          (rlc.get('baselineKpis') or {}).get('totalDeparted') == (rlc.get('kpis') or {}).get('totalDeparted'),
          {'baseline': (rlc.get('baselineKpis') or {}).get('totalDeparted'),
           'restored': (rlc.get('kpis') or {}).get('totalDeparted')})

    # 截图（可选产物，落在系统临时目录，不污染仓库）
    try:
        cdp.eval("document.getElementById('rs-hud-fold').click()")   # 折叠后再截图，看胶囊态
        time.sleep(0.3)
        cdp.eval("document.getElementById('rs-hud-fold').click()")
        time.sleep(0.3)
        shot = cdp.call('Page.captureScreenshot', {'format': 'png'}, timeout=40)
        p = os.path.join(os.environ.get('TEMP', '.'), 'rs_control_probe.png')
        with open(p, 'wb') as f:
            f.write(base64.b64decode(shot['data']))
        print('\n截图：%s' % p)
    except Exception as e:                                    # noqa: BLE001
        print('\n截图失败（不影响断言）：%s' % e)

    excs = [e for e in cdp.exceptions[base_exc:]]
    cons = [c for c in cdp.console if c.get('type') in ('error', 'log.error')][base_con:]
    check('探针期间无新增未捕获异常', not excs, [str(x)[:200] for x in excs[:3]])
    check('探针期间无新增 console.error', not cons, [str(x.get('args'))[:200] for x in cons[:3]])

    print('\n' + '=' * 70)
    ok_n = sum(1 for _n, o, _d in RESULTS if o)
    print('实时调控面板探针断言：通过 %d / %d' % (ok_n, len(RESULTS)))
    for n, o, d in RESULTS:
        if not o:
            print('  FAIL: %s — %s' % (n, d))
    print('=' * 70)

    # 收尾：用浏览器级 WebSocket 发 Browser.close 优雅关掉整个 Edge（连 renderer 一起），
    # 不要按 PID 直接 taskkill：launch_edge 内部 Popen 的句柄并没有返回出来。
    try:
        bws = ver.get('webSocketDebuggerUrl')
        if bws:
            bcdp = EC.CDP(bws, timeout=10)
            bcdp.call('Browser.close', timeout=5)
    except Exception:                                        # noqa: BLE001
        pass
    return 0 if ok_n == len(RESULTS) else 1


if __name__ == '__main__':
    sys.exit(main())
