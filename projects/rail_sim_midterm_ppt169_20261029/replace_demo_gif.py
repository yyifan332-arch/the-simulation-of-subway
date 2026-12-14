import zipfile, shutil, os, hashlib
from pptx import Presentation

base=r'D:\2026.10.30\projects\rail_sim_midterm_ppt169_20261029'
final=os.path.join(base,'exports','rail_sim_midterm_5min_final.pptx')
backup=os.path.join(base,'exports','rail_sim_midterm_5min_final.backup-20261030.pptx')
tmp=os.path.join(base,'exports','_tmp_text_update.pptx')
newgif=os.path.join(base,'media','p06_frontend_tour_new.gif')
srcgif=os.path.join(base,'media','p06_frontend_tour.gif')

# backups (only once)
if not os.path.exists(backup): shutil.copy2(final, backup)
oldgif_backup=os.path.join(base,'media','p06_frontend_tour.old.gif')
if not os.path.exists(oldgif_backup): shutil.copy2(srcgif, oldgif_backup)

# replace source gif for future builds
shutil.copy2(newgif, srcgif)
print('source gif replaced')

# zip replace image5.gif in the text-updated deck
with zipfile.ZipFile(tmp,'r') as zin, zipfile.ZipFile(final,'w',zipfile.ZIP_DEFLATED) as zout:
    for item in zin.infolist():
        data=zin.read(item.filename)
        if item.filename=='ppt/media/image5.gif':
            with open(newgif,'rb') as f: data=f.read()
        zout.writestr(item,data)
print('final size',os.path.getsize(final)/1024/1024,'MB')

# verify
with zipfile.ZipFile(final) as z:
    print('zip test', z.testzip())
    b=z.read('ppt/media/image5.gif')
    print('gif bytes',len(b),'sha',hashlib.sha256(b).hexdigest()[:16])
    print('new gif sha',hashlib.sha256(open(newgif,'rb').read()).hexdigest()[:16])
    print('media files',[n for n in z.namelist() if n.startswith('ppt/media/')])
prs=Presentation(final)
print('slides',len(prs.slides))
for sh in prs.slides[5].shapes:
    if sh.shape_type==13:
        img=sh.image; print('slide6 picture',img.filename,img.size,img.blob.__sizeof__(),len(img.blob))
print('slide6 text check')
def walk(shapes):
    for sh in shapes:
        if sh.shape_type==6: yield from walk(sh.shapes)
        else: yield sh
for sh in walk(prs.slides[5].shapes):
    if getattr(sh,'has_text_frame',False):
        t=sh.text
        if any(x in t for x in ['23 站','212 列车','5 号站']): print(repr(t))
