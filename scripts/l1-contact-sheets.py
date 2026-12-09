# L1 LOD evidence: contact sheets from scripts/l1-lod-shots.mjs (before / after).
#   python scripts/l1-contact-sheets.py test-results/l1/shots docs/evidence/l1
#   python scripts/l1-contact-sheets.py test-results/l1/shots test-results/l1/blind --blind   (rows A / B in a per-tier random
#   order, no LOD or draw labels; the key goes to blind-key.json next to the sheets, for after the review)
# Per tier: sweep-<tier>.png (rows before / after, columns 25..400 m, each a crop around the car and person, which the camera
# centres, magnified more with distance and labelled with the LOD each was drawn with) and player-<tier>.png (street, walk,
# drive: full frames before / after).
import json, random, sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

shots, out = Path(sys.argv[1]), Path(sys.argv[2])
blind = '--blind' in sys.argv
key = {}
out.mkdir(parents=True, exist_ok=True)
labels = [label for label in ('before', 'after') if (shots / label / 'shots.json').exists()]
rows = {label: json.loads((shots / label / 'shots.json').read_text())['rows'] for label in labels}
try:
    font = ImageFont.truetype('arial.ttf', 18)
    small = ImageFont.truetype('arial.ttf', 15)
except OSError:
    font = small = ImageFont.load_default()
CELL = (420, 262)


def row_for(label, tier, shot):
    return next((r for r in rows[label] if r.get('tier') == tier and r.get('shot') == shot), None)


def centre(im, d):
    # The camera looks at the car and person, so they sit at the centre; the crop narrows with distance (x1 at 100 m).
    w = max(96, round(480 * 25 / d))
    h = round(w * CELL[1] / CELL[0])
    cx, cy = im.width // 2, im.height // 2
    return im.crop((cx - w // 2, cy - h // 2, cx + w // 2, cy + h // 2))


def describe(row):
    if not row:
        return 'missing'
    car = row.get('car')
    person = row.get('person') or {}
    car_text = 'car: none' if car is None else f'car: {"impostor" if car == "impostor" else "LOD" + str(car)}'
    if not person.get('visible'):
        person_text = 'person: none'
    elif person.get('rig'):
        person_text = 'person: rig'
    elif 'impostor' in person:
        person_text = 'person: impostor'
    else:
        person_text = 'person: figure'
    return f'{car_text}  {person_text}  {row["calls"]} draws'


for tier in ('HIGH', 'MEDIUM', 'LOW', 'MINIMAL'):
    order = random.sample(labels, len(labels)) if blind else labels
    names = {label: 'AB'[i] if blind else label for i, label in enumerate(order)}
    key[tier] = names
    distances = sorted({r['distance'] for label in labels for r in rows[label] if r.get('tier') == tier and str(r.get('shot', '')).startswith('sweep-')})
    if not distances:
        continue
    sheet = Image.new('RGB', (110 + CELL[0] * len(distances), 40 + (CELL[1] + 30) * len(labels)), (24, 24, 26))
    draw = ImageDraw.Draw(sheet)
    draw.text((10, 10), f'{tier}: car + person, distance sweep (centre crops, magnified)', fill='white', font=font)
    for j, label in enumerate(order):
        y = 40 + j * (CELL[1] + 30)
        draw.text((10, y + CELL[1] // 2), names[label], fill='white', font=font)
        for i, d in enumerate(distances):
            x = 110 + i * CELL[0]
            row = row_for(label, tier, f'sweep-{d:03d}')
            path = shots / label / tier.lower() / f'sweep-{d:03d}.png'
            if path.exists():
                im = Image.open(path).convert('RGB')
                crop = centre(im, d)
                sheet.paste(crop.resize(CELL, Image.LANCZOS), (x, y))
                draw.text((x + 6, y + 4), f'{d} m  x{CELL[0] / max(96, round(480 * 25 / d)):.1f}', fill='white', font=font, stroke_width=2, stroke_fill='black')
            if not blind:
                draw.text((x + 4, y + CELL[1] + 6), describe(row), fill=(220, 220, 220), font=small)
    sheet.save(out / f'sweep-{tier.lower()}.png')

    player = [s for s in ('street', 'walk', 'drive') if any(row_for(label, tier, s) for label in labels)]
    if player:
        size = (640, 360)
        sheet = Image.new('RGB', (110 + size[0] * len(player), 40 + (size[1] + 30) * len(labels)), (24, 24, 26))
        draw = ImageDraw.Draw(sheet)
        draw.text((10, 10), f'{tier}: as the player (street view, walking with W, driving with W, chase camera)', fill='white', font=font)
        for j, label in enumerate(order):
            y = 40 + j * (size[1] + 30)
            draw.text((10, y + size[1] // 2), names[label], fill='white', font=font)
            for i, shot in enumerate(player):
                x = 110 + i * size[0]
                path = shots / label / tier.lower() / f'{shot}.png'
                if path.exists():
                    sheet.paste(Image.open(path).convert('RGB').resize(size, Image.LANCZOS), (x, y))
                row = row_for(label, tier, shot)
                if row and not blind:
                    draw.text((x + 4, y + size[1] + 6), f'{shot}: {row["calls"]} draws, {row["triangles"] / 1e6:.2f} M triangles',
                              fill=(220, 220, 220), font=small)
        sheet.save(out / f'player-{tier.lower()}.png')

if blind:
    (out / 'blind-key.json').write_text(json.dumps(key, indent=2))

# Switch edges (after only): the same spot photographed on the nearer level and on the further one, and their difference x4.
from PIL import ImageChops
for tier in ('HIGH', 'MEDIUM', 'LOW', 'MINIMAL'):
    edges = [(e, row_for('after', tier, f'edge-{e}-near'), row_for('after', tier, f'edge-{e}-far')) for e in ('lod1', 'lod2', 'impostor')] if 'after' in rows else []
    edges = [item for item in edges if item[1] and item[2]]
    if not edges:
        continue
    sheet = Image.new('RGB', (110 + CELL[0] * 3, 40 + (CELL[1] + 30) * len(edges)), (24, 24, 26))
    draw = ImageDraw.Draw(sheet)
    draw.text((10, 10), f'{tier}: each car switch at its distance, before and after it (same spot), and the difference x4', fill='white', font=font)
    for j, (edge, near, far) in enumerate(edges):
        y = 40 + j * (CELL[1] + 30)
        draw.text((10, y + CELL[1] // 2), f'{edge} {near["distance"]} m', fill='white', font=font)
        a = centre(Image.open(shots / 'after' / tier.lower() / near['file']).convert('RGB'), near['distance'])
        b = centre(Image.open(shots / 'after' / tier.lower() / far['file']).convert('RGB'), far['distance'])
        diff = ImageChops.difference(a, b).point(lambda v: min(255, v * 4))
        for i, (im, text) in enumerate(((a, describe(near)), (b, describe(far)), (diff, 'difference x4'))):
            sheet.paste(im.resize(CELL, Image.LANCZOS), (110 + i * CELL[0], y))
            draw.text((114 + i * CELL[0], y + CELL[1] + 6), ('nearer level', 'further level', 'difference x4')[i] if blind else text,
                      fill=(220, 220, 220), font=small)
    sheet.save(out / f'switch-{tier.lower()}.png')
print('wrote', out)
