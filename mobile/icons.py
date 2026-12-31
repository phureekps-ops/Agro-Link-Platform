"""สร้างรูปแอปและภาพเปิดแอปทุกขนาดจาก art/ (ใช้เมื่อเปลี่ยนโลโก้): python3 icons.py · ต้องมี Pillow"""
import glob
from PIL import Image, ImageDraw
ic = Image.open('art/icon.png').convert('RGB'); fg = Image.open('art/foreground.png').convert('RGBA'); sp = Image.open('art/splash.png').convert('RGB')
R = Image.LANCZOS
def mask(n, circle):
    k = 4; m = Image.new('L', (n * k, n * k), 0); d = ImageDraw.Draw(m)
    d.ellipse((0, 0, n * k - 1, n * k - 1), fill=255) if circle else d.rounded_rectangle((0, 0, n * k - 1, n * k - 1), radius=int(n * k * .2), fill=255)
    return m.resize((n, n), R)
for f in glob.glob('android/app/src/main/res/mipmap-*/*.png'):
    n = Image.open(f).size[0]
    if f.endswith('foreground.png'): fg.resize((n, n), R).save(f, optimize=True); continue
    i = ic.resize((n, n), R).convert('RGBA'); i.putalpha(mask(n, f.endswith('round.png'))); i.save(f, optimize=True)
for f in glob.glob('android/app/src/main/res/drawable*/splash.png'):
    w, h = Image.open(f).size; n = max(w, h); s = sp.resize((n, n), R); s.crop(((n - w) // 2, (n - h) // 2, (n - w) // 2 + w, (n - h) // 2 + h)).save(f, optimize=True)
A = 'ios/App/App/Assets.xcassets/'
ic.resize((1024, 1024), R).save(A + 'AppIcon.appiconset/AppIcon-512@2x.png', optimize=True)
for f in glob.glob(A + 'Splash.imageset/*.png'): sp.save(f, optimize=True)
ic.resize((512, 512), R).save('store/play-icon-512.png', optimize=True)
