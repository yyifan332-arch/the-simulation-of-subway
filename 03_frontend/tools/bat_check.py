#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
bat_check.py —— 检查 / 修复 Windows 批处理文件的换行与编码

【为什么需要它】
cmd.exe 对 .bat 有两个"看不出来、但一定会炸"的硬要求：

  1. **换行必须是 CRLF**。用 LF（Unix 风格）时 cmd 会把行切错位，
     `rem` 注释的残尾会被当成命令执行，报一堆
     `'xxx' is not recognized as an internal or external command`。
     光看代码完全正常，只有真正运行才暴露。
  2. **编码要匹配控制台代码页**。中文 Windows 控制台默认 GBK（代码页 936），
     若文件存成 UTF-8，`echo` 出的中文会变乱码（功能不受影响，但提示读不了）。
     UTF-8 + BOM 也能正常运行，只是中文在 GBK 控制台里仍是乱码。

另外顺带检测一个 cmd 经典坑：
  3. **`::` 注释不能写在 `( )` 语句块内部**。`::` 本质是标签，
     块内出现会报 `The system cannot find the batch label specified`。块内请用 `rem`。

【用法】
    python tools/bat_check.py                     # 检查工作区（只报不改）
    python tools/bat_check.py --fix               # 修复（默认转 CRLF + GBK，并备份原件）
    python tools/bat_check.py --fix --encoding utf8bom
    python tools/bat_check.py --fix --encoding keep    # 只修换行，不动编码
    python tools/bat_check.py path1 path2 ...     # 指定目录/文件
    python tools/bat_check.py --json out.json     # 另存机读报告

【退出码】
    0 = 全部正常（或 --fix 已修复）
    1 = 存在需要处理的问题（只检查模式）
    2 = 用法/环境错误
"""
import argparse
import datetime
import io
import json
import os
import shutil
import sys

TARGET_EXT = ('.bat', '.cmd')

# 跳过的目录（版本库、缓存、产物）
SKIP_DIRS = {'.git', '__pycache__', 'node_modules', 'docs_shots', '.vscode'}


# ============================================================ 探测
def detect(path):
    """返回该 bat 文件的检测记录（不改动文件）"""
    with open(path, 'rb') as f:
        raw = f.read()

    rec = {
        'path': path, 'size': len(raw), 'crlf': 0, 'lf': 0, 'eol': 'none',
        'encoding': 'empty', 'hasNonAscii': False, 'lines': 0,
        'endsWithNewline': False, 'issues': [], 'warnings': [],
    }
    if not raw:
        rec['issues'].append('文件为空')
        return rec

    # ---- 换行 ----
    rec['crlf'] = raw.count(b'\r\n')
    rec['lf'] = raw.count(b'\n')
    lone_lf = rec['lf'] - rec['crlf']
    if rec['crlf'] and lone_lf:
        rec['eol'] = 'mixed'
    elif rec['crlf']:
        rec['eol'] = 'crlf'
    else:
        rec['eol'] = 'lf'
    rec['endsWithNewline'] = raw.endswith(b'\n')

    # ---- 编码 ----
    if raw.startswith(b'\xef\xbb\xbf'):
        rec['encoding'] = 'utf8-bom'
        body = raw[3:]
    else:
        body = raw
        try:
            body.decode('utf-8')
            rec['encoding'] = 'utf-8'
        except UnicodeDecodeError:
            try:
                body.decode('gbk')
                rec['encoding'] = 'gbk'
            except UnicodeDecodeError:
                rec['encoding'] = 'unknown'
    rec['hasNonAscii'] = any(b > 0x7f for b in body)
    if rec['encoding'] in ('utf-8',) and not rec['hasNonAscii']:
        rec['encoding'] = 'ascii'          # 纯 ASCII，编码无歧义

    try:
        text = raw.decode('utf-8-sig' if rec['encoding'] == 'utf8-bom' else
                          ('gbk' if rec['encoding'] == 'gbk' else 'utf-8'),
                          errors='replace')
    except Exception:                                        # noqa: BLE001
        text = raw.decode('latin-1', errors='replace')
    lines = text.replace('\r\n', '\n').split('\n')
    rec['lines'] = len(lines) - 1 if rec['endsWithNewline'] else len(lines)

    # ---- 问题判定 ----
    if rec['eol'] == 'lf':
        rec['issues'].append(
            'LF 换行（cmd.exe 需要 CRLF）—— 会让 rem 注释残尾被当命令执行')
    elif rec['eol'] == 'mixed':
        rec['issues'].append('混合换行（CRLF 与 LF 混用）—— 行为不可预测')

    if rec['hasNonAscii']:
        if rec['encoding'] == 'utf-8':
            rec['warnings'].append(
                'UTF-8 无 BOM 且含中文 —— 在 GBK 控制台里 echo 的中文会乱码'
                '（功能正常，仅提示可读性差）')
        elif rec['encoding'] == 'utf8-bom':
            rec['warnings'].append(
                'UTF-8 + BOM —— 在 GBK 控制台里 echo 的中文会乱码；'
                '若只在意编辑器里好读可保留')
        elif rec['encoding'] == 'unknown':
            rec['issues'].append('编码无法识别（既不是 UTF-8 也不是 GBK）')

    # ---- `::` 注释出现在 ( ) 块内（cmd 经典坑）----
    depth = 0
    rec['colonBlockLines'] = []
    for i, ln in enumerate(lines, 1):
        s = ln.rstrip()
        # 去掉双引号内的内容再数括号，避免误判
        probe, inq = [], False
        for ch in s:
            if ch == '"':
                inq = not inq
                continue
            if not inq:
                probe.append(ch)
        p = ''.join(probe)
        if depth > 0 and s.lstrip().startswith('::'):
            rec['colonBlockLines'].append(i)
            rec['issues'].append(
                '第 %d 行：`::` 注释写在 ( ) 块内 —— cmd 会报找不到批处理标签，请改用 rem' % i)
        depth += p.count('(') - p.count(')')
        if depth < 0:
            depth = 0

    if not rec['endsWithNewline']:
        rec['warnings'].append('文件末尾没有换行符（部分 cmd 版本会漏执行最后一行）')

    return rec


# ============================================================ 修复
def fix(rec, encoding, backup_dir):
    path = rec['path']
    # 用探测到的编码读出文本
    with open(path, 'rb') as f:
        raw = f.read()
    if rec['encoding'] == 'utf8-bom':
        text = raw[3:].decode('utf-8', errors='replace')
    elif rec['encoding'] == 'gbk':
        text = raw.decode('gbk', errors='replace')
    else:
        text = raw.decode('utf-8', errors='replace')

    # 统一 CRLF
    text = text.replace('\r\n', '\n').replace('\r', '\n')
    lines = text.split('\n')

    # 顺带修 `::` 块内注释：改成 rem（语义等价，且 rem 在任何位置都合法）
    fixed_colon = 0
    for ln_no in (rec.get('colonBlockLines') or []):
        idx = ln_no - 1
        if 0 <= idx < len(lines):
            s = lines[idx]
            stripped = s.lstrip()
            indent = s[:len(s) - len(stripped)]
            lines[idx] = indent + 'rem' + stripped[2:]
            fixed_colon += 1

    text = '\r\n'.join(lines)
    if not text.endswith('\r\n'):
        text += '\r\n'

    # 备份原件
    backup_path = None
    if backup_dir:
        os.makedirs(backup_dir, exist_ok=True)
        stamp = datetime.datetime.now().strftime('%Y%m%d_%H%M%S')
        backup_path = os.path.join(backup_dir, '%s.%s.orig' % (os.path.basename(path), stamp))
        shutil.copy2(path, backup_path)

    # 目标编码
    enc = encoding
    if enc == 'keep':
        enc = 'gbk' if rec['encoding'] == 'gbk' else ('utf8bom' if rec['encoding'] == 'utf8-bom' else 'utf-8')
    if enc == 'gbk':
        data = text.encode('gbk', errors='replace')
    elif enc == 'utf8bom':
        data = b'\xef\xbb\xbf' + text.encode('utf-8')
    else:                                                    # utf-8 无 BOM
        data = text.encode('utf-8')

    with open(path, 'wb') as f:
        f.write(data)
    return {'backup': backup_path, 'bytes': len(data), 'encoding': enc,
            'fixedColonComments': fixed_colon}


# ============================================================ 收集文件
def collect(paths):
    out = []
    for p in paths:
        p = os.path.abspath(p)
        if os.path.isfile(p):
            if p.lower().endswith(TARGET_EXT):
                out.append(p)
        elif os.path.isdir(p):
            for root, dirs, files in os.walk(p):
                dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
                for fn in files:
                    if fn.lower().endswith(TARGET_EXT):
                        out.append(os.path.join(root, fn))
    return sorted(set(out))


def safe_rel(path, base):
    """跨盘符时 os.path.relpath 会抛 ValueError，此时退回绝对路径"""
    try:
        return os.path.relpath(path, base)
    except ValueError:
        return path


def main():
    try:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    except Exception:                                        # noqa: BLE001
        pass

    here = os.path.dirname(os.path.abspath(__file__))
    default_root = os.path.abspath(os.path.join(here, '..', '..'))   # 工作区根

    ap = argparse.ArgumentParser(description='检查/修复 Windows 批处理文件的换行与编码')
    ap.add_argument('paths', nargs='*', help='要检查的目录或文件（默认：工作区根）')
    ap.add_argument('--fix', action='store_true', help='实际修改文件（默认只检查）')
    ap.add_argument('--encoding', default='gbk',
                    choices=['gbk', 'utf8bom', 'utf-8', 'keep'],
                    help='修复后的编码：gbk(默认，GBK 控制台中文正常) / utf8bom(编辑器友好) / utf-8 / keep(不动编码)')
    ap.add_argument('--backup-dir', default=None,
                    help='备份目录（默认 <tools>/../_backup/batfix）')
    ap.add_argument('--json', dest='json_out', default='', help='另存机读报告')
    args = ap.parse_args()

    roots = args.paths or [default_root]
    files = collect(roots)
    if not files:
        print('在 %s 下没有找到 .bat / .cmd 文件。' % ', '.join(roots))
        return 0

    backup_dir = args.backup_dir
    if backup_dir is None:
        backup_dir = os.path.abspath(os.path.join(here, '..', '_backup', 'batfix'))

    print('=' * 82)
    print('批处理文件检查  ——  共 %d 个' % len(files))
    print('=' * 82)

    recs = []
    n_issue = n_warn = n_fixed = 0
    for path in files:
        rec = detect(path)
        rel = safe_rel(path, default_root)
        tag = 'OK  ' if not rec['issues'] else 'BAD '
        print('  %s %-44s %5dB  %-9s %s' % (
            tag, rel, rec['size'], rec['eol'].upper(), rec['encoding']))
        for m in rec['issues']:
            print('        [问题] %s' % m)
        for m in rec['warnings']:
            print('        [提示] %s' % m)

        if rec['issues'] and args.fix:
            info = fix(rec, args.encoding, backup_dir)
            after = detect(path)
            ok = not after['issues']
            extra = ('，另修正 %d 处块内 :: 注释' % info['fixedColonComments']
                     if info.get('fixedColonComments') else '')
            print('        -> 已修复：编码=%s  %dB%s  %s' % (
                info['encoding'], info['bytes'], extra,
                '✔ 复检通过' if ok else '✘ 复检仍有问题'))
            if info['backup']:
                print('           备份: %s' % safe_rel(info['backup'], default_root))
            rec['fixed'] = info
            rec['after'] = after
            if ok:
                n_fixed += 1
            else:
                n_issue += 1
        else:
            if rec['issues']:
                n_issue += 1
            if rec['warnings']:
                n_warn += 1
        recs.append(rec)

    print('-' * 82)
    if args.fix:
        print('合计 %d 个：修复 %d，仍有问题 %d，其余正常' % (len(files), n_fixed, n_issue))
    else:
        # 每个文件只归一类（有问题 > 仅提示 > 正常），避免"同时有问题和提示"被重复计数
        n_bad = sum(1 for r in recs if r['issues'])
        n_only_warn = sum(1 for r in recs if not r['issues'] and r['warnings'])
        n_clean = len(recs) - n_bad - n_only_warn
        print('合计 %d 个：有问题 %d，仅提示 %d，正常 %d'
              % (len(files), n_bad, n_only_warn, n_clean))
        if n_bad:
            print('加 --fix 可自动修复（默认转 CRLF + GBK，并备份原件）')

    if args.json_out:
        with io.open(args.json_out, 'w', encoding='utf-8') as f:
            json.dump({'root': default_root, 'total': len(files),
                       'issues': n_issue, 'fixed': n_fixed, 'records': recs},
                      f, ensure_ascii=False, indent=1)
        print('机读报告 -> %s' % args.json_out)

    return 0 if (args.fix or n_issue == 0) else 1


if __name__ == '__main__':
    sys.exit(main())
