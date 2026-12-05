from PIL import Image, ImageDraw
import math, os

S = 1024
img = Image.new('RGBA', (S, S), (0, 0, 0, 0))

# diagonal gradient
grad = Image.new('RGB', (S, S))
px = grad.load()
c1 = (99, 102, 241)   # indigo
c2 = (34, 211, 238)   # cyan
c3 = (129, 140, 248)
for y in range(S):
    for x in range(0, S, 1):
        t = (x / S * 0.55 + y / S * 0.45)
        t = max(0.0, min(1.0, t))
        if t < 0.55:
            k = t / 0.55
            r = int(c3[0] + (c1[0] - c3[0]) * k)
            g = int(c3[1] + (c1[1] - c3[1]) * k)
            b = int(c3[2] + (c1[2] - c3[2]) * k)
        else:
            k = (t - 0.55) / 0.45
            r = int(c1[0] + (c2[0] - c1[0]) * k)
            g = int(c1[1] + (c2[1] - c1[1]) * k)
            b = int(c1[2] + (c2[2] - c1[2]) * k)
        px[x, y] = (r, g, b)

mask = Image.new('L', (S, S), 0)
md = ImageDraw.Draw(mask)
md.rounded_rectangle([0, 0, S - 1, S - 1], radius=230, fill=255)
img.paste(grad, (0, 0), mask)

d = ImageDraw.Draw(img, 'RGBA')

# inner glass panel
panel = Image.new('RGBA', (S, S), (0, 0, 0, 0))
pd = ImageDraw.Draw(panel)
pd.rounded_rectangle([150, 190, 874, 834], radius=120, fill=(9, 15, 32, 150), outline=(255, 255, 255, 55), width=6)
img.alpha_composite(panel)

# brackets + slash
W = 46
def line(pts, fill, w=W):
    d.line(pts, fill=fill, width=w, joint='curve')
    for p in (pts[0], pts[-1]):
        d.ellipse([p[0] - w/2, p[1] - w/2, p[0] + w/2, p[1] + w/2], fill=fill)

white = (255, 255, 255, 245)
line([(392, 330), (292, 512), (392, 694)], white)
line([(632, 330), (732, 512), (632, 694)], white)
line([(546, 306), (478, 718)], (255, 255, 255, 200), W - 6)

# lens / spark accent at top-right
cx, cy, r = 800, 236, 62
d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=(255, 255, 255, 235))
d.ellipse([cx - r + 20, cy - r + 20, cx + r - 20, cy + r - 20], fill=(34, 211, 238, 255))
d.ellipse([cx - 22, cy - 22, cx + 22, cy + 22], fill=(255, 255, 255, 255))

img = img.resize((512, 512), Image.LANCZOS)
os.makedirs('assets', exist_ok=True)
img.save('assets/icon.png')
img.save('assets/icon-512.png')
img.save('assets/icon.ico', sizes=[(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (16, 16)])
print('icon written')
