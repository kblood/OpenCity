"""R4-3: compare the spawn shots of two builds (scripts/r43-spawn-shots.mjs) and write a before/after contact sheet per picture.

    python scripts/r43-image-diff.py test-results/r43/shots/before test-results/r43/shots/after docs/evidence/r4-3/shots

For each <world>/<tier>.png it prints the mean absolute difference (0-255) and the share of pixels that differ by more than 8 levels,
and saves <world>-<tier>.jpg: before | after | amplified difference (x8).
"""
import sys
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw

before, after, out = (Path(a) for a in sys.argv[1:4])
out.mkdir(parents=True, exist_ok=True)
rows = []
for path in sorted(before.glob('*/*.png')):
    other = after / path.relative_to(before)
    if not other.exists():
        print('missing in after:', path.relative_to(before))
        continue
    a, b = Image.open(path).convert('RGB'), Image.open(other).convert('RGB')
    diff = ImageChops.difference(a, b)
    data = list(diff.getdata())
    mean = sum(sum(p) / 3 for p in data) / len(data)
    over = sum(1 for p in data if max(p) > 8) / len(data) * 100
    name = f'{path.parent.name}-{path.stem}'
    rows.append((name, mean, over))
    print(f'{name}: mean abs diff {mean:.2f}, {over:.2f}% of pixels differ by more than 8')
    width = 640
    height = round(a.height * width / a.width)
    sheet = Image.new('RGB', (width * 3, height + 20), 'black')
    for index, image in enumerate((a, b, diff.point(lambda v: min(255, v * 8)))):
        sheet.paste(image.resize((width, height)), (index * width, 20))
    draw = ImageDraw.Draw(sheet)
    for index, label in enumerate(('before', 'after', 'difference x8')):
        draw.text((index * width + 6, 4), f'{name} {label}', fill='white')
    sheet.save(out / f'{name}.jpg', quality=90)
