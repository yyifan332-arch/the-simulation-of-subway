# -*- coding: utf-8 -*-
"""
edge_verify.py —— 在**真实本地 Edge** 里跑前端全功能端到端检查

它做的事（每一步都是真的在浏览器里点、拖、等）：
  1. 启动本地 Edge（可见窗口 + 独立临时 profile）并接入 CDP
  2. 打开 http://127.0.0.1:5010/ ，等 16 个视图脚本与首屏数据加载完
  3. 逐视图：点击导航 → 断言面板激活 / 内容非空 / 结构标记存在 / DOM 哈希变化 → 截图
  4. 逐视图深链：location = /#view=<key> ，核对 hash 导航是否真的生效
  5. 全界面控件扫描：对每个 [data-act] / 复选框 / 下拉 / 底栏单元，点击前后对比
     「局部 DOM 变化 + 状态栏变化 + 弹窗出现」三选一，判定该控件是否真的起作用
  6. 布局交互：5 条顶层分隔条 + 视图内 .rsplit 拖动，断言尺寸真的变了；再复位
  7. 页面内自检：?selftest=1（布局）与 ?clicktest=1（点击命中），把结论取回 Python
  8. 汇总控制台异常 / 未捕获异常 / 失败请求 / 状态栏「错误 N」

用法：
    python tools/edge_verify.py                 # 全部
    python tools/edge_verify.py --no-headed     # 无头
    python tools/edge_verify.py --port 9222 --keep
"""
import argparse
import io
import json
import os
import re
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import edge_cdp as EC                                            # noqa: E402

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHOT_DIR = os.path.join(BASE, 'docs_shots', 'edge_verify')
REPORT = os.path.join(BASE, 'data', 'edge_verify_report.json')

EDGE = r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'

VIEWS = ['overview', 'platform', 'congestion', 'structure', 'passenger', 'groups',
         'stationanim', 'timetable', 'trainline', 'station', 'scenario', 'demand', 'engine',
         'flow', 'conflict', 'algo', 'report']

# 每视图期望出现的关键 DOM 标记（与 tools/ui_smoke.py 同口径，另加内容关键字）
VIEW_MARK = {
    'overview':    [r'class="kpi', r'ana-title'],
    'platform':    [r'<svg', r'rs-pf-'],
    'congestion':  [r'<svg', r'畅通|较忙|拥挤|超饱和'],
    'structure':   [r'class="tbl', r'门洞'],
    'passenger':   [r'ld-wrap|ld-list|ld-detail'],
    'groups':      [r'ana-|tbl'],
    'stationanim': [r'<svg|pf-wrap'],
    'timetable':   [r'<path', r'计划线'],
    'station':     [r'<svg|tbl'],
    'scenario':    [r'rs-sc-', r'ana-title'],
    'trainline':   [r'rs-tl-', r'导入'],
    'demand':      [r'ana-|tbl'],
    'engine':      [r'能力|artifact|rs-eg-'],
    'flow':        [r'ana-|tbl'],
    'conflict':    [r'C1|C2|冲突'],
    'algo':        [r'rs-al-'],
    'report':      [r'rs-rp-'],
}

JS_STATE = r"""
(function(){
  function q(s){return document.querySelector(s)}
  function txt(s){var e=q(s);return e?e.textContent.trim():null}
  return {
    title: document.title,
    assetV: window.__TF_ASSET_V__ || null,
    boot: !!window.__TF_BOOT__,
    metaCount: (window.RS_VIEW_META?Object.keys(RS_VIEW_META).length:0),
    scriptCount: document.querySelectorAll('script[src*="js/"]').length,
    paneCount: document.querySelectorAll('.mpane').length,
    tabs: document.querySelectorAll('.mdi-tab').length,
    active: (function(){var p=document.querySelector('.mpane.active');return p?p.id.replace(/^view-/,''):null})(),
    splits: document.querySelectorAll('.rsplit').length,
    rgroups: document.querySelectorAll('[data-rs-ready="1"]').length,
    err: txt('#rs-sb-err'),
    state: txt('#rs-sb-state'),
    data: txt('#rs-sb-data'),
    sim: txt('#rs-sb-sim'),
    people: txt('#rs-sb-people'),
    trace: txt('#rs-sb-trace'),
    nav: txt('#rs-sb-nav'),
    clock: txt('#rs-sb-clock'),
    station: (q('#rs-station-sel')||{}).value,
    stationOpts: document.querySelectorAll('#rs-station-sel option').length,
    leftStations: document.querySelectorAll('#rs-left-stations tr').length,
    netCells: document.querySelectorAll('#rs-net-scroll [data-station]').length,
    kpi: (q('#rs-right-kpi')||{}).textContent ? q('#rs-right-kpi').textContent.trim().length : 0,
    logItems: document.querySelectorAll('#rs-right-log > div').length,
    ver: (window.API && API.version) ? 'y' : 'n',
    errStat: (window.API && API.errorStat) ? API.errorStat().total : null
  };
})()
"""

JS_VIEW_PROBE = r"""
(function(key){
  var p = document.querySelector('.mpane.active');
  var want = 'view-' + key;
  var pane = document.getElementById(want);
  var g = document.getElementById('rs-mdi');
  var body = pane ? pane.innerHTML : '';
  var txt = pane ? pane.textContent.replace(/\s+/g,' ').trim() : '';
  var split = pane ? pane.querySelectorAll('.rsplit').length : 0;
  var grp = pane ? pane.querySelectorAll('[data-rs-ready="1"]').length : 0;
  /* 视觉可见性：这是最容易漏掉的一类故障 —— DOM 里明明有内容、.active 也在，
     但面板被其他面板挤到视口之外，用户看到的其实还是上一个视图。 */
  var mr = g.getBoundingClientRect();
  var pr = pane ? pane.getBoundingClientRect() : null;
  var visible = [];
  document.querySelectorAll('.mpane').forEach(function(x){
    if (getComputedStyle(x).display !== 'none') visible.push(x.id);
  });
  var hit = document.elementFromPoint(mr.left + mr.width/2, mr.top + 40);
  var hitPane = hit && hit.closest ? hit.closest('.mpane') : null;
  return {
    activeId: p ? p.id : null,
    paneExists: !!pane,
    isActive: !!(pane && pane.classList.contains('active')),
    visiblePanes: visible,
    nVisiblePanes: visible.length,
    paneTop: pr ? Math.round(pr.top) : null,
    mdiTop: Math.round(mr.top),
    onScreen: pr ? (pr.top < mr.bottom - 20 && pr.bottom > mr.top + 20) : false,
    hitPane: hitPane ? hitPane.id : null,
    visuallyOK: (pr ? (pr.top < mr.bottom - 20 && pr.bottom > mr.top + 20) : false)
                && (hitPane ? hitPane.id === want : false)
                && visible.length === 1,
    hash: location.hash,
    bodyLen: body.length,
    split: split,
    grp: grp,
    loading: pane ? (pane.textContent.indexOf('正在加载') >= 0) : null,
    txt: txt.slice(0, 400),
    domHash: (function(s){var h=5381,i=s.length;while(i){h=((h*33)^s.charCodeAt(--i))>>>0}return h})(body)
  };
})('%s')
"""

JS_STRIP = r"""
(function(){
  var o = {panes:{}, splits:[], rgs:[], acts:[], checks:[], menus:[], modals:0,
           boardIn: null, boardOut: null, hrefs:[], svgs:0, svgEmpty:0,
           status:{}, selChanged:null, netSel:null, sidebar:{}};
  for (var i=0;i<document.styleSheets.length;i++){
    try{ var rs=document.styleSheets[i].cssRules;
      for(var j=0;j<rs.length;j++){ var st=rs[j].selectorText;
        if(st && /\.menu:hover\s+\.dropdown/.test(st)) o.hoverRule = true;
        if(st && (st==='.rsplit'||st.indexOf('.rsplit')===0)) o.splitRule = (o.splitRule||0)+1;
      }
    }catch(e){}
  }
  document.querySelectorAll('.mpane').forEach(function(p){
    var k = p.id.replace(/^view-/,'');
    var t = p.textContent.replace(/\s+/g,' ').trim();
    var h = 5381; for (var i=t.length;i;) h=((h*33)^t.charCodeAt(--i))>>>0;
    o.panes[k] = {len: p.innerHTML.length, txtLen: t.length, hash: h,
                  head: t.slice(0,80), active: p.classList.contains('active')};
  });
  document.querySelectorAll('.rsplit').forEach(function(s){ o.splits.push(s.style.cssText||''); });
  document.querySelectorAll('[data-rs-ready="1"]').forEach(function(s){ o.rgs.push(s.getAttribute('data-rgroup')); });
  document.querySelectorAll('[data-act]').forEach(function(a){
    o.acts.push({act:a.getAttribute('data-act'), kind:a.getAttribute('data-kind')||null,
                 tag:a.tagName, vis: a.offsetParent!==null});
  });
  document.querySelectorAll('#rs-chk-left, #rs-chk-right, #rs-chk-net').forEach(function(c){
    o.checks.push({id:c.id||null, checked:c.checked});
  });
  document.querySelectorAll('.menu').forEach(function(m){
    var dd = m.querySelector('.dropdown');
    var st = dd ? getComputedStyle(dd) : null;
    o.menus.push({menu:m.getAttribute('data-menu'), hasDropdown: !!dd,
                  itemCount: dd?dd.querySelectorAll('a,[data-act]').length:0,
                  hidden: st ? (st.visibility==='hidden'||st.opacity==='0'||st.display==='none') : null,
                  clip: st ? st.clipPath||st.clip||null : null});
  });
  o.modals = document.querySelectorAll('#rs-modal-mask.on, #rs-modal-mask.show, #rs-modal-mask[style*="block"], .modal-mask.on').length;
  o.modalHTML = (document.getElementById('rs-modal')||{}).innerHTML || '';
  o.boardIn = document.getElementById('rs-workspace') ? getComputedStyle(document.getElementById('rs-workspace')).display : null;
  o.boardOut = document.getElementById('rs-board') ? getComputedStyle(document.getElementById('rs-board')).display : null;
  document.querySelectorAll('#rs-mdi a[href], #rs-mdi a').forEach(function(a){ o.hrefs.push(a.getAttribute('href')||a.textContent.trim().slice(0,20)); });
  var sv = document.querySelectorAll('#rs-mdi svg');
  o.svgs = sv.length;
  for (var i=0;i<sv.length;i++){ if (sv[i].children.length===0 && sv[i].querySelectorAll('*').length===0) o.svgEmpty++; }
  ['rs-sb-state','rs-sb-data','rs-sb-sim','rs-sb-people','rs-sb-trace','rs-sb-nav','rs-sb-err','rs-sb-msg']
    .forEach(function(id){ var e=document.getElementById(id); o.status[id]= e?e.textContent.trim():null; });
  o.logBadge = (document.getElementById('rs-right-logbadge')||{}).textContent||null;
  o.logFirst = (function(){var e=document.querySelector('#rs-right-log > div');return e?e.textContent.trim().slice(0,120):null})();
  o.leftHidden = document.getElementById('rs-left').classList.contains('hidden');
  o.rightHidden = document.getElementById('rs-right').classList.contains('hidden');
  o.netHidden = document.getElementById('rs-netbar').classList.contains('hidden');
  o.centerW = document.getElementById('rs-center').offsetWidth;
  o.leftW = document.getElementById('rs-left').offsetWidth;
  o.rightW = document.getElementById('rs-right').offsetWidth;
  o.netH = document.getElementById('rs-netbar').offsetHeight;
  o.counts = {splits:o.splits.length, rgs:o.rgs.length, acts:o.acts.length,
              modals:o.modals, svgs:o.svgs, svgEmpty:o.svgEmpty};
  delete o.modalHTML;
  return o;
})()
"""


def log(msg):
    print(msg, flush=True)


def shot(cdp, name, note=''):
    """页面全窗口截图（CDP 直接拿 PNG，不依赖第三方库）"""
    try:
        r = cdp.call('Page.captureScreenshot', {'format': 'png', 'captureBeyondViewport': False},
                     timeout=40)
        import base64
        data = base64.b64decode(r['data'])
        p = os.path.join(SHOT_DIR, name + '.png')
        with open(p, 'wb') as f:
            f.write(data)
        log('        截图 %s.png (%.0f KB) %s' % (name, len(data) / 1024.0, note))
        return p
    except Exception as e:                                      # noqa: BLE001
        log('        截图 %s 失败：%s' % (name, e))
        return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, default=9222)
    ap.add_argument('--base', default='http://127.0.0.1:5010')
    ap.add_argument('--no-headed', action='store_true')
    ap.add_argument('--keep', action='store_true', help='结束后保留浏览器')
    ap.add_argument('--only', default='', help='只跑指定视图，逗号分隔')
    args = ap.parse_args()

    try:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    except Exception:
        pass

    os.makedirs(SHOT_DIR, exist_ok=True)
    # 每次用**全新 profile 目录**：上一次被强杀留下的 profile 会让 Edge 反复崩溃重启
    # （表现为 msedge 进程每几秒换一批 PID、DevTools 端口永远不监听）。
    import shutil
    profile = os.path.join(os.environ.get('TEMP', BASE), 'rs_edge_profile_%d' % int(time.time()))
    if os.path.isdir(profile):
        shutil.rmtree(profile, ignore_errors=True)
    os.makedirs(profile, exist_ok=True)
    report = {'base': args.base, 'edge': EDGE, 'startedAt': time.strftime('%Y-%m-%d %H:%M:%S'),
              'steps': [], 'views': [], 'deeplink': [], 'controls': [], 'layout': {},
              'selftest': None, 'clicktest': None, 'consoleErr': [], 'exceptions': [],
              'netFail': [], 'problems': []}

    def step(name, ok, detail=''):
        report['steps'].append({'name': name, 'ok': bool(ok), 'detail': str(detail)})
        log('  [%s] %s %s' % ('OK ' if ok else 'FAIL', name, ('— ' + str(detail)) if detail else ''))
        if not ok:
            report['problems'].append('%s：%s' % (name, detail))

    log('=' * 78)
    log('本地 Edge 端到端功能验证  ->  %s' % args.base)
    log('=' * 78)

    # ---------------------------------------------------------- 启动浏览器
    log('\n① 启动本地 Edge 并接入 DevTools …')
    ver = EC.launch_edge(EDGE, args.port, profile, 'about:blank',
                         headed=not args.no_headed)
    log('  浏览器：%s' % ver.get('Browser'))
    log('  DevTools: %s' % ver.get('webSocketDebuggerUrl'))

    # 找到 about:blank 标签页
    import urllib.request
    with urllib.request.urlopen('http://127.0.0.1:%d/json/list' % args.port, timeout=10) as r:
        tabs = json.loads(r.read().decode('utf-8'))
    page = None
    for t in tabs:
        if t.get('type') == 'page':
            page = t
            break
    if not page:
        raise SystemExit('没有可用的 page 标签页')
    log('  标签页：%s' % page.get('url'))

    # 断线自愈包装：Edge 偶尔会在长会话中途关掉 CDP 的 WebSocket，重连即可继续
    cdp = EC.ReconnectingCDP(page['webSocketDebuggerUrl'], timeout=40)
    cdp.call('Emulation.setDeviceMetricsOverride',
             {'width': 1680, 'height': 1050, 'deviceScaleFactor': 1, 'mobile': False})

    def drag(sel, dx, dy, steps=12):
        """用真实鼠标事件拖某个元素（press → 多次 move → release），返回其中心坐标。"""
        box = cdp.eval("""(function(sel){var e=document.querySelector(sel);if(!e)return null;
            var r=e.getBoundingClientRect();
            return {x:Math.round(r.left+r.width/2), y:Math.round(r.top+r.height/2),
                    w:Math.round(r.width), h:Math.round(r.height)}})('%s')""" % sel)
        if not box:
            return None
        cdp.call('Input.dispatchMouseEvent', {'type': 'mousePressed', 'x': box['x'], 'y': box['y'],
                                              'button': 'left', 'clickCount': 1})
        for i in range(1, steps + 1):
            cdp.call('Input.dispatchMouseEvent', {'type': 'mouseMoved',
                                                  'x': box['x'] + dx * i / steps,
                                                  'y': box['y'] + dy * i / steps,
                                                  'button': 'left', 'buttons': 1})
            time.sleep(0.02)
        cdp.call('Input.dispatchMouseEvent', {'type': 'mouseReleased',
                                              'x': box['x'] + dx, 'y': box['y'] + dy,
                                              'button': 'left', 'clickCount': 1})
        cdp.pump(0.6)
        return box

    # ---------------------------------------------------------- 打开首页
    log('\n② 打开前端首页并等首屏就绪 …')
    cdp.call('Page.navigate', {'url': args.base + '/'})
    t0 = time.time()
    state = None
    while time.time() - t0 < 45:
        cdp.pump(1.0)
        try:
            state = cdp.eval(JS_STATE)
        except Exception:
            state = None
        if state and state.get('paneCount', 0) >= 16 and state.get('active'):
            break
    state = cdp.eval(JS_STATE)
    report['boot'] = state
    log('  标题      : %s' % state.get('title'))
    log('  资源版本  : %s   __TF_BOOT__=%s   视图脚本=%d   面板=%d   页签=%d'
        % (state.get('assetV'), state.get('boot'), state.get('scriptCount'),
           state.get('paneCount'), state.get('tabs')))
    log('  首次激活  : %s' % state.get('active'))
    log('  状态栏    : %s | %s' % (state.get('state'), state.get('data')))
    log('              %s' % state.get('sim'))
    log('              %s' % state.get('people'))
    log('              %s | %s' % (state.get('trace'), state.get('clock')))
    log('  数据点    : 下拉站台数=%s 左栏站行=%s 线网格=%s KPI字符=%s 日志行=%s'
        % (state.get('stationOpts'), state.get('leftStations'), state.get('netCells'),
           state.get('kpi'), state.get('logItems')))
    step('页面加载：视图面板就绪（≥16，含新增的 ⑰ 导入）+ 当前分组页签已建',
         state.get('paneCount', 0) >= 16 and state.get('tabs', 0) >= 1,
         'panes=%s tabs（当前分组）=%s' % (state.get('paneCount'), state.get('tabs')))
    step('首屏数据内联 __TF_BOOT__ 生效', bool(state.get('boot')))
    step('状态栏「错误 0」', state.get('err') == '错误 0', state.get('err'))
    step('左栏/右栏/线网数据已渲染',
         (state.get('leftStations') or 0) > 0 and state.get('netCells', 0) > 0 and (state.get('kpi') or 0) > 0,
         '左栏站行=%s 线网=%s KPI=%s' % (state.get('leftStations'), state.get('netCells'), state.get('kpi')))
    step('可调整面板已接管',
         state.get('splits', 0) > 0 and state.get('rgroups', 0) > 0,
         '分隔条=%s 组=%s' % (state.get('splits'), state.get('rgroups')))
    shot(cdp, '00_boot_' + str(state.get('active')), '(首屏)')

    # ------------------------------------------------- ③ 逐视图点击 + 断言
    log('\n③ 逐视图：点击导航 → 渲染断言 → 截图 …')
    keys = [k for k in VIEWS if not args.only or k in args.only.split(',')]
    stripA = cdp.eval(JS_STRIP)
    for k in keys:
        # 真点击 MDI 页签：若该组页签还没显示，先点分组按钮
        clicked = cdp.eval("""(function(key){
            var t = document.querySelector('.mdi-tab[data-view="'+key+'"]');
            if (!t) {
              var grp = null;
              RS_VIEW_GROUPS.forEach(function(g,i){ if (g.views.indexOf(key)>=0) grp=i; });
              var b = document.querySelector('button[data-group="'+grp+'"]');
              if (b) b.click();
              t = document.querySelector('.mdi-tab[data-view="'+key+'"]');
            }
            if (!t) return {clicked:false, reason:'页签不存在'};
            t.click();
            return {clicked:true, text:t.textContent.trim()};
        })('%s')""" % k)
        cdp.pump(0.9)
        # 等视图渲染完（有内容且不是加载中）
        t0 = time.time()
        pr = None
        while time.time() - t0 < 20:
            pr = cdp.eval(JS_VIEW_PROBE % k)
            if pr.get('isActive') and pr.get('bodyLen', 0) > 400 and not pr.get('loading'):
                break
            cdp.pump(0.6)
        pr = cdp.eval(JS_VIEW_PROBE % k)
        body = cdp.eval("""(function(){var p=document.getElementById('view-%s');
            return p?p.innerHTML:''})()""" % k)
        marks = {pat: bool(re.search(pat, body)) for pat in VIEW_MARK[k]}
        rec = {'view': k, 'tab': clicked, 'probe': pr, 'marks': marks,
               'pass': bool(pr.get('isActive') and pr.get('bodyLen', 0) > 400
                            and not pr.get('loading') and pr.get('visuallyOK')
                            and all(marks.values()))}
        report['views'].append(rec)
        nok = sum(1 for v in marks.values() if v)
        log('  %s %-12s 激活=%-5s 屏上=%-5s 可见面板=%d 命中=%s 正文=%7d 字符  分隔条=%-3s 组=%-3s 断言 %d/%d'
            % ('OK  ' if rec['pass'] else 'FAIL', k, pr.get('isActive'), pr.get('onScreen'),
               pr.get('nVisiblePanes'), (pr.get('hitPane') or '-').replace('view-', ''),
               pr.get('bodyLen', 0), pr.get('split'), pr.get('grp'), nok, len(marks)))
        log('        内容摘要：%s' % (pr.get('txt') or '')[:110])
        if not rec['pass']:
            report['problems'].append('视图 %s 渲染/显示不完整：%s' % (k, json.dumps(pr, ensure_ascii=False)[:300]))
        shot(cdp, '%02d_%s' % (len(report['views']), k))

    stripB = cdp.eval(JS_STRIP)
    changed = [k for k in stripB['panes']
               if stripA['panes'].get(k, {}).get('hash') != stripB['panes'][k]['hash']]
    report['dom_changed'] = {'panesChanged': changed, 'panesTotal': len(stripB['panes'])}
    step('所有视图都渲染出过内容（DOM 文本哈希互不相同/或被激活刷新）',
         len([p for p in stripB['panes'].values() if p['txtLen'] > 0]) == len(stripB['panes']),
         '有内容的视图 %d/%d' % (len([p for p in stripB['panes'].values() if p['txtLen'] > 0]),
                                len(stripB['panes'])))

    # ------------------------------------------------------ ④ 深链 hash 导航
    log('\n④ 深链 hash 导航（location = /#view=<key>）…')
    dl_ok = 0
    for k in keys:
        r = cdp.eval("""(function(key){
            location.hash = '#view=' + key;
            return new Promise(function(res){
              setTimeout(function(){
                var p = document.querySelector('.mpane.active');
                res({want:key, got: p?p.id.replace(/^view-/,''):null, hash: location.hash});
              }, 700);
            });
        })('%s')""" % k)
        cdp.pump(0.5)
        r2 = cdp.eval(JS_VIEW_PROBE % k)
        ok = r2.get('activeId') == 'view-' + k and r2.get('bodyLen', 0) > 400 and r2.get('visuallyOK')
        dl_ok += 1 if ok else 0
        report['deeplink'].append({'view': k, 'ok': ok, 'got': r2.get('activeId'),
                                   'visible': r2.get('nVisiblePanes'), 'onScreen': r2.get('onScreen'),
                                   'len': r2.get('bodyLen'), 'hash': r2.get('hash')})
        if not ok:
            log('  FAIL 深链 %s -> %s (len=%s 可见面板=%s)'
                % (k, r2.get('activeId'), r2.get('bodyLen'), r2.get('nVisiblePanes')))
    step('深链 #view=<key> 全部生效', dl_ok == len(keys), '%d/%d' % (dl_ok, len(keys)))
    # 站台深链（README 宣称可用）
    r = cdp.eval("""(function(){ location.hash = '#view=platform&station=12';
        return new Promise(function(res){ setTimeout(function(){
          var p = document.getElementById('view-platform');
          var mr = document.getElementById('rs-mdi').getBoundingClientRect();
          var pr = p ? p.getBoundingClientRect() : null;
          res({hash: location.hash, active: (document.querySelector('.mpane.active')||{}).id,
               station: (document.getElementById('rs-station-sel')||{}).value,
               onScreen: pr ? (pr.top < mr.bottom - 20) : false,
               len: p ? p.innerHTML.length : 0});
        }, 1800); }); })()""")
    cdp.pump(1.2)
    report['deeplink_station'] = r
    step('深链 #view=platform&station=12 生效（含站台联动与可见性）',
         r.get('active') == 'view-platform' and str(r.get('station')) == '12' and r.get('onScreen'),
         json.dumps(r, ensure_ascii=False))
    shot(cdp, '50_deeplink_platform_station12')

    # ------------------------------------------------- ⑤ 控件全扫描（点击）
    log('\n⑤ 全界面控件扫描（逐个真实点击，看界面是否响应）…')
    acts = {}
    for a in stripB['acts']:
        acts[(a['act'], a['kind'])] = a
    # 顺序很关键：layout-all 是"把三栏全部显示"，若三栏本来就都显示，点它当然什么都不变。
    # 先跑 layout-lite（隐藏左右栏）把它变成"有意义"的操作，才能验证它真的会恢复。
    order = [k for k in acts if k[0] == 'layout-lite'] + [k for k in acts if k[0] != 'layout-lite']
    # 旧「回放控制台」的 data-act="play-*" 按钮已随播放器 UI 删除（2026-10-28），
    # 这里保留 skip 项是为了兼容旧页面缓存/外部注入的同类控件：一旦出现也不参与乱点。
    skip = {'run-engine', 'build-engine', 'export-dataset', 'board',
            'play-home', 'play-prev', 'play-toggle', 'play-next', 'play-end', 'play-fold'}
    results = []
    for key in order:
        act, kind = key
        if act in skip:
            results.append({'act': act, 'kind': kind, 'skipped': '重/危险操作，单独验证'})
            continue
        before = cdp.eval(JS_STRIP)
        sel = '[data-act="%s"]%s' % (act, ('[data-kind="%s"]' % kind) if kind else '')
        r = cdp.eval("""(function(sel){
            var el = document.querySelector(sel);
            if (!el) return {found:false};
            var r = el.getBoundingClientRect();
            el.click();
            return {found:true, w:Math.round(r.width), h:Math.round(r.height), top:Math.round(r.top)};
        })('%s')""" % sel)
        cdp.pump(2.4)
        after = cdp.eval(JS_STRIP)
        d_status = {k: (before['status'][k] != after['status'][k]) for k in before['status']}
        d_panes = [k for k in after['panes']
                   if after['panes'][k]['hash'] != before['panes'].get(k, {}).get('hash')]
        d_modal = after['modals'] != before['modals']
        d_board = (after['boardOut'] != before['boardOut']) or (after['boardIn'] != before['boardIn'])
        d_log = after['logBadge'] != before['logBadge'] or after['logFirst'] != before['logFirst']
        d_layout = (after['leftW'] != before['leftW'] or after['rightW'] != before['rightW']
                    or after['netH'] != before['netH'] or after['centerW'] != before['centerW']
                    or after['leftHidden'] != before['leftHidden']
                    or after['rightHidden'] != before['rightHidden']
                    or after['netHidden'] != before['netHidden'])
        changed = (bool([k for k, v in d_status.items() if v]) or bool(d_panes) or d_modal
                   or d_board or d_log or d_layout)
        rec = {'act': act, 'kind': kind, 'found': r.get('found'), 'size': '%sx%s' % (r.get('w'), r.get('h')),
               'changed': changed, 'statusChanged': [k for k, v in d_status.items() if v],
               'panesChanged': d_panes[:4], 'modal': d_modal, 'board': d_board,
               'logChanged': d_log, 'layoutChanged': d_layout}
        results.append(rec)
        what = (('弹窗 ' if d_modal else '') + ('看板 ' if d_board else '')
                + ('日志 ' if d_log else '') + ('布局 ' if d_layout else '')
                + (','.join(rec['statusChanged'])[:50]))
        log('  %s %-26s %-22s 尺寸=%-9s 变化=%-5s %s'
            % ('OK  ' if changed else 'note', act, str(kind), rec['size'], changed, what))
        # 弹窗要关掉，避免影响后续
        if d_modal:
            shot(cdp, '51_modal_' + act)
            cdp.eval("(function(){var m=document.getElementById('rs-modal-mask');"
                     "if(window.RSApp&&RSApp.closeModal) RSApp.closeModal();"
                     "m.className='modal-mask'; return true})()")
            cdp.pump(0.4)
        # 布局类操作后回到总览，保证后续视图元素存在
        if act.startswith('layout') or act.startswith('reset') or act == 'fit':
            cdp.eval("location.hash='#view=overview'")
            cdp.pump(0.7)
    report['controls'] = results
    n_click = len([r for r in results if r.get('found') and r.get('changed')])
    n_found = len([r for r in results if r.get('found')])
    nochange = [r['act'] for r in results if r.get('found') and not r.get('changed')]
    report['controlsNoChange'] = nochange
    log('  控件统计：可点到 %d / 有界面响应 %d' % (n_found, n_click))
    if nochange:
        # 「适配」做的是"把当前视图重新适配到可用尺寸"，布局本来就正确时点它当然不变，
        # 属于**状态相关**的控件，改用"先拖歪再点它"的方式单独验证（见下一步）。
        log('  点了但未观测到界面变化：%s（其中状态相关控件随后单独验证）' % ', '.join(nochange))
    step('除状态相关控件外，所有 [data-act] 控件都有界面响应',
         all(x == 'fit' for x in nochange),
         '可点 %d / 有响应 %d ；无变化：%s' % (n_found, n_click, ','.join(nochange) or '无'))

    # 复选框（左栏 / 右栏 / 网络）
    log('\n  复选框与下拉：')
    for cid, target in (('rs-chk-left', '#rs-left'), ('rs-chk-right', '#rs-right'), ('rs-chk-net', '#rs-netbar')):
        before = cdp.eval("getComputedStyle(document.querySelector('%s')).width" % target)
        cdp.eval("""(function(id,on){var c=document.getElementById(id);c.checked=on;
            c.dispatchEvent(new Event('change',{bubbles:true}));return true})('%s', false)""" % cid)
        cdp.pump(0.6)
        hidden = cdp.eval("document.querySelector('%s').classList.contains('hidden')" % target)
        cdp.eval("""(function(id){var c=document.getElementById(id);c.checked=true;
            c.dispatchEvent(new Event('change',{bubbles:true}));return true})('%s')""" % cid)
        cdp.pump(0.6)
        back = cdp.eval("document.querySelector('%s').classList.contains('hidden')" % target)
        ok = bool(hidden) and not back
        report.setdefault('checkboxes', []).append({'id': cid, 'hid': hidden, 'restored': not back, 'ok': ok})
        log('  %s %-14s 隐藏后 class.hidden=%s 复原=%s' % ('OK  ' if ok else 'FAIL', cid, hidden, not back))
        if not ok:
            report['problems'].append('复选框 %s 未能隐藏/复原 %s' % (cid, target))

    # 站台下拉切换
    log('\n  站台下拉切换（回放数据源）：')
    cur = cdp.eval("document.getElementById('rs-station-sel').value")
    opts = cdp.eval("Array.prototype.map.call(document.querySelectorAll('#rs-station-sel option'),function(o){return o.value})")
    # 必须选**有轨迹导出**的站台（5/12/17），否则回放面板本来就无数据可画
    with_trace = cdp.eval("RSApp.app.traces.map(function(t){return String(t.station)})")
    pick = [o for o in opts if str(o) in with_trace and str(o) != str(cur)]
    other = pick or [o for o in opts if str(o) != str(cur)]
    if other:
        cdp.eval("location.hash='#view=platform'")
        cdp.pump(1.2)
        cdp.eval("""(function(v){var s=document.getElementById('rs-station-sel');s.value=v;
            s.dispatchEvent(new Event('change',{bubbles:true}));return s.value})('%s')""" % other[0])
        cdp.pump(3.0)
        now = cdp.eval("document.getElementById('rs-station-sel').value")
        trace = cdp.eval("document.getElementById('rs-sb-trace').textContent.trim()")
        plen = cdp.eval("(document.getElementById('view-platform')||{}).innerHTML.length||0")
        ok = str(now) == str(other[0])
        report['stationSelect'] = {'from': cur, 'to': now, 'expect': other[0], 'ok': ok,
                                   'statusTrace': trace, 'platformBodyLen': plen,
                                   'stationsWithTrace': with_trace}
        log('  %s 站台 %s -> %s（有轨迹的站台 %s）  回放面板长度=%s'
            % ('OK  ' if ok else 'FAIL', cur, now, with_trace, plen))
        if not ok:
            report['problems'].append('站台下拉切换无效')

    # 线网图点选（站台节点是 SVG <circle>，没有 .click()，需要派发鼠标事件）
    if state.get('netCells'):
        r = cdp.eval("""(function(){
            var c = document.querySelectorAll('#rs-net-scroll circle[data-station]');
            for (var i=0;i<c.length;i++){
              if (c[i].getAttribute('data-station') !== '12') {
                c[i].dispatchEvent(new MouseEvent('click', {bubbles:true, cancelable:true, view:window}));
                return {clicked:c[i].getAttribute('data-station'), n:c.length};
              }
            }
            return {clicked:null, n:c.length};})()""")
        cdp.pump(2.0)
        sel = cdp.eval("document.getElementById('rs-station-sel').value")
        ok = r.get('clicked') is not None and str(sel) == str(r.get('clicked'))
        report['netClick'] = {'clicked': r.get('clicked'), 'select': sel, 'ok': ok, 'nodes': r.get('n')}
        log('  %s 线网图点选站 %s -> 下拉变为 %s（节点数 %s）'
            % ('OK  ' if ok else 'FAIL', r.get('clicked'), sel, r.get('n')))
        if not ok:
            report['problems'].append('线网图点选未联动站台选择')

    # ---- 「⟳ 适配」的控制项验证 ----
    # 它做的是 `resizeAll() + TableFit.scheduleAll()`：
    #   · 让视图按当前尺寸重新适配
    #   · 对"内容比容器宽"的段落挂出横向滚动提示（.ana-hint）
    # 布局本来就正确时点它当然什么都不变（不是缺陷），所以改到**内容一定会过宽**的
    # 视图上验证：实测「⑩ 仿真配置与扰动」在 1100px 中栏下有 6 条"内容宽 … 超出容器 …"提示。
    log('\n  控制项「⟳ 适配」（在内容必定过宽的视图上验证）：')
    cdp.eval("location.hash='#view=scenario'")
    cdp.pump(2.6)
    hint_expr = ("(function(){return Array.prototype.filter.call("
                 "document.querySelectorAll('#view-scenario .ana-hint'),function(h){"
                 "return h.textContent.indexOf('超出容器')>=0}).length})()")
    before_hint = cdp.eval(hint_expr)
    cdp.eval("""(function(){var b=document.querySelector('[data-act="fit"]');
        b.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,view:window}));return true})()""")
    cdp.pump(2.2)
    fit_hint = cdp.eval(hint_expr)
    fit_msg = cdp.eval("document.getElementById('rs-sb-msg').textContent.trim().slice(0,60)")
    sample = cdp.eval("""(function(){var h=document.querySelector('#view-scenario .ana-hint');
        return h ? h.textContent.slice(0,80) : null})()""")
    fit_ok = fit_hint > 0
    report['fit'] = {'hintBefore': before_hint, 'hintAfterFit': fit_hint,
                     'sample': sample, 'msg': fit_msg, 'ok': fit_ok}
    log('  %s 适配：过宽提示点前=%s 点后=%s；样例：%s'
        % ('OK  ' if fit_ok else 'FAIL', before_hint, fit_hint, (sample or '无')[:70]))
    if not fit_ok:
        report['problems'].append('“适配”按钮点击后没有给出过宽提示（TableFit 未生效）')

    # ------------------------------------------------ ⑥ 布局拖动（真实鼠标）
    log('\n⑥ 布局拖动：顶层分隔条 + 视图内 .rsplit（用真实鼠标事件）…')
    cdp.eval("location.hash='#view=platform'")
    cdp.pump(1.5)

    layout = {}
    for name, sel, expr, dx, dy in (
            ('左栏宽度', '#rs-gutter-left', "document.getElementById('rs-left').offsetWidth", 70, 0),
            ('右栏宽度', '#rs-gutter-right', "document.getElementById('rs-right').offsetWidth", -60, 0),
            ('线网图高度', '#rs-gutter-net', "document.getElementById('rs-netbar').offsetHeight", 0, -30),
            ('视图内面板(v)', '#view-platform .rsplit', "document.querySelector('#view-platform .rsplit')?document.querySelector('#view-platform .rsplit').previousElementSibling.offsetHeight:0", 0, 60),
            ('视图内面板(h)', '#view-platform .pf-wrap .rsplit', "document.querySelector('#view-platform .pf-wrap .rsplit')?document.querySelector('#view-platform .pf-wrap .rsplit').previousElementSibling.offsetWidth:0", 60, 0),
    ):
        before = cdp.eval(expr)
        box = drag(sel, dx, dy)
        after = cdp.eval(expr)
        ok = box is not None and before is not None and after is not None and abs(after - before) >= 4
        layout[name] = {'sel': sel, 'before': before, 'after': after, 'drag': [dx, dy], 'ok': ok}
        log('  %s %-14s %-26s %s -> %s (拖 %s,%s)' % ('OK  ' if ok else 'FAIL', name, sel, before, after, dx, dy))
        if not ok:
            report['problems'].append('布局拖动无效：%s (%s->%s)' % (name, before, after))
    report['layout'] = layout
    step('分隔条拖动真实改变面板尺寸',
         all(v['ok'] for v in layout.values()),
         json.dumps({k: [v['before'], v['after']] for k, v in layout.items()}, ensure_ascii=False))

    # 复位是否有效
    lw0 = cdp.eval("document.getElementById('rs-left').offsetWidth")
    cdp.eval("RSApp.dispatch('reset-panels'); RSApp.dispatch('layout-reset')")
    cdp.pump(1.2)
    lw1 = cdp.eval("document.getElementById('rs-left').offsetWidth")
    report['layoutReset'] = {'before': lw0, 'after': lw1}
    log('  %s 面板复位：左栏 %s -> %s' % ('OK  ' if lw0 != lw1 else 'note', lw0, lw1))

    # ---------------------------------------------------- ⑦ 页面内自检
    log('\n⑦ 页面内自检：?selftest=1（布局）与 ?clicktest=1（点击命中）…')
    cdp.call('Page.navigate', {'url': args.base + '/?selftest=1'})
    t0 = time.time()
    st = None
    while time.time() - t0 < 60:
        cdp.pump(1.0)
        try:
            st = cdp.eval("""(function(){var p=document.getElementById('rs-selftest');
                var m=document.getElementById('rs-sb-msg');
                return {has:!!p, msg: m?m.textContent.trim():null,
                        body: p?p.textContent.slice(0,200000):null,
                        err: (document.getElementById('rs-sb-err')||{}).textContent}})()""")
        except Exception:                                        # noqa: BLE001
            st = None
        if st and st.get('has') and st.get('body'):
            break
    report['selftest'] = {'msg': st and st.get('msg'), 'has': bool(st and st.get('has'))}
    if st and st.get('body'):
        try:
            js = json.loads(st['body'])
            report['selftest']['summary'] = js.get('summary')
            bad = [g for g in js.get('groups', []) if not g.get('pass')]
            report['selftest']['fail'] = len(bad)
            report['selftest']['bad'] = bad[:5]
        except Exception as e:                                   # noqa: BLE001
            report['selftest']['parseErr'] = str(e)
    log('  %s' % (st and st.get('msg')))
    step('页面内布局自检 fail=0',
         bool(report['selftest'].get('summary') and report['selftest']['summary'].get('fail') == 0),
         json.dumps(report['selftest'].get('summary'), ensure_ascii=False))
    shot(cdp, '60_selftest_layout')

    cdp.call('Page.navigate', {'url': args.base + '/?clicktest=1'})
    t0 = time.time()
    ct = None
    while time.time() - t0 < 60:
        cdp.pump(1.0)
        try:
            ct = cdp.eval("""(function(){var p=document.getElementById('rs-clicktest');
                var m=document.getElementById('rs-sb-msg');
                return {has:!!p, msg:m?m.textContent.trim():null, body:p?p.textContent:null}})()""")
        except Exception:                                        # noqa: BLE001
            ct = None
        if ct and ct.get('has') and ct.get('body'):
            break
    report['clicktest'] = {'msg': ct and ct.get('msg'), 'has': bool(ct and ct.get('has'))}
    if ct and ct.get('body'):
        try:
            js = json.loads(ct['body'])
            bad = [x for x in (js.get('tabs', []) + js.get('groups', []) + js.get('acts', []))
                   if not x.get('clickOK') or x.get('top') != 'self']
            report['clicktest']['bad'] = bad[:8]
            report['clicktest']['nBad'] = len(bad)
            report['clicktest']['menus'] = js.get('menus')
            report['clicktest']['hoverRule'] = js.get('menuHoverRule')
        except Exception as e:                                   # noqa: BLE001
            report['clicktest']['parseErr'] = str(e)
    log('  %s' % (ct and ct.get('msg')))
    step('页面内点击自检：导航与命中全部 OK',
         ct is not None and 'navFail=0' in (ct.get('msg') or '') and 'blocked=0' in (ct.get('msg') or ''),
         ct and ct.get('msg'))
    shot(cdp, '61_clicktest')

    # ------------------------------------------- ⑧ 菜单 / 看板 / 导出 / 交互
    log('\n⑧ 顶部菜单、看板、导出、算法接口 …')
    cdp.call('Page.navigate', {'url': args.base + '/'})
    cdp.pump(4.0)

    # 菜单：CSS hover 展开（用 CDP 真实鼠标移到菜单上，再判断下拉是否可见）
    menu_res = []
    for mk in ('file', 'view', 'layout', 'help'):
        box = cdp.eval("""(function(k){var m=document.querySelector('.menu[data-menu="'+k+'"]');
            var r=m.getBoundingClientRect();
            return {x:Math.round(r.left+r.width/2), y:Math.round(r.top+r.height/2)}})('%s')""" % mk)
        cdp.call('Input.dispatchMouseEvent', {'type': 'mouseMoved', 'x': box['x'], 'y': box['y']})
        cdp.pump(0.5)
        vis = cdp.eval("""(function(k){var m=document.querySelector('.menu[data-menu="'+k+'"]');
            var d=m.querySelector('.dropdown');if(!d)return null;var st=getComputedStyle(d);
            var r=d.getBoundingClientRect();
            return {vis: st.visibility!=='hidden' && st.opacity!=='0' && st.display!=='none',
                    w:Math.round(r.width), h:Math.round(r.height),
                    items: d.querySelectorAll('a,[data-act]').length}})('%s')""" % mk)
        menu_res.append({'menu': mk, 'hover': vis})
        log('  %s 菜单 %-7s 悬停后下拉：%s' % ('OK  ' if vis and vis.get('vis') and vis.get('h', 0) > 0 else 'FAIL',
                                            mk, json.dumps(vis, ensure_ascii=False)))
        shot(cdp, '62_menu_' + mk)
    report['menus'] = menu_res
    step('顶部 4 个菜单悬停都能展开下拉',
         all(m['hover'] and m['hover'].get('vis') and m['hover'].get('h', 0) > 0 for m in menu_res),
         json.dumps(menu_res, ensure_ascii=False)[:300])

    # 看板
    cdp.eval("""(function(){var b=document.querySelector('[data-act="board"]'); b.click(); return true})()""")
    cdp.pump(1.5)
    bd = cdp.eval("""(function(){var b=document.getElementById('rs-board');
        var st=getComputedStyle(b);var r=b.getBoundingClientRect();
        var w=document.getElementById('rs-workspace');
        return {display:st.display, w:Math.round(r.width), h:Math.round(r.height),
                wsDisplay:getComputedStyle(w).display,
                filled: b.innerHTML.length>200}})()""")
    report['board'] = bd
    log('  %s 看板：%s' % ('OK  ' if bd.get('display') != 'none' and bd.get('filled') else 'FAIL',
                          json.dumps(bd, ensure_ascii=False)))
    shot(cdp, '63_board')
    cdp.eval("""(function(){var b=document.querySelector('[data-act="board"]'); b.click(); return true})()""")
    cdp.pump(1.0)
    bd2 = cdp.eval("getComputedStyle(document.getElementById('rs-board')).display")
    report['board']['after'] = bd2
    step('全屏看板可开可关', bd.get('display') != 'none' and bd.get('filled') and bd2 == 'none',
         'on=%s off=%s' % (bd.get('display'), bd2))

    # 导出（真下载，检查文件）
    log('\n  导出 CSV（真下载，检查落盘文件）：')
    down = os.path.join(os.environ.get('TEMP', BASE), 'rs_edge_dl')
    os.makedirs(down, exist_ok=True)
    for f in os.listdir(down):
        try:
            os.remove(os.path.join(down, f))
        except OSError:
            pass
    cdp.call('Page.setDownloadBehavior', {'behavior': 'allow', 'downloadPath': down})
    exp = []
    for kind in ('timetable', 'stations', 'passengers', 'groups'):
        cdp.eval("""(function(k){
            var a=document.createElement('a');
            a.href='/api/export/'+k+'.csv'; a.download=k+'.csv';
            document.body.appendChild(a); a.click(); a.remove(); return true})('%s')""" % kind)
        cdp.pump(1.6)
    try:
        files = [(f, os.path.getsize(os.path.join(down, f))) for f in os.listdir(down)]
    except OSError:
        files = []
    report['exports'] = files
    # 断言"真的是一份可用的 CSV"，而不是只看文件大小：
    #   passengers.csv 有一百多万字节；timetable.csv 5 万多；stations.csv 几百字节；
    #   groups.csv 更小（引擎分组模式为"按段"时当前存活组数为 0，本身就是一张只有表头的表）。
    csv_info = []
    for f, sz in sorted(files):
        head = ''
        try:
            with io.open(os.path.join(down, f), 'r', encoding='utf-8-sig', errors='replace') as fh:
                head = fh.read(400)
        except OSError:
            pass
        lines = [x for x in head.splitlines() if x.strip()]
        csv_info.append({'file': f, 'bytes': sz, 'head': head.splitlines()[0] if lines else '',
                         'commas': (lines[0].count(',') if lines else 0)})
        log('  %s   %-20s %9.1f KB  首行：%s'
            % ('OK  ' if (sz > 0 and ',' in (lines[0] if lines else '')) else 'FAIL',
               f, sz / 1024.0, (lines[0] if lines else '')[:70]))
    report['exportsInfo'] = csv_info
    n_csv = len([c for c in csv_info if c['bytes'] > 0 and c['commas'] >= 1])
    step('CSV 导出真的落盘且是合法 CSV（4 类）', n_csv >= 4,
         json.dumps([(c['file'], c['bytes']) for c in csv_info], ensure_ascii=False))
    shot(cdp, '64_export')

    # --------------------------------------------- ⑨ 后端写接口（真跑引擎）
    log('\n⑨ 后端计算型接口（真跑 test01 引擎）：')
    import urllib.request

    def post_json(path, payload, timeout=180):
        req = urllib.request.Request(args.base + path,
                                     data=json.dumps(payload).encode('utf-8'),
                                     headers={'Content-Type': 'application/json'})
        t = time.time()
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode('utf-8')), time.time() - t

    def get_json(path, timeout=300):
        t = time.time()
        with urllib.request.urlopen(args.base + path, timeout=timeout) as r:
            return json.loads(r.read().decode('utf-8')), time.time() - t

    api_res = []
    try:
        d, dt = post_json('/api/demand/generate',
                          {'profile': 'early_peak', 'durationSec': 600, 'seed': 7})
        n = (d.get('summary') or {}).get('total') or d.get('count') or (d.get('stats') or {}).get('total')
        api_res.append({'api': 'POST /api/demand/generate', 'ok': d.get('ok'), 'sec': round(dt, 2),
                        'note': '生成人数=%s' % n})
        log('  %s POST /api/demand/generate  ok=%s  %.2fs  人数=%s'
            % ('OK  ' if d.get('ok') else 'FAIL', d.get('ok'), dt, n))
    except Exception as e:                                       # noqa: BLE001
        api_res.append({'api': 'POST /api/demand/generate', 'ok': False, 'err': str(e)})
        log('  FAIL POST /api/demand/generate  %s' % e)
    for name, path, payload in (
            ('POST /api/opt/fitness', '/api/opt/fitness', {'headwaySec': 200}),
            ('POST /api/rl/reset', '/api/rl/reset', {}),
            ('POST /api/rl/step', '/api/rl/step', {'action': 'interrupt_train'}),
    ):
        try:
            d, dt = post_json(path, payload)
            extra = ''
            if 'fitness' in d:
                extra = 'J=%s' % json.dumps(d.get('fitness'), ensure_ascii=False)[:80]
            if 'reward' in d:
                extra = 'reward=%s' % d.get('reward')
            api_res.append({'api': name, 'ok': d.get('ok'), 'sec': round(dt, 2), 'note': extra})
            log('  %s %-24s ok=%s  %.2fs  %s' % ('OK  ' if d.get('ok') else 'FAIL', name, d.get('ok'), dt, extra))
        except Exception as e:                                   # noqa: BLE001
            api_res.append({'api': name, 'ok': False, 'err': str(e)})
            log('  FAIL %-24s %s' % (name, e))
    try:
        d, dt = get_json('/api/conflicts/resolve')
        api_res.append({'api': 'GET /api/conflicts/resolve', 'ok': d.get('ok'), 'sec': round(dt, 2),
                        'note': '冲突=%s' % len(d.get('conflicts') or d.get('items') or [])})
        log('  %s GET  /api/conflicts/resolve ok=%s %.2fs' % ('OK  ' if d.get('ok') else 'FAIL', d.get('ok'), dt))
    except Exception as e:                                       # noqa: BLE001
        api_res.append({'api': 'GET /api/conflicts/resolve', 'ok': False, 'err': str(e)})
    report['apis'] = api_res
    step('计算型接口全部返回 ok:true',
         all(a.get('ok') for a in api_res) and len(api_res) >= 5,
         json.dumps(api_res, ensure_ascii=False)[:400])

    # 键盘快捷键 / 视图内交互（点一站台节点、点表格行）
    log('\n⑩ 视图内交互（表格行选择、SVG 命中）：')
    inter = {}
    cdp.eval("location.hash='#view=passenger'")
    cdp.pump(2.2)
    r = cdp.eval("""(function(){
        var rows = document.querySelectorAll('#view-passenger .ld-list tr, #view-passenger .ld-item, #view-passenger tbody tr');
        if (!rows.length) return {rows:0};
        var before = document.getElementById('rs-mdi').innerHTML.length;
        rows[0].click();
        return {rows:rows.length, before:before};})()""")
    cdp.pump(1.2)
    r2 = cdp.eval("""(function(){var d=document.querySelector('#view-passenger .ld-detail');
        return d?d.innerHTML.length:0})()""")
    inter['passengerRow'] = {'rows': r.get('rows'), 'detailLen': r2}
    log('  %s 乘客列表行点击 -> 详情长度 %s（行数 %s）'
        % ('OK  ' if r2 and r2 > 50 else 'FAIL', r2, r.get('rows')))

    cdp.eval("location.hash='#view=station'")
    cdp.pump(2.5)
    r = cdp.eval("""(function(){
        var t = document.querySelectorAll('#view-station tbody tr, #view-station .tbl tr');
        if (!t.length) return {rows:0};
        t[Math.min(2,t.length-1)].click();
        return {rows:t.length};})()""")
    cdp.pump(1.2)
    inter['stationRow'] = r
    log('  %s 车站视图表格行可点击（行数 %s）' % ('OK  ' if r.get('rows') else 'note', r.get('rows')))

    # 键盘：状态栏/弹窗关闭键
    cdp.eval("RSApp.modal('键盘测试','<div>ESC 关闭测试</div>','<button class=\\'tlb\\' data-close=\\'1\\'>关闭</button>')")
    cdp.pump(0.8)
    m1 = cdp.eval("getComputedStyle(document.getElementById('rs-modal-mask')).display")
    cdp.call('Input.dispatchKeyEvent', {'type': 'keyDown', 'key': 'Escape', 'code': 'Escape', 'windowsVirtualKeyCode': 27})
    cdp.call('Input.dispatchKeyEvent', {'type': 'keyUp', 'key': 'Escape', 'code': 'Escape', 'windowsVirtualKeyCode': 27})
    cdp.pump(0.8)
    m2 = cdp.eval("getComputedStyle(document.getElementById('rs-modal-mask')).display")
    inter['escModal'] = {'open': m1, 'closed': m2}
    log('  %s 弹窗 ESC 关闭：%s -> %s' % ('OK  ' if m1 != m2 else 'FAIL', m1, m2))
    report['interactions'] = inter

    # 窗口尺寸变化后的响应式（改视口再还原）
    cdp.call('Emulation.setDeviceMetricsOverride',
             {'width': 1280, 'height': 800, 'deviceScaleFactor': 1, 'mobile': False})
    cdp.pump(1.5)
    small = cdp.eval("""(function(){return {left:document.getElementById('rs-left').offsetWidth,
        center:document.getElementById('rs-center').offsetWidth,
        overflow: document.documentElement.scrollWidth > window.innerWidth + 2}})()""")
    cdp.call('Emulation.setDeviceMetricsOverride',
             {'width': 1680, 'height': 1050, 'deviceScaleFactor': 1, 'mobile': False})
    cdp.pump(1.2)
    big = cdp.eval("document.getElementById('rs-center').offsetWidth")
    report['responsive'] = {'small': small, 'centerBig': big}
    log('  %s 视口 1280x800 自适应：中栏=%s 横向溢出=%s ；回到 1680 中栏=%s'
        % ('OK  ' if not small.get('overflow') else 'FAIL', small.get('center'), small.get('overflow'), big))
    step('小视口无横向溢出且能自适应', not small.get('overflow'), json.dumps(small, ensure_ascii=False))

    # ------------------------------------------------------- ⑪ 汇总
    log('\n⑪ 汇总控制台与网络 …')
    cdp.pump(0.5)
    errs = [c for c in cdp.console if c.get('type') in ('error', 'log.error')]
    warns = [c for c in cdp.console if c.get('type') in ('warning', 'log.warning')]
    report['consoleErr'] = errs
    report['consoleWarn'] = warns[:20]
    report['exceptions'] = cdp.exceptions
    report['netFail'] = cdp.net_fail
    log('  控制台 error = %d ；warning = %d ；未捕获异常 = %d ；失败请求 = %d'
        % (len(errs), len(warns), len(cdp.exceptions), len(cdp.net_fail)))
    for e in errs[:10]:
        log('    · error: %s' % json.dumps(e, ensure_ascii=False)[:220])
    for e in cdp.exceptions[:10]:
        log('    · 异常 : %s' % json.dumps(e, ensure_ascii=False)[:220])
    step('控制台无 error / 无未捕获异常', not errs and not cdp.exceptions,
         'err=%d exc=%d' % (len(errs), len(cdp.exceptions)))

    fin = cdp.eval(JS_STATE)
    report['final'] = fin
    log('  末态状态栏：%s | %s' % (fin.get('state'), fin.get('err')))
    step('末态「错误 0」且状态栏信息完整',
         fin.get('err') == '错误 0' and fin.get('data', '').startswith('数据：引擎'),
         '%s / %s' % (fin.get('err'), fin.get('data')))
    shot(cdp, '70_final')

    # 收尾
    report['finishedAt'] = time.strftime('%Y-%m-%d %H:%M:%S')
    report['ok'] = len(report['problems']) == 0
    with io.open(REPORT, 'w', encoding='utf-8') as f:
        json.dump(report, f, ensure_ascii=False, indent=1)

    log('\n' + '=' * 78)
    npass = len([s for s in report['steps'] if s['ok']])
    log('步骤 %d 项：通过 %d，失败 %d' % (len(report['steps']), npass, len(report['steps']) - npass))
    nv = len([v for v in report['views'] if v['pass']])
    log('视图 %d 个：通过 %d' % (len(report['views']), nv))
    if report['problems']:
        log('问题清单：')
        for p in report['problems']:
            log('  ✗ %s' % p)
    else:
        log('未发现问题。')
    log('机读报告 -> %s' % REPORT)
    log('截图目录 -> %s' % SHOT_DIR)
    log('=' * 78)

    if not args.keep:
        try:
            cdp.call('Browser.close', timeout=5)
        except Exception:                                        # noqa: BLE001
            pass
    return 0 if not report['problems'] else 1


if __name__ == '__main__':
    sys.exit(main())
