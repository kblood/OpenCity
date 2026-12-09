"""R7 top-down diagram: today's downtown (from the generator) next to the proposed real-scale blocks, all at one scale."""
import json
import sys
from PIL import Image, ImageDraw, ImageFont

data = json.load(open(sys.argv[1]))
out = sys.argv[2]

PX = 2.4            # pixels per metre
WIN = 270           # metres per panel side
P = int(WIN * PX)   # panel size in pixels
M = 28              # margin
HEAD = 64
COLS, ROWS = 2, 2
W = M + COLS * (P + M)
H = M + ROWS * (P + HEAD + M) + 70

ASPHALT = (74, 78, 82)
SIDEWALK = (196, 190, 178)
LOT = (222, 216, 200)
GRASS = (150, 172, 120)
MARK = (235, 210, 120)
LANE = (240, 240, 235)
LOW = (180, 150, 120)
MID = (150, 130, 150)
TOWER = (90, 110, 140)
ENTER = (214, 72, 58)
POOL = (90, 170, 205)
PARK = (200, 200, 196)

font = ImageFont.truetype('C:/Windows/Fonts/arial.ttf', 17)
small = ImageFont.truetype('C:/Windows/Fonts/arial.ttf', 13)
bold = ImageFont.truetype('C:/Windows/Fonts/arialbd.ttf', 19)

img = Image.new('RGB', (W, H), (250, 249, 246))
d = ImageDraw.Draw(img)


class Panel:
    def __init__(self, col, row, title, sub, cx=0.0, cz=0.0):
        self.ox = M + col * (P + M)
        self.oy = M + row * (P + HEAD + M) + HEAD
        self.cx, self.cz = cx, cz
        d.text((self.ox, self.oy - HEAD + 4), title, font=bold, fill=(30, 30, 30))
        d.text((self.ox, self.oy - HEAD + 30), sub, font=small, fill=(70, 70, 70))
        self.clip = Image.new('RGB', (P, P), ASPHALT)
        self.d = ImageDraw.Draw(self.clip)

    def px(self, x, z):
        return ((x - self.cx + WIN / 2) * PX, (z - self.cz + WIN / 2) * PX)

    def rect(self, x0, z0, x1, z1, fill, outline=None):
        a, b = self.px(x0, z0), self.px(x1, z1)
        self.d.rectangle([min(a[0], b[0]), min(a[1], b[1]), max(a[0], b[0]), max(a[1], b[1])], fill=fill, outline=outline)

    def centred(self, x, z, w, dd, fill, outline=None):
        self.rect(x - w / 2, z - dd / 2, x + w / 2, z + dd / 2, fill, outline)

    def line(self, x0, z0, x1, z1, fill, width=1):
        self.d.line([self.px(x0, z0), self.px(x1, z1)], fill=fill, width=width)

    def done(self):
        img.paste(self.clip, (self.ox, self.oy))
        d.rectangle([self.ox - 1, self.oy - 1, self.ox + P, self.oy + P], outline=(40, 40, 40))


def shade(h):
    return TOWER if h >= 30 else MID if h >= 14 else LOW


# A: today's downtown, straight from generateCity({ expanded: true }).
a = Panel(0, 0, 'A  Today: legacy downtown (generator output)',
          '48 m pitch, 12 m road, 36 m islands, 13.5 m buildings (p50). Right-of-way 58% of the ground, ~434 junctions/km².')
for b in data['blocks']:
    isl = b['island']
    a.centred(b['x'], b['z'], isl, isl, SIDEWALK)
    inner = isl - 2 * b['sw']
    a.centred(b['x'], b['z'], inner, inner, PARK if b['plaza'] else (GRASS if b['d'] in ('suburbs', 'park') else LOT))
    for bd in b['buildings']:
        a.centred(bd['x'], bd['z'], bd['w'], bd['d'], shade(bd['h']), (60, 60, 60))
for s in data['sites']:
    a.rect(s['min'][0], s['min'][1], s['max'][0], s['max'][1], None, ENTER)
for k in range(-6, 7):
    c = k * 48
    a.line(c, -WIN, c, WIN, MARK)
    a.line(-WIN, c, WIN, c, MARK)
a.done()

# B: proposed downtown. 18.9 m downtown streets, 90 x 120 m blocks, 2 x 4 lots of 30 x 45 m, towers on paired lots.
b = Panel(1, 0, 'B  Proposed: real-scale downtown (CITY_SCALE.real)',
          '90 x 120 m blocks, 18.9 m streets (2 x 3.35 m lanes, parking, 3.7 m walks). ROW 29%, ~66 junctions/km².')
ROW = 18.9
px_, pz_ = 90 + ROW, 120 + ROW
b.cx, b.cz = px_ / 2, pz_ / 2
for i in range(-2, 4):
    for j in range(-2, 3):
        x0, z0 = i * px_ + ROW / 2, j * pz_ + ROW / 2
        b.rect(x0 - 3.7, z0 - 3.7, x0 + 90 + 3.7, z0 + 120 + 3.7, SIDEWALK)
        b.rect(x0, z0, x0 + 90, z0 + 120, LOT)
        seed = (i * 7 + j * 13) % 5
        for r in range(2):
            for c in range(4):
                lx, lz = x0 + r * 45, z0 + c * 30
                tower = (c in (0, 1) and r == seed % 2) and seed != 3
                if tower and c == 1:
                    continue
                if tower:
                    b.rect(lx + 2, lz + 2, lx + 43, lz + 58, TOWER, (40, 40, 40))       # 41 x 56 m = 2,300 m² floor plate
                else:
                    h = MID if (r + c + seed) % 3 else LOW
                    b.rect(lx + 1, lz + 1, lx + 44, lz + 29, h, (60, 60, 60))
                if (r + c + seed) % 7 == 0:                                         # an enterable ground-floor unit
                    fx = lx + 1 if r == 0 else lx + 44
                    b.rect(fx - 1.2, lz + 6, fx + 1.2, lz + 22, ENTER)
    for k in range(-3, 5):
        x = k * px_
        b.line(x, -WIN, x, WIN, MARK)
for k in range(-3, 4):
    z = k * pz_
    b.line(-WIN, z, WIN, z, MARK)
b.done()

# C: proposed suburb. 14.8 m local streets, 75 x 230 m blocks, 21 x 37.5 m lots, 14 x 15 m houses, pools.
c = Panel(0, 1, 'C  Proposed: suburb (Alderbank)',
          '75 x 230 m blocks, 14.8 m local streets, 21 x 37.5 m lots (790 m²), 210 m² houses. ROW 22%, ~45 junctions/km².')
ROW = 14.8
px_, pz_ = 75 + ROW, 230 + ROW
c.cx, c.cz = 0, 0
for i in range(-3, 4):
    for j in range(-1, 2):
        x0, z0 = i * px_ + ROW / 2, j * pz_ + ROW / 2 - pz_ / 2
        c.rect(x0 - 1.5, z0 - 1.5, x0 + 75 + 1.5, z0 + 230 + 1.5, SIDEWALK)
        c.rect(x0, z0, x0 + 75, z0 + 230, GRASS)
        lots = int(230 // 21)
        for r in range(2):
            for k in range(lots):
                lz = z0 + 4 + k * 21
                front = x0 if r == 0 else x0 + 75
                face = 1 if r == 0 else -1
                hx = front + face * (7.5 + 7.5)
                c.d.rectangle([*c.px(min(front, front + face * 37.5), lz), *c.px(max(front, front + face * 37.5), lz + 21)],
                              outline=(130, 150, 105))
                c.centred(hx, lz + 10.5, 15, 14, LOW, (70, 60, 50))
                c.rect(front, lz + 14.5, front + face * 8, lz + 19.5, (205, 200, 190))
                if (k + r + i) % 3 == 0:
                    c.centred(hx + face * 13, lz + 10.5, 4, 8, POOL)
for k in range(-4, 5):
    c.line(k * px_, -WIN, k * px_, WIN, LANE)
c.done()

# D: proposed arterial corridor. 30.3 m arterial, strip centre with a supermarket, inline shops, gas station, fast food.
dd = Panel(1, 1, 'D  Proposed: arterial strip corridor',
           '30.3 m arterial (2+2 lanes, median), 120 m frontage: 4,000 m² supermarket, 7.5 m shop bays, 50 x 45 m gas lot.')
dd.cx, dd.cz = 0, 0
AZ = 105                          # arterial centre line (z)
dd.rect(-WIN, -WIN, WIN, AZ - 15.15, LOT)
dd.rect(-WIN, AZ - 15.15, WIN, AZ - 12.15, SIDEWALK)
dd.rect(-WIN, AZ + 12.15, WIN, AZ + 15.15, SIDEWALK)
dd.rect(-WIN, AZ + 15.15, WIN, WIN, GRASS)
dd.rect(-WIN, AZ - 2.45, WIN, AZ + 2.45, GRASS)  # median
for z in (AZ - 7.0, AZ + 7.0):
    for x in range(-140, 140, 12):
        dd.line(x, z, x + 3, z, LANE)
# Parking field: double-loaded modules of 18.3 m (2 x 5.5 m stalls + 7.3 m aisle), stalls 2.7 m wide.
for m in range(3):
    z0 = AZ - 21 - (m + 1) * 18.3
    dd.rect(-128, z0, 10, z0 + 18.3, (150, 150, 150))
    x = -128.0
    while x <= 10:
        dd.line(x, z0, x, z0 + 5.5, LANE)
        dd.line(x, z0 + 12.8, x, z0 + 18.3, LANE)
        x += 2.7
# Supermarket 64 x 62 m and inline shops 7.5 x 21 m along the back of the field.
back = AZ - 21 - 3 * 18.3 - 4
dd.rect(-128, back - 62, -64, back, MID, (40, 40, 40))
dd.rect(-96 - 3, back - 2, -96 + 3, back + 0.5, ENTER)
for k in range(9):
    x0 = -62 + k * 7.5
    dd.rect(x0, back - 21, x0 + 7.4, back, LOW, (60, 60, 60))
    if k in (2, 6):
        dd.rect(x0 + 2.5, back - 1.5, x0 + 5, back + 0.5, ENTER)
front = AZ - 15.15
# Fast-food pad 40 x 55 m with a 280 m2 building and a drive-through lane.
dd.rect(20, front - 55, 60, front - 2, (140, 140, 140))
dd.centred(40, front - 34, 20, 14, LOW, (40, 40, 40))
dd.rect(39, front - 27.5, 41, front - 26.5, ENTER)
# Gas station 50 x 45 m: canopy over the pump islands near the road, an 18 x 15.5 m store at the back.
gx = 97
dd.rect(gx - 25, front - 45, gx + 25, front - 2, (120, 120, 120))
dd.centred(gx, front - 14, 30, 14, (225, 225, 220), (60, 60, 60))
dd.centred(gx, front - 36, 18, 15.5, LOW, (40, 40, 40))
dd.rect(gx - 2, front - 28.75, gx + 2, front - 27.75, ENTER)
dd.done()

# Legend and scale bar.
y = H - 60
x = M
for name, colour in (('Low-rise', LOW), ('Mid-rise', MID), ('Tower (30 m+)', TOWER), ('Enterable', ENTER),
                     ('Sidewalk', SIDEWALK), ('Yard / park', GRASS)):
    d.rectangle([x, y, x + 18, y + 18], fill=colour, outline=(40, 40, 40))
    d.text((x + 24, y), name, font=font, fill=(30, 30, 30))
    x += 168
d.rectangle([x + 10, y + 6, x + 10 + 50 * PX, y + 12], fill=(30, 30, 30))
d.text((x + 10, y + 16), '50 m, one scale', font=small, fill=(30, 30, 30))
d.rectangle([x + 10, y - 16, x + 10 + 4.8 * PX, y - 16 + 1.9 * PX], fill=(200, 40, 40))
d.text((x + 26, y - 20), 'car 4.8 m', font=small, fill=(30, 30, 30))
img.save(out, optimize=True)
print(out, img.size)
