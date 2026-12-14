from pptx import Presentation
import shutil, os

src=r'D:\2026.10.30\projects\rail_sim_midterm_ppt169_20261029\exports\rail_sim_midterm_5min_final.pptx'
tmp=r'D:\2026.10.30\projects\rail_sim_midterm_ppt169_20261029\exports\_tmp_text_update.pptx'
prs=Presentation(src)

def walk(shapes):
    for sh in shapes:
        if sh.shape_type==6:
            yield from walk(sh.shapes)
        else:
            yield sh

repl={
 '20 站压力与等待分布':'23 站压力与等待分布',
 '112 列车运行图':'212 列车运行图',
 '12 号站 · 777 名乘客':'5 号站 · 393 名乘客',
}
hits={k:0 for k in repl}
for slide in prs.slides:
    for sh in walk(slide.shapes):
        if not getattr(sh,'has_text_frame',False): continue
        for p in sh.text_frame.paragraphs:
            for r in p.runs:
                for k,v in repl.items():
                    if k in r.text:
                        r.text=r.text.replace(k,v); hits[k]+=1
# notes slide 6
slide6=prs.slides[5]
if slide6.has_notes_slide:
    tf=slide6.notes_slide.notes_text_frame
    old=tf.text
    new=old.replace('十二号站','五号站').replace('七百七十七名','三百九十三名')
    if new!=old:
        tf.text=new
        print('notes updated')
prs.save(tmp)
print('hits',hits)
print('saved',tmp,os.path.getsize(tmp))
# verify
prs2=Presentation(tmp)
for idx in [5]:
    print('slide',idx+1)
    for sh in walk(prs2.slides[idx].shapes):
        if getattr(sh,'has_text_frame',False) and sh.text.strip():
            t=sh.text.replace('\n',' | ')
            if any(x in t for x in ['站压力','列车运行图','号站','系统演示','前端实机']):
                print(repr(t[:300]))
    print('notes',repr(prs2.slides[idx].notes_slide.notes_text_frame.text[:400]))
