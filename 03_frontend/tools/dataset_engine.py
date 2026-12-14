# -*- coding: utf-8 -*-
"""读出 dataset.json 的 meta.engine（供 run.bat 判定"数据集是谁产的"）。

用法： python tools/dataset_engine.py <dataset.json 路径>
输出： 'composite' / 'yyf' / 'test01' / ''（原样返回 meta.engine；文件不存在或解析失败时输出空行）
  · composite = 双后端合并结果（test01 乘客侧 + yyf 运营侧）
  · yyf       = 只有运营侧（导入时刻表/改间隔等超出 test01 能力的场景）
"""
import io
import json
import sys


def main():
    if len(sys.argv) < 2:
        print('')
        return 0
    try:
        with io.open(sys.argv[1], 'r', encoding='utf-8') as f:
            doc = json.load(f)
    except Exception:
        print('')
        return 0
    meta = doc.get('meta') or {}
    print(meta.get('engine') or '')
    return 0


if __name__ == '__main__':
    sys.exit(main())
