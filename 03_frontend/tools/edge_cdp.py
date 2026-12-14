# -*- coding: utf-8 -*-
"""
edge_cdp.py —— 极简 Chrome DevTools Protocol 客户端（零第三方依赖）

用途：在**真实 Edge 浏览器**里驱动前端做端到端检查（本项目没有装 node/puppeteer）。

只用标准库实现：
  · 最小 WebSocket 客户端（RFC6455 握手 + 掩码帧 + 分片重组）
  · HTTP /json/version 取 webSocketDebuggerUrl
  · 同步 send/recv（带超时），事件与响应分开排队
"""
import base64
import json
import os
import socket
import struct
import time
import urllib.parse
import urllib.request


# --------------------------------------------------------------- WebSocket
class WS(object):
    def __init__(self, url, timeout=30.0):
        # ws://host:port/path
        assert url.startswith('ws://'), url
        rest = url[5:]
        hostport, _, path = rest.partition('/')
        host, _, port = hostport.partition(':')
        self.sock = socket.create_connection((host, int(port or 80)), timeout=timeout)
        self.sock.settimeout(timeout)
        key = base64.b64encode(os.urandom(16)).decode()
        req = (
            'GET /%s HTTP/1.1\r\n'
            'Host: %s\r\n'
            'Upgrade: websocket\r\n'
            'Connection: Upgrade\r\n'
            'Sec-WebSocket-Key: %s\r\n'
            'Sec-WebSocket-Version: 13\r\n'
            '\r\n' % (path, hostport, key)
        )
        self.sock.sendall(req.encode())
        buf = b''
        while b'\r\n\r\n' not in buf:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise IOError('WebSocket 握手失败：连接被关闭')
            buf += chunk
        head, _, self.buf = buf.partition(b'\r\n\r\n')
        if b'101' not in head.split(b'\r\n')[0]:
            raise IOError('WebSocket 握手失败：%s' % head[:200])
        self._frag = b''

    # -- 底层帧 --
    def _recv_exact(self, n):
        while len(self.buf) < n:
            chunk = self.sock.recv(max(4096, n - len(self.buf)))
            if not chunk:
                raise IOError('WebSocket 已关闭')
            self.buf += chunk
        out, self.buf = self.buf[:n], self.buf[n:]
        return out

    def send(self, payload):
        data = payload.encode('utf-8') if isinstance(payload, str) else payload
        n = len(data)
        header = bytearray([0x81])
        if n < 126:
            header.append(0x80 | n)
        elif n < 65536:
            header.append(0x80 | 126)
            header += struct.pack('>H', n)
        else:
            header.append(0x80 | 127)
            header += struct.pack('>Q', n)
        mask = os.urandom(4)
        header += mask
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(data))
        self.sock.sendall(bytes(header) + masked)

    def recv_frame(self):
        b0, b1 = self._recv_exact(2)
        fin = b0 & 0x80
        opcode = b0 & 0x0F
        masked = b1 & 0x80
        ln = b1 & 0x7F
        if ln == 126:
            ln = struct.unpack('>H', self._recv_exact(2))[0]
        elif ln == 127:
            ln = struct.unpack('>Q', self._recv_exact(8))[0]
        mask = self._recv_exact(4) if masked else None
        data = self._recv_exact(ln) if ln else b''
        if mask:
            data = bytes(b ^ mask[i % 4] for i, b in enumerate(data))
        if opcode == 0x8:
            raise IOError('WebSocket 收到关闭帧')
        if opcode == 0x9:                      # ping -> pong
            self.send_raw(0x8A, data)
            return None
        if opcode == 0xA:
            return None
        if opcode in (0x1, 0x2):
            self._frag = data
        elif opcode == 0x0:
            self._frag += data
        if fin and self._frag:
            out, self._frag = self._frag, b''
            return out.decode('utf-8', 'replace')
        return None

    def send_raw(self, opcode, data):
        n = len(data)
        header = bytearray([0x80 | opcode])
        if n < 126:
            header.append(0x80 | n)
        else:
            header.append(0x80 | 126)
            header += struct.pack('>H', n)
        mask = os.urandom(4)
        header += mask
        self.sock.sendall(bytes(header) + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def close(self):
        try:
            self.sock.close()
        except Exception:
            pass


# ------------------------------------------------------------------ CDP
class CDP(object):
    def __init__(self, ws_url, timeout=30.0):
        self.ws = WS(ws_url, timeout=timeout)
        self.id = 0
        self._events = []
        self._pending = {}          # id -> message
        self.console = []
        self.exceptions = []
        self.net_fail = []
        self._timeout = timeout

    def call(self, method, params=None, timeout=None):
        self.id += 1
        mid = self.id
        self.ws.send(json.dumps({'id': mid, 'method': method, 'params': params or {}}))
        deadline = time.time() + (timeout or self._timeout)
        while True:
            if mid in self._pending:
                msg = self._pending.pop(mid)
                if 'error' in msg:
                    raise RuntimeError('%s -> %s' % (method, msg['error']))
                return msg.get('result', {})
            if time.time() > deadline:
                # 必须用 socket 超时异常类型上报，让上层走"重连"分支
                raise socket.timeout('CDP %s 超时（%.0fs）' % (method, timeout or self._timeout))
            self._pump()

    def _pump(self):
        """
        读一帧。

        ★ 这里**不能**用"把 socket 超时调小再 recv"的办法：一帧（比如 200KB 的截图）
        可能读一半就超时，剩下的字节留在内核缓冲区里，下一次读就会从帧中间开始解析
        —— WebSocket 直接失步（这正是之前"CDP 反复断开/超时"的一个来源）。
        改用 select 先探测可读性：要么完整读一帧，要么立刻返回。
        """
        import select
        try:
            r, _w, _x = select.select([self.ws.sock], [], [], 0.5)
        except (OSError, ValueError):
            return
        if not r:
            return
        frame = self.ws.recv_frame()
        if frame is None:
            return
        msg = json.loads(frame)
        if 'id' in msg:
            self._pending[msg['id']] = msg
            return
        m = msg.get('method')
        p = msg.get('params', {})
        if m == 'Runtime.consoleAPICalled':
            args = []
            for a in p.get('args', []):
                v = a.get('value')
                args.append(v if v is not None else (a.get('description') or a.get('type')))
            self.console.append({'type': p.get('type'), 'args': args,
                                 't': p.get('timestamp')})
        elif m == 'Runtime.exceptionThrown':
            d = p.get('exceptionDetails', {})
            self.exceptions.append({
                'text': d.get('text'),
                'desc': (d.get('exception') or {}).get('description'),
                'url': d.get('url'), 'line': d.get('lineNumber'),
            })
        elif m in ('Network.loadingFailed',):
            self.net_fail.append({'url': p.get('requestId'), 'err': p.get('errorText')})
        elif m == 'Log.entryAdded':
            e = p.get('entry', {})
            if e.get('level') in ('error', 'warning'):
                self.console.append({'type': 'log.' + e.get('level', ''),
                                     'args': [e.get('text'), e.get('url')]})
        else:
            self._events.append(msg)

    def pump(self, seconds):
        end = time.time() + seconds
        while time.time() < end:
            try:
                self._pump()
            except socket.timeout:
                pass

    def eval(self, expr, timeout=20.0):
        r = self.call('Runtime.evaluate', {
            'expression': expr, 'returnByValue': True,
            'awaitPromise': True, 'userGesture': True}, timeout=timeout)
        ex = r.get('exceptionDetails')
        if ex:
            raise RuntimeError('JS 异常：%s %s' % (ex.get('text'),
                                                  (ex.get('exception') or {}).get('description')))
        return r.get('result', {}).get('value')


# ------------------------------------------------------------- 启动浏览器
def launch_edge(exe, port, profile, start_url='about:blank', headed=True, size='1680,1050'):
    """
    启动 Edge 并等待 DevTools 端口就绪。

    ★ --remote-allow-origins=* 是必须的：
      新版 Chromium 会校验 WebSocket 握手的 Origin，非白名单来源会在**握手成功后**
      立刻断开（表现为 WinError 10054，看起来像"浏览器崩了"，其实是被拒绝）。
    """
    import subprocess
    args = [
        exe,
        '--remote-debugging-port=%d' % port,
        '--remote-allow-origins=*',
        '--user-data-dir=%s' % profile,
        '--no-first-run', '--no-default-browser-check',
        '--disable-features=msEdgeFirstRunExperience,msImplicitSignin',
        '--disable-sync', '--disable-extensions', '--disable-background-networking',
        '--window-size=%s' % size,
        '--new-window', start_url,
    ]
    if not headed:
        args.insert(1, '--headless=new')
    subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                     creationflags=getattr(subprocess, 'DETACHED_PROCESS', 0))
    return wait_devtools(port)


def wait_devtools(port, timeout=40.0):
    end = time.time() + timeout
    last = None
    while time.time() < end:
        for host in ('127.0.0.1',):
            try:
                with urllib.request.urlopen('http://%s:%d/json/version' % (host, port), timeout=2) as r:
                    return json.loads(r.read().decode('utf-8'))
            except Exception as e:                       # noqa: BLE001
                last = e
        time.sleep(0.4)
    raise IOError('DevTools 端口 %d 未就绪：%s' % (port, last))


def new_tab(port, url):
    req = urllib.request.Request(
        'http://127.0.0.1:%d/json/new?%s' % (port, urllib.parse.quote(url, safe='')),
        method='PUT')
    with urllib.request.urlopen(req, timeout=10) as r:
        return json.loads(r.read().decode('utf-8'))


# ------------------------------------------------- 断线自愈的 CDP 包装
class ReconnectingCDP(object):
    """
    Edge 有可能会在长时间会话中途**单方面关闭** DevTools 的 WebSocket
    （浏览器进程仍然活着，端口也还在监听；实测 2~3 分钟后出现过）。
    直接让脚本崩掉会丢掉整份报告，所以这里做透明重连：
    同一 target 的 webSocketDebuggerUrl 可以重复连接，重连后把各 domain 再 enable 一遍。
    """

    DOMAINS = ('Page', 'Runtime', 'Network', 'Log', 'DOM')

    def __init__(self, ws_url, timeout=40.0):
        self.ws_url = ws_url
        self.timeout = timeout
        self.connects = 0
        self._cdp = None
        self._open()

    def _open(self):
        self._cdp = CDP(self.ws_url, timeout=self.timeout)
        self.connects += 1
        for d in self.DOMAINS:
            try:
                self._cdp.call('%s.enable' % d)
            except Exception:                                    # noqa: BLE001
                pass

    def _retry(self, what, fn):
        last = None
        for attempt in range(6):
            try:
                return fn(self._cdp)
            except (IOError, OSError, TimeoutError) as e:          # 连接层问题 -> 重连
                last = '%s（%s）' % (e, type(e).__name__)
                try:
                    self._open()
                except Exception as e2:                            # noqa: BLE001
                    last = str(e2)
                time.sleep(0.8 + 0.6 * attempt)
        raise IOError('CDP 反复断开（%s）：%s' % (what, last))

    # -- 代理 --
    def call(self, method, params=None, timeout=None):
        return self._retry('call:%s' % method, lambda c: c.call(method, params, timeout))

    def eval(self, expr, timeout=30.0):
        return self._retry('eval:%s' % expr.strip()[:48], lambda c: c.eval(expr, timeout))

    def pump(self, seconds):
        try:
            self._cdp.pump(seconds)
        except (IOError, OSError):
            try:
                self._open()
            except Exception:                                    # noqa: BLE001
                pass

    @property
    def console(self):
        return self._cdp.console

    @property
    def exceptions(self):
        return self._cdp.exceptions

    @property
    def net_fail(self):
        return self._cdp.net_fail
