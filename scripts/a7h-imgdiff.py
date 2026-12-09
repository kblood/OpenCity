"""A7h: pixel difference between base-* and cand-* screenshots in a directory.  python scripts/a7h-imgdiff.py <dir>"""
import sys, os
from PIL import Image, ImageChops
d = sys.argv[1]
for f in sorted(os.listdir(d)):
    if not (f.startswith('base-') and f.endswith('.png')): continue
    a = Image.open(os.path.join(d, f)).convert('RGB'); b = Image.open(os.path.join(d, f.replace('base-', 'cand-', 1))).convert('RGB')
    diff = ImageChops.difference(a, b); px = a.width * a.height
    big = sum(1 for p in diff.getdata() if max(p) > 8)
    mean = sum(sum(p) / 3 for p in diff.getdata()) / px
    print(f'{f:28} px>8 {100 * big / px:6.2f}%  mean {mean:5.2f}  max {max(max(p) for p in diff.getdata())}')
