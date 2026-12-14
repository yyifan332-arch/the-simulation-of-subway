# -*- coding: utf-8 -*-
"""
contact_sheet.py —— 把逐视图截图拼成一张「总览联系表」（对标上一版前端的 docs_shots/00_overview.png）

上一版用 tools/capture_all_views.py 采完 17 视图后拼一张联系表，一屏即可通览全部页面。
本工具负责这一步：读 docs_shots/ 下 shoot.py 采好的 16 张图，缩略并按网格拼合，
每格加标题条（编号 + 视图名），输出 docs_shots/00_overview.png。

依赖：仅用 Pillow（工作区自带），不引入 ImageMagick 等外部程序。

用法：
    python tools/contact_sheet.py
    python tools/contact_sheet.py --cols 4 --cell 420 --out docs_shots/00_overview.png
"""
import argparse
import io
import os
import sys

try:
    from PIL import Image, ImageDraw, ImageFont
except ImportError:
    print("需要 Pillow：请用工作区自带的 Python 运行本脚本。")
    sys.exit(2)

# 与 shoot.py 的 VIEWS 顺序保持一致。
# 标题用普通阿拉伯数字而非 ⑨⑩…：Pillow 用的系统字体（msyh）没有 9 以上的带圈数字，
# 会渲染成方框；联系表以可读为先。
ORDER = [
    ("00_overview", "1. 仿真总览"),
    ("01_platform", "2. 站台微观回放"),
    ("02_congestion", "3. 拥挤度叠加运行图"),
    ("03_structure", "4. 站台结构与口径"),
    ("04_passenger", "5. 乘客监测"),
    ("05_groups", "6. 乘客分组"),
    ("06_stationanim", "7. 车站上下车动画"),
    ("07_timetable", "8. 列车运行图"),
    ("07b_trainline", "17. 列车与线路导入"),
    ("08_station", "9. 车站与门洞"),
    ("09_scenario", "10. 仿真配置与扰动"),
    ("10_demand", "11. 需求分析"),
    ("11_engine", "12. 引擎与数据"),
    ("12_flow", "13. 客流构成"),
    ("13_conflict", "14. 冲突识别与疏解"),
    ("14_algo", "15. 算法接口与数据集"),
    ("15_report", "16. 报告与导出"),
]


def load_font(size):
    for name in ("msyh.ttc", "msyhbd.ttc", "simhei.ttf", "simsun.ttc", "arial.ttf"):
        p = os.path.join(os.environ.get("WINDIR", r"C:\Windows"), "Fonts", name)
        if os.path.isfile(p):
            try:
                return ImageFont.truetype(p, size)
            except Exception:                                # noqa: BLE001
                pass
    return ImageFont.load_default()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", default="docs_shots")
    ap.add_argument("--out", default="")
    ap.add_argument("--cols", type=int, default=4)
    ap.add_argument("--cell", type=int, default=430, help="每格宽（px），高按 16:10 推算")
    # 注意：shoot.py 的 ① 仿真总览 截图就叫 00_overview.png，所以联系表必须换个名字，
    # 否则会自己覆盖自己。这里默认跳过的是联系表自身。
    ap.add_argument("--skip", default="00_contact_sheet", help="不参与拼图的名字（避免自引用）")
    args = ap.parse_args()

    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:                                        # noqa: BLE001
        pass

    out = args.out or os.path.join(args.dir, "00_contact_sheet.png")
    skip = set(x.strip() for x in args.skip.split(",") if x.strip())

    items = []
    for name, label in ORDER:
        if name in skip:
            continue
        p = os.path.join(args.dir, name + ".png")
        if os.path.isfile(p):
            items.append((p, label))
    if not items:
        print("在 %s 下没找到可拼的截图。先运行 tools/shoot.py。" % args.dir)
        return 1

    cw = args.cell
    ch = int(cw * 10 / 16)                       # 截图是 1680×1050 ≈ 16:10
    bar = 26                                     # 标题条高
    pad = 10
    cols = max(1, args.cols)
    rows = (len(items) + cols - 1) // cols

    W = pad + cols * (cw + pad)
    H = pad + rows * (ch + bar + pad)
    sheet = Image.new("RGB", (W, H), (236, 233, 216))       # 与界面同底色 #ece9d8
    dr = ImageDraw.Draw(sheet)
    font = load_font(15)

    for i, (path, label) in enumerate(items):
        r, c = divmod(i, cols)
        x = pad + c * (cw + pad)
        y = pad + r * (ch + bar + pad)
        # 标题条（深蓝，与标题栏一致）
        dr.rectangle([x, y, x + cw, y + bar], fill=(10, 36, 106))
        dr.text((x + 7, y + 5), label, fill=(255, 255, 255), font=font)
        try:
            im = Image.open(path).convert("RGB")
            im = im.resize((cw, ch), Image.LANCZOS)
            sheet.paste(im, (x, y + bar))
        except Exception as e:                               # noqa: BLE001
            dr.rectangle([x, y + bar, x + cw, y + bar + ch], fill=(255, 255, 255))
            dr.text((x + 8, y + bar + 8), "无法读取：%s" % e, fill=(170, 0, 0), font=font)
        dr.rectangle([x, y, x + cw, y + bar + ch], outline=(172, 168, 153))

    sheet.save(out)
    print("联系表已生成：%s  （%d 视图，%d×%d）" % (out, len(items), W, H))
    return 0


if __name__ == "__main__":
    sys.exit(main())
