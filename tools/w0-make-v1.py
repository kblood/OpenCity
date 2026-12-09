# W0: derives the full-state macro layout (v1) from the C2-era v0 layout. Run once per change of the generator:
#   python -X utf8 tools/w0-make-v1.py docs/evidence/w0/world-macro.v0.json docs/evidence/w0/world-macro.v1.json
#   node tools/w0-state-map.mjs --png
# After v1 the world-layout editor (GameSystems extensions/world-layout/tools/editor.html) is the authoring tool.
import json, sys
src, dst = sys.argv[1], sys.argv[2]
w = json.load(open(src, encoding='utf8'))

w['version'] = 'w0-macro-1'
w['note'] = ("W0 macro layout of the State of Solvarra: the full state (about GTA 6 community-estimate scale) built section by section. "
  "Metres; x east, z south (three.js), so north is -z. The legacy C2 city keeps its exact coordinates inside legacyCore. "
  "Shapes are macro only: local streets, lots and buildings come from generators. Ellipses are [cx, cz, rx, rz, rotationDeg]. "
  "Clusters are deterministic scatters of small islands.")
w['bounds'] = {'minX': -11952, 'maxX': 4176, 'minZ': -8496, 'maxZ': 3792}
w['views'] = {
  'state': {'bounds': w['bounds'], 'scale': 0.095},
  'metro': {'bounds': {'minX': -3504, 'maxX': 2640, 'minZ': -3120, 'maxZ': 2256}, 'scale': 0.25},
}

# ---- mainland: extend north and west; keep the metro coast exactly ----
old = w['land'][0]['poly']
i_end = old.index([-3504, 1420])
i_start = old.index([2200, -3000])
metro_coast = old[i_start:i_end + 1]
north = [[-11952, -8496], [2800, -8496], [2850, -8200], [2950, -7600], [2900, -7000], [2850, -6400], [2750, -5800],
         [2600, -5000], [2650, -4300], [2400, -3500]]
south_west = [[-4200, 1600], [-5200, 1900], [-6400, 2050], [-7600, 2300], [-8800, 2450], [-10000, 2350], [-11000, 2600], [-11952, 2550]]
w['land'][0]['poly'] = north + metro_coast + south_west

w['land'] += [
  {'id': 'mistral-island', 'kind': 'island', 'ellipse': [3650, -6100, 430, 290, 15]},
  {'id': 'wick-key', 'kind': 'island', 'ellipse': [-600, 2860, 420, 120, 18]},
  {'id': 'corbel-key', 'kind': 'island', 'ellipse': [-2300, 3170, 480, 130, 8]},
  {'id': 'ember-key', 'kind': 'island', 'ellipse': [-4100, 3320, 520, 140, 0]},
  {'id': 'fathom-key', 'kind': 'island', 'ellipse': [-6150, 3260, 950, 300, -4]},
  {'id': 'hundred-holms', 'kind': 'islet', 'cluster': {'center': [-9800, 2950], 'spread': [1900, 520], 'count': 34, 'size': [50, 170], 'seed': 7}},
]

# ---- water ----
for wb in w['water']:
    if wb['id'] == 'atlantic':
        wb['note'] = 'Everything not land. Beach shelf 2-6 m within 150 m of shore, 12-20 m at 1 km, 25-32 m at the map edges.'
    if wb['id'] == 'lantern-sound':
        wb['poly'] = [[-7400, 2300], [-6400, 2050], [-5200, 1900], [-4200, 1600], [-3504, 1420], [-600, 1480]] + wb['poly'][1:-1] + \
                     [[-600, 2750], [-2300, 3050], [-4100, 3200], [-6150, 3150], [-7300, 2950]]
    if wb['id'] == 'brindle-river':
        wb['line'] = [[-6450, -3280], [-5800, -2500], [-5000, -1700], [-4200, -1000], [-3800, -790]] + wb['line']
        wb['widths'] = [30, 32, 34, 36, 38] + wb['widths']
        wb['note'] = 'Drains Lake Orrin south-east through the Sedge edge and the metro to Brindle Bay.'
    if wb['id'] == 'slough-channels':
        wb['lines'] += [
          [[-4200, -1000], [-4600, 0], [-5200, 800], [-5600, 1800]],
          [[-5800, -2500], [-6800, -1500], [-7600, -300], [-8200, 900], [-8600, 2200]],
          [[-7600, -300], [-9000, 200], [-10200, 900], [-11000, 2000]],
          [[-9000, -1500], [-9800, -500], [-10600, 400], [-11500, 1200], [-11952, 1500]],
          [[-6800, -1500], [-6200, -500], [-6600, 700], [-7100, 1900]],
        ]
        wb['name'] = 'Sedge and Drowned Pines channels'

w['water'] += [
  {'id': 'lake-orrin', 'name': 'Lake Orrin', 'kind': 'lake', 'depth': [2, 5], 'ellipse': [-6600, -4300, 1700, 1000, -8],
   'note': 'Large shallow freshwater lake ringed by a levee road; bass boats, airboats on the south marsh.'},
  {'id': 'lake-corran', 'name': 'Lake Corran (reservoir)', 'kind': 'reservoir', 'depth': [6, 38], 'ellipse': [-9350, -6650, 820, 330, 25],
   'note': 'Behind Corran Dam (east end). Deep, cold-looking, cliff jumps.'},
  {'id': 'garrow-harbour', 'name': 'Garrow Harbour', 'kind': 'harbour', 'depth': [6, 12],
   'poly': [[3200, -7550], [2000, -7570], [1250, -7470], [900, -7270], [1200, -7050], [2000, -6990], [3200, -6930]]},
  {'id': 'garrow-river', 'name': 'Garrow River', 'kind': 'river', 'depth': [2, 6],
   'line': [[-8550, -6430], [-7500, -6880], [-6000, -7180], [-4500, -7350], [-3000, -7420], [-1200, -7380], [920, -7270]],
   'widths': [30, 38, 46, 55, 65, 80]},
  {'id': 'orrin-marsh', 'name': 'Orrin south marsh', 'kind': 'marsh', 'depth': [0.2, 0.9],
   'poly': [[-8000, -3600], [-5200, -3500], [-5600, -2900], [-6800, -2750], [-7800, -3000]]},
  {'id': 'sinkhole-springs', 'name': 'Blue Hollow spring', 'kind': 'lake', 'depth': [3, 30], 'ellipse': [-2700, -4700, 110, 80, 0]},
  {'id': 'northgate-lakes', 'name': 'Northgate retention lakes', 'kind': 'lake', 'depth': [2, 4], 'ellipse': [-400, -4300, 260, 110, 15]},
]

# ---- regions ----
w['regions'] += [
  {'id': 'north-coast', 'name': 'North Coast', 'weather': 'coastal', 'police': 'County Sheriff + Fenwick Beach PD'},
  {'id': 'garrow', 'name': 'Port Garrow', 'weather': 'urban', 'police': 'Garrow PD'},
  {'id': 'basin', 'name': 'Orrin Basin', 'weather': 'inland', 'police': 'County Sheriff'},
  {'id': 'sedge', 'name': 'The Great Sedge', 'weather': 'wetland', 'police': 'Park Rangers + County Sheriff'},
  {'id': 'highlands', 'name': 'Thornback Highlands', 'weather': 'highland', 'police': 'County Sheriff + State Patrol'},
]

# ---- sections (build order) ----
w['sections'] = [
  {'id': 'S1', 'name': 'Metro Core (Brindle City)', 'order': 1, 'color': '#d1495b'},
  {'id': 'S2', 'name': 'Bay, port and airport', 'order': 2, 'color': '#ef8a3a'},
  {'id': 'S3', 'name': 'Westlands and Lantern Keys', 'order': 3, 'color': '#e9c46a'},
  {'id': 'S4', 'name': 'Tallow Ridge and Drowned Pines', 'order': 4, 'color': '#a7c957'},
  {'id': 'S5', 'name': 'North Coast', 'order': 5, 'color': '#52b788'},
  {'id': 'S6', 'name': 'Port Garrow (second city)', 'order': 6, 'color': '#2a9d8f'},
  {'id': 'S7', 'name': 'Orrin Basin', 'order': 7, 'color': '#4895ef'},
  {'id': 'S8', 'name': 'The Great Sedge', 'order': 8, 'color': '#5e60ce'},
  {'id': 'S9', 'name': 'Outer Keys', 'order': 9, 'color': '#9d4edd'},
  {'id': 'S10', 'name': 'Thornback Highlands', 'order': 10, 'color': '#b5838d'},
]
phase_to_section = {'W2': 'S1', 'W3': 'S2'}
for d in w['districts']:
    p = d.pop('phase')
    d['section'] = phase_to_section.get(p) or ('S3' if d['id'] in ('larkspur-lakes', 'southshore', 'lantern-keys') else 'S4')

w['districts'] += [
  # S5 North Coast
  {'id': 'northgate', 'name': 'Northgate', 'region': 'north-coast', 'section': 'S5',
   'poly': [[-1500, -5800], [1200, -5800], [1200, -2830], [150, -2850], [-1500, -2850]]},
  {'id': 'fenwick-beach', 'name': 'Fenwick Beach', 'region': 'north-coast', 'section': 'S5',
   'poly': [[1200, -5800], [3000, -5800], [2900, -4800], [2700, -4000], [2400, -3300], [2200, -3000], [2150, -2950], [1900, -2820], [1200, -2830]]},
  {'id': 'ashby-mills', 'name': 'Ashby Mills', 'region': 'north-coast', 'section': 'S5',
   'poly': [[-3504, -5800], [-1500, -5800], [-1500, -2850], [-3504, -3120]]},
  # S6 Port Garrow
  {'id': 'garrow-heights', 'name': 'Garrow Heights', 'region': 'garrow', 'section': 'S6',
   'poly': [[-3000, -8496], [2800, -8496], [2850, -8200], [2950, -7800], [900, -7800], [900, -7480], [-3000, -7480]]},
  {'id': 'navy-yard', 'name': 'Garrow Navy Yard', 'region': 'garrow', 'section': 'S6',
   'poly': [[900, -7800], [2950, -7800], [2950, -7560], [900, -7480]]},
  {'id': 'garrow-downtown', 'name': 'Garrow Downtown', 'region': 'garrow', 'section': 'S6',
   'poly': [[-1200, -7480], [900, -7480], [900, -7280], [1200, -7050], [2000, -6990], [2000, -6300], [-1200, -6300]]},
  {'id': 'casino-pier', 'name': 'Casino Pier', 'region': 'garrow', 'section': 'S6',
   'poly': [[2000, -6990], [3000, -6990], [2900, -6400], [2850, -5800], [2000, -5800]]},
  {'id': 'varsity-hill', 'name': 'Varsity Hill', 'region': 'garrow', 'section': 'S6',
   'poly': [[-3000, -7480], [-1200, -7480], [-1200, -5800], [-3000, -5800]]},
  {'id': 'garrow-south', 'name': 'Garrow South', 'region': 'garrow', 'section': 'S6',
   'poly': [[-1200, -6300], [2000, -6300], [2000, -5800], [-1200, -5800]]},
  {'id': 'garrow-mills', 'name': 'Garrow Mills', 'region': 'garrow', 'section': 'S6',
   'poly': [[-4800, -8496], [-3000, -8496], [-3000, -5800], [-3504, -5800], [-4800, -5800]]},
  {'id': 'mistral-island', 'name': 'Mistral Island', 'region': 'garrow', 'section': 'S6',
   'poly': [[3150, -6500], [4176, -6500], [4176, -5700], [3150, -5700]]},
  # S7 Orrin Basin
  {'id': 'dunmore-cross', 'name': 'Dunmore Cross', 'region': 'basin', 'section': 'S7',
   'poly': [[-8500, -6600], [-4800, -6600], [-4800, -5600], [-8500, -5600]]},
  {'id': 'orrin-landing', 'name': 'Orrin Landing', 'region': 'basin', 'section': 'S7',
   'poly': [[-4800, -5800], [-3504, -5800], [-3504, -1250], [-4200, -1300], [-5200, -1800], [-4900, -2600], [-4800, -5600]]},
  {'id': 'orrin-farmlands', 'name': 'Orrin Farmlands', 'region': 'basin', 'section': 'S7',
   'poly': [[-8500, -5600], [-4800, -5600], [-4900, -2600], [-5200, -1800], [-6200, -2600], [-7500, -2700], [-9000, -2600], [-9000, -4600], [-8500, -4600]]},
  # S8 Great Sedge
  {'id': 'great-sedge', 'name': 'The Great Sedge', 'region': 'sedge', 'section': 'S8',
   'poly': [[-11952, -1500], [-9000, -1500], [-9000, -2600], [-7500, -2700], [-6200, -2600], [-5200, -1800], [-4200, -1300], [-3504, -1250],
            [-3504, 1420], [-4200, 1600], [-5200, 1900], [-6400, 2050], [-7600, 2300], [-8800, 2450], [-10000, 2350], [-11000, 2600], [-11952, 2550]]},
  {'id': 'corwin-field', 'name': 'Corwin Field (air base)', 'region': 'sedge', 'section': 'S8',
   'poly': [[-11952, -2600], [-9000, -2600], [-9000, -1500], [-11952, -1500]]},
  # S9 Outer Keys
  {'id': 'outer-keys', 'name': 'Outer Keys', 'region': 'keys', 'section': 'S9',
   'poly': [[-7200, 2700], [-100, 2700], [-100, 3792], [-7200, 3792]]},
  # S10 Thornback Highlands
  {'id': 'thornback-range', 'name': 'Thornback Range', 'region': 'highlands', 'section': 'S10',
   'poly': [[-11952, -8496], [-8500, -8496], [-8500, -4600], [-11952, -4600]]},
  {'id': 'corran-valley', 'name': 'Corran Valley', 'region': 'highlands', 'section': 'S10',
   'poly': [[-8500, -8496], [-4800, -8496], [-4800, -6600], [-8500, -6600]]},
  {'id': 'gallowglass-forest', 'name': 'Gallowglass Forest', 'region': 'highlands', 'section': 'S10',
   'poly': [[-11952, -4600], [-9000, -4600], [-9000, -2600], [-11952, -2600]]},
]
# Drowned Pines now borders the Sedge; Tallow Ridge stops at Ashby Mills.
for d in w['districts']:
    if d['id'] == 'tallow-ridge':
        d['poly'] = [[-3504, -3120], [-1500, -2850], [150, -2850], [150, -1850], [-1300, -1700], [-1300, -1250], [-3504, -1250]]
    if d['id'] == 'drowned-pines':
        d['poly'] = [[-3504, -1250], [-2550, -1250], [-2650, -800], [-2600, -300], [-2620, 300], [-2500, 700], [-2500, 1500], [-2800, 1470], [-3200, 1400], [-3504, 1420]]

# ---- roads ----
for r in w['roads']:
    if r['id'] == 'spine-north':
        r['line'] = r['line'] + [[-300, -4500], [-200, -5800], [-300, -6800], [100, -7350], [200, -8496]]
        r['note'] = 'Continues north through Northgate and Port Garrow to the capital (off-map).'
    if r['id'] == 'ridge-turnpike':
        r['line'] = r['line'] + [[-4300, -3800], [-4600, -5300], [-5200, -6000], [-6500, -6150], [-8300, -6250], [-10000, -6000], [-11952, -5800]]
        r['note'] = 'Past Orrin Landing and Dunmore Cross, over Corran Dam and through the Thornback pass to the interior (off-map west).'
    if r['id'] == 'slough-trail':
        r['line'] = r['line'] + [[-5500, -400], [-7600, -300], [-9500, -600], [-11952, -500]]
        r['name'] = 'Sedge Trail (SR 41)'
        r['note'] = 'Cross-state two-lane across the Great Sedge on a low causeway; exits off-map west.'
w['roads'] += [
  {'id': 'shoreline-road', 'name': 'Shoreline Road (SR 3)', 'class': 'highway', 'lanes': 4,
   'line': [[1860, -1820], [2050, -3000], [2250, -4000], [2350, -5000], [2450, -5800], [2450, -6600], [2300, -7270], [2350, -8000], [2400, -8496]],
   'bridge': 'Garrow Lift Bridge over the harbour'},
  {'id': 'basin-road', 'name': 'Basin Road (SR 50)', 'class': 'rural', 'lanes': 2,
   'line': [[-6500, -6150], [-8700, -5000], [-8900, -3500], [-9300, -2300], [-9500, -600]]},
  {'id': 'orrin-levee', 'name': 'Orrin Levee Road', 'class': 'rural', 'lanes': 2,
   'line': [[-4800, -4300], [-5200, -5250], [-6600, -5450], [-8200, -4900], [-8500, -3800], [-7600, -3250], [-5600, -3250], [-4800, -4300]], 'closed': False},
  {'id': 'lantern-span-west', 'name': 'Lantern Span West', 'class': 'causeway', 'lanes': 2,
   'line': [[740, 2110], [-200, 2700], [-600, 2860], [-1500, 3050], [-2300, 3170], [-3200, 3280], [-4100, 3320], [-5200, 3290], [-6150, 3260], [-6900, 3250]]},
  {'id': 'mistral-causeway', 'name': 'Mistral Causeway', 'class': 'causeway', 'lanes': 2, 'line': [[2450, -6100], [2850, -6150], [3300, -6100], [3900, -6000]]},
  {'id': 'thornback-scenic', 'name': 'Thornback Scenic Road', 'class': 'rural', 'lanes': 2,
   'line': [[-8300, -6250], [-9000, -7300], [-9900, -7700], [-10500, -7250], [-11100, -6800], [-11300, -5900], [-10600, -5300], [-10000, -6000]]},
  {'id': 'logging-trails', 'name': 'Thornback logging trails', 'class': 'dirt', 'lanes': 1,
   'line': [[-9900, -7700], [-10400, -8300], [-11400, -8000], [-11600, -7000], [-11300, -5900]]},
  {'id': 'gallowglass-trail', 'name': 'Gallowglass forest trail', 'class': 'dirt', 'lanes': 1,
   'line': [[-10600, -5300], [-10800, -4300], [-10200, -3400], [-11200, -2900], [-11700, -3900]]},
  {'id': 'corran-road', 'name': 'Corran Valley Road', 'class': 'rural', 'lanes': 2,
   'line': [[-8300, -6250], [-7600, -7400], [-6000, -7700], [-4800, -7600], [-3000, -7700]]},
  {'id': 'garrow-avenue', 'name': 'Harbour Avenue', 'class': 'arterial', 'lanes': 4, 'line': [[-4800, -7000], [-3000, -6900], [-1200, -6800], [2000, -6600], [2850, -6400]]},
  {'id': 'garrow-north', 'name': 'Heights Boulevard', 'class': 'arterial', 'lanes': 4, 'line': [[-3000, -8000], [900, -8050], [2800, -8050]]},
  {'id': 'garrow-varsity', 'name': 'College Street', 'class': 'arterial', 'lanes': 4, 'line': [[-2100, -8496], [-2100, -7400], [-2100, -5800], [-1500, -4500], [-1500, -3120]]},
  {'id': 'garrow-cross', 'name': 'Garrow Cross Street', 'class': 'arterial', 'lanes': 4, 'line': [[1100, -8496], [1100, -7900], [800, -6300], [1200, -5800], [1200, -3120]]},
  {'id': 'northgate-pkwy', 'name': 'Northgate Parkway', 'class': 'arterial', 'lanes': 4, 'line': [[-3504, -4600], [-1500, -4600], [-300, -4500], [1200, -4500], [2250, -4400]]},
  {'id': 'fenwick-strip', 'name': 'Fenwick Strip', 'class': 'arterial', 'lanes': 2, 'line': [[2450, -5800], [2600, -5000], [2550, -4300], [2150, -3500]]},
  {'id': 'ashby-road', 'name': 'Ashby Road', 'class': 'arterial', 'lanes': 2, 'line': [[-3504, -3700], [-2400, -3800], [-1500, -3700], [0, -3600], [1900, -3600]]},
  {'id': 'dunmore-main', 'name': 'Dunmore Main Street', 'class': 'arterial', 'lanes': 2, 'line': [[-8000, -6100], [-6500, -6150], [-5200, -6000], [-4800, -6600]]},
  {'id': 'orrin-farm-grid', 'name': 'Orrin section-line roads', 'class': 'rural', 'lanes': 2,
   'line': [[-8833, -4000], [-8500, -4000], [-8500, -2800], [-5000, -2800]]},
  {'id': 'orrin-north-grid', 'name': 'Orrin north section road', 'class': 'rural', 'lanes': 2, 'line': [[-7600, -5575], [-7000, -5650], [-4900, -5650]]},
  {'id': 'sedge-boardwalk', 'name': 'Sedge park road', 'class': 'dirt', 'lanes': 1, 'line': [[-7600, -300], [-7900, 600], [-8600, 1300], [-9800, 1900], [-10400, 2150]]},
  {'id': 'corwin-gate', 'name': 'Corwin Field access', 'class': 'local', 'lanes': 2, 'line': [[-9300, -2300], [-10400, -2300], [-10400, -1600]]},
]

# ---- rail ----
for r in w['rail']:
    if r['id'] == 'freight-main':
        r['line'] = r['line'] + [[-4200, -3300], [-4400, -5000], [-5200, -6050], [-6300, -6350], [-8000, -6800], [-9800, -6950], [-11952, -6700]]
        r['note'] = 'Tunnel through the Thornback pass west of Corran Dam.'
w['rail'] += [
  {'id': 'freight-garrow', 'name': 'Garrow branch (freight)', 'kind': 'freight', 'grade': 'at-grade',
   'line': [[-5200, -6050], [-4600, -7000], [-3800, -7600], [-1500, -7700], [900, -7650], [2200, -7700]]},
  {'id': 'coast-line', 'name': 'Coast Line (intercity)', 'kind': 'regional', 'grade': 'at-grade, elevated through Northgate',
   'line': [[-600, -330], [-640, -620], [-700, -900], [-700, -1500], [-400, -3200], [400, -4200], [1600, -4700], [1500, -5900], [600, -6600], [0, -6900]]},
  {'id': 'garrow-elevated', 'name': 'Garrow Elevated (loop)', 'kind': 'metro', 'grade': 'elevated loop', 'color': '#f4a261', 'closed': True,
   'line': [[-800, -7150], [800, -7150], [1600, -6850], [2500, -6700], [2500, -6050], [1500, -5950], [0, -6000], [-1600, -6300], [-1800, -6900]]},
  {'id': 'ridge-line-ext', 'name': 'Ridge Line to Dunmore Cross', 'kind': 'regional', 'grade': 'shares freight main', 'line': [[-2450, -2300], [-3504, -2820], [-4200, -3300], [-4400, -5000], [-5200, -6050], [-6300, -6350]]},
]
w['stations'] += [
  {'id': 'st-northgate', 'name': 'Northgate', 'at': [-400, -3200], 'lines': ['coast-line']},
  {'id': 'st-fenwick', 'name': 'Fenwick Beach', 'at': [1600, -4700], 'lines': ['coast-line']},
  {'id': 'st-garrow-central', 'name': 'Garrow Central', 'at': [0, -6900], 'lines': ['coast-line', 'garrow-elevated'], 'hub': True},
  {'id': 'st-garrow-pier', 'name': 'Casino Pier', 'at': [2500, -6400], 'lines': ['garrow-elevated']},
  {'id': 'st-garrow-harbour', 'name': 'Harbourfront', 'at': [1600, -6850], 'lines': ['garrow-elevated']},
  {'id': 'st-varsity', 'name': 'Varsity Hill', 'at': [-1600, -6300], 'lines': ['garrow-elevated']},
  {'id': 'st-orrin', 'name': 'Orrin Landing', 'at': [-4400, -4300], 'lines': ['ridge-line-ext']},
  {'id': 'st-dunmore', 'name': 'Dunmore Cross', 'at': [-6300, -6350], 'lines': ['ridge-line-ext']},
]
w['bus'] += [
  {'id': 'bus-80', 'name': '80 Coastal Express', 'corridor': 'brt', 'line': [[1770, 0], [1860, -1820], [2050, -3000], [2350, -5000], [2450, -5800], [800, -6300], [0, -6900]]},
  {'id': 'bus-90', 'name': '90 Garrow Crosstown', 'line': [[-4800, -7000], [-1200, -6800], [2000, -6600], [2850, -6400], [3650, -6100]]},
  {'id': 'bus-100', 'name': '100 Basin Coach', 'line': [[-600, -330], [-1800, -1600], [-3504, -2950], [-4600, -4300], [-6500, -6150]]},
  {'id': 'bus-110', 'name': '110 Keys Long Hop', 'line': [[940, 2080], [-600, 2860], [-2300, 3170], [-4100, 3320], [-6150, 3260]]},
]
w['airfields'] += [
  {'id': 'corwin-field', 'name': 'Corwin Field (air base)', 'kind': 'military', 'runways': [{'id': '08-26', 'from': [-11500, -2050], 'to': [-9400, -2100], 'width': 45}],
   'terminal': [[-10600, -2450], [-10100, -2450], [-10100, -2300], [-10600, -2300]]},
  {'id': 'garrow-municipal', 'name': 'Garrow Municipal', 'kind': 'airport', 'runways': [{'id': '07-25', 'from': [-2700, -8250], 'to': [-1500, -8350], 'width': 30}]},
  {'id': 'sedge-strip', 'name': 'Smugglers’ strip', 'kind': 'dirt strip', 'runways': [{'id': '01-19', 'from': [-6100, 900], 'to': [-6000, 1450], 'width': 15}]},
  {'id': 'fathom-seaplane', 'name': 'Fathom Key seaplane base', 'kind': 'seaplane', 'runways': []},
]
w['pois'] += [
  # S5
  {'id': 'theme-park', 'name': 'Starfall Gardens (theme park)', 'kind': 'venue', 'at': [-600, -5200]},
  {'id': 'outlet-mall', 'name': 'Northgate outlets', 'kind': 'mall', 'at': [400, -3900]},
  {'id': 'drive-in', 'name': 'Moonrise drive-in', 'kind': 'venue', 'at': [-1000, -3400]},
  {'id': 'megachurch', 'name': 'Harvest Dome church', 'kind': 'civic', 'at': [-1200, -4900]},
  {'id': 'fenwick-pier', 'name': 'Fenwick Pier', 'kind': 'pier', 'at': [2750, -4600]},
  {'id': 'surf-camp', 'name': 'Fenwick surf camp', 'kind': 'attraction', 'at': [2550, -3700]},
  {'id': 'spring', 'name': 'Blue Hollow spring', 'kind': 'park', 'at': [-2700, -4700]},
  {'id': 'paper-mill', 'name': 'Ashby paper mill', 'kind': 'industry', 'at': [-2800, -4000]},
  {'id': 'fireworks', 'name': 'Fireworks warehouse', 'kind': 'industry', 'at': [-3100, -5400]},
  # S6
  {'id': 'fort-ashgrove', 'name': 'Fort Ashgrove', 'kind': 'landmark', 'at': [2850, -7650]},
  {'id': 'drydock', 'name': 'Navy Yard drydocks', 'kind': 'industry', 'at': [1800, -7680]},
  {'id': 'casino', 'name': 'Casino Pier and boardwalk', 'kind': 'venue', 'at': [2850, -6700]},
  {'id': 'university', 'name': 'Garrow University', 'kind': 'civic', 'at': [-2200, -6600]},
  {'id': 'garrow-tower', 'name': 'Garrow Customs Tower', 'kind': 'landmark', 'at': [300, -6900]},
  {'id': 'mistral-light', 'name': 'Mistral Light and quarantine station', 'kind': 'landmark', 'at': [4000, -6150]},
  {'id': 'garrow-stockyards', 'name': 'Garrow Mills rail yards', 'kind': 'industry', 'at': [-3900, -7600]},
  {'id': 'ballpark', 'name': 'Garrow ballpark', 'kind': 'venue', 'at': [-400, -6050]},
  # S7
  {'id': 'dunmore-prison', 'name': 'Dunmore Correctional', 'kind': 'civic', 'at': [-8100, -5900]},
  {'id': 'truck-stop', 'name': 'Dunmore truck stop', 'kind': 'attraction', 'at': [-5200, -6050]},
  {'id': 'wind-farm', 'name': 'Orrin wind farm', 'kind': 'industry', 'at': [-8500, -4900]},
  {'id': 'rodeo', 'name': 'Orrin rodeo grounds', 'kind': 'venue', 'at': [-7000, -6000]},
  {'id': 'speedway', 'name': 'Orrin Speedway', 'kind': 'venue', 'at': [-5600, -5800]},
  {'id': 'bass-marina', 'name': 'Orrin Landing marina', 'kind': 'marina', 'at': [-4950, -4300]},
  {'id': 'sod-farms', 'name': 'Sod and cane fields', 'kind': 'farm', 'at': [-7800, -2900]},
  {'id': 'cattle', 'name': 'Basin cattle ranches', 'kind': 'farm', 'at': [-8600, -5300]},
  # S8
  {'id': 'port-sallow', 'name': 'Port Sallow (stilt village)', 'kind': 'town', 'at': [-9900, 2150]},
  {'id': 'sedge-halfway', 'name': 'Sedge Halfway (motel, fuel)', 'kind': 'attraction', 'at': [-7600, -300]},
  {'id': 'ranger', 'name': 'Sedge ranger station', 'kind': 'civic', 'at': [-5500, -350]},
  {'id': 'research', 'name': 'Sedge research station', 'kind': 'civic', 'at': [-9200, 900]},
  {'id': 'gator-farm', 'name': 'Gator farm', 'kind': 'attraction', 'at': [-4600, -300]},
  {'id': 'sedge-tower', 'name': 'Sawtooth observation tower', 'kind': 'landmark', 'at': [-8000, 600]},
  {'id': 'missile-site', 'name': 'Abandoned missile site', 'kind': 'civic', 'at': [-11000, 600]},
  {'id': 'hammock-camp', 'name': 'Pinecrest hammock camp', 'kind': 'camp', 'at': [-6800, 1200]},
  # S9
  {'id': 'fathom-town', 'name': 'Fathom (key town)', 'kind': 'town', 'at': [-6150, 3260]},
  {'id': 'sunset-pier', 'name': 'Sunset Pier', 'kind': 'pier', 'at': [-6950, 3300]},
  {'id': 'dive-wreck', 'name': 'Wreck dive site', 'kind': 'attraction', 'at': [-3200, 3600]},
  {'id': 'ember-fort', 'name': 'Ember Key fort ruins', 'kind': 'landmark', 'at': [-4300, 3330]},
  # S10
  {'id': 'thornback-peak', 'name': 'Thornback Peak observatory', 'kind': 'landmark', 'at': [-10500, -7250]},
  {'id': 'corran-dam', 'name': 'Corran Dam', 'kind': 'landmark', 'at': [-8600, -6420]},
  {'id': 'slatehollow', 'name': 'Slatehollow (timber town)', 'kind': 'town', 'at': [-7000, -7700]},
  {'id': 'sawmill', 'name': 'Corran sawmill', 'kind': 'industry', 'at': [-5600, -7600]},
  {'id': 'mine', 'name': 'Old copper mine', 'kind': 'industry', 'at': [-11300, -7700]},
  {'id': 'ghost-town', 'name': 'Gallow ghost town', 'kind': 'town', 'at': [-10600, -3600]},
  {'id': 'offroad-park', 'name': 'Gallowglass off-road park', 'kind': 'attraction', 'at': [-11400, -3300]},
  {'id': 'hunting', 'name': 'Hunting lodge', 'kind': 'camp', 'at': [-9600, -4100]},
]
w['services'] += [
  {'kind': 'hospital', 'name': 'Garrow Mercy', 'at': [-300, -6600], 'helipad': True},
  {'kind': 'hospital', 'name': 'Dunmore County hospital', 'at': [-6000, -6100]},
  {'kind': 'hospital', 'name': 'Fenwick clinic', 'at': [2200, -4300]},
  {'kind': 'police', 'name': 'Garrow PD headquarters', 'at': [400, -6600], 'helipad': True},
  {'kind': 'police', 'name': 'Fenwick Beach PD', 'at': [2300, -4900]},
  {'kind': 'police', 'name': 'Sheriff (Dunmore)', 'at': [-6800, -6300]},
  {'kind': 'police', 'name': 'Park rangers (Sedge)', 'at': [-5500, -350]},
  {'kind': 'police', 'name': 'State Patrol (Thornback)', 'at': [-8300, -6100]},
  {'kind': 'marine', 'name': 'Coast Guard (Garrow)', 'at': [2600, -7450]},
  {'kind': 'marine', 'name': 'Marine Patrol (Fathom)', 'at': [-6400, 3200]},
  {'kind': 'fire', 'name': 'Garrow Fire Station 1', 'at': [-600, -7000]},
  {'kind': 'fire', 'name': 'Northgate Fire', 'at': [0, -4100]},
  {'kind': 'fire', 'name': 'Dunmore volunteer fire', 'at': [-7200, -6300]},
  {'kind': 'fire', 'name': 'Forest fire base (Thornback)', 'at': [-9600, -5400]},
]
w['terrain']['hills'] += [
  {'id': 'thornback-peak', 'at': [-10500, -7250], 'radius': 2100, 'height': 420},
  {'id': 'west-thornback', 'at': [-11300, -5300], 'radius': 1500, 'height': 290},
  {'id': 'north-thornback', 'at': [-8800, -8100], 'radius': 1300, 'height': 230},
  {'id': 'gallow-hills', 'at': [-10300, -3700], 'radius': 1200, 'height': 120},
  {'id': 'varsity-hill', 'at': [-2100, -6600], 'radius': 700, 'height': 35},
  {'id': 'ashby-rise', 'at': [-2600, -4400], 'radius': 900, 'height': 30},
]
w['terrain']['base'] += ' Thornback Highlands rise to 420 m with valleys and a reservoir; Orrin Basin 5-15 m; the Sedge 0-1.5 m.'
w['habitats'] += [
  {'kind': 'highland-forest', 'where': 'Thornback Range, Gallowglass Forest', 'fauna': 'deer, black bears (rare), wild hogs, turkeys, hawks'},
  {'kind': 'lake', 'where': 'Lake Orrin, Lake Corran', 'fauna': 'alligators, herons, ospreys, bass (fishing)'},
  {'kind': 'sawgrass', 'where': 'The Great Sedge', 'fauna': 'alligators, crocodiles at the coast, panthers (rare), wading birds, snakes'},
]
# ---- density pass: anchors so no section reads as empty filler ----
w['pois'] += [
  # S5 North Coast
  {'id': 'waterpark', 'name': 'Riptide waterpark', 'kind': 'venue', 'at': [1900, -5200]},
  {'id': 'golf-north', 'name': 'Northgate golf club', 'kind': 'park', 'at': [-1000, -4100]},
  {'id': 'palmetto-trailer-park', 'name': 'Palmetto trailer park', 'kind': 'housing', 'at': [-2300, -3400]},
  {'id': 'motel-row', 'name': 'Fenwick motel row', 'kind': 'attraction', 'at': [2450, -5300]},
  {'id': 'high-school', 'name': 'Northgate High (stadium)', 'kind': 'civic', 'at': [600, -5300]},
  {'id': 'ashby-depot', 'name': 'Ashby lumber depot', 'kind': 'industry', 'at': [-3200, -4800]},
  {'id': 'dragstrip', 'name': 'Ashby dragstrip', 'kind': 'venue', 'at': [-2000, -5400]},
  # S6 Port Garrow
  {'id': 'old-town', 'name': 'Garrow Old Town market', 'kind': 'attraction', 'at': [-500, -7100]},
  {'id': 'container-terminal', 'name': 'North container terminal', 'kind': 'industry', 'at': [1400, -7720]},
  {'id': 'cathedral', 'name': 'St Brannoc cathedral', 'kind': 'landmark', 'at': [-900, -6600]},
  {'id': 'rail-museum', 'name': 'Garrow rail museum', 'kind': 'attraction', 'at': [-3400, -7000]},
  {'id': 'garrow-mall', 'name': 'Varsity mall', 'kind': 'mall', 'at': [-2600, -6000]},
  {'id': 'garrow-park', 'name': 'Heights reservoir park', 'kind': 'park', 'at': [-1200, -8100]},
  {'id': 'garrow-stadium', 'name': 'Garrow football stadium', 'kind': 'venue', 'at': [-4100, -6300]},
  # S7 Orrin Basin
  {'id': 'citrus-packing', 'name': 'Citrus packing house', 'kind': 'industry', 'at': [-7600, -5800]},
  {'id': 'county-fair', 'name': 'County fairgrounds', 'kind': 'venue', 'at': [-4200, -2400]},
  {'id': 'fish-camp-orrin', 'name': 'Orrin fish camp', 'kind': 'camp', 'at': [-8300, -4300]},
  {'id': 'grain-elevator', 'name': 'Grain elevators', 'kind': 'industry', 'at': [-8800, -3000]},
  {'id': 'airboat-orrin', 'name': 'Airboat tours', 'kind': 'marina', 'at': [-6400, -3150]},
  # S8 Great Sedge
  {'id': 'gladewater', 'name': 'Gladewater (fishing village)', 'kind': 'town', 'at': [-5900, 1750]},
  {'id': 'crash-site', 'name': 'Cargo plane wreck', 'kind': 'attraction', 'at': [-8700, -1000]},
  {'id': 'work-camp', 'name': 'Prison work camp (abandoned)', 'kind': 'civic', 'at': [-10200, -900]},
  {'id': 'boardwalk-loop', 'name': 'Cypress boardwalk loop', 'kind': 'park', 'at': [-6300, -1500]},
  {'id': 'fish-camp-sedge', 'name': 'Hollis fish camp', 'kind': 'camp', 'at': [-10900, 1900]},
  {'id': 'radio-mast', 'name': 'Sedge radio mast', 'kind': 'landmark', 'at': [-9600, -1300]},
  {'id': 'hunting-club', 'name': 'Airboat hunting club', 'kind': 'camp', 'at': [-8200, 1700]},
  {'id': 'drug-lab', 'name': 'Stilt-house lab', 'kind': 'industry', 'at': [-11300, 300]},
  {'id': 'sedge-motel', 'name': 'Sawgrass motor court', 'kind': 'attraction', 'at': [-4600, -900]},
  {'id': 'cypress-dome', 'name': 'Old cypress dome', 'kind': 'park', 'at': [-5000, 600]},
  {'id': 'mud-bog', 'name': 'Mud bog park', 'kind': 'attraction', 'at': [-7000, -2100]},
  # S9 Outer Keys
  {'id': 'wick-marina', 'name': 'Wick Key marina', 'kind': 'marina', 'at': [-750, 2830]},
  {'id': 'corbel-resort', 'name': 'Corbel Key resort', 'kind': 'venue', 'at': [-2300, 3180]},
  # S10 Thornback Highlands
  {'id': 'fire-lookout', 'name': 'Fire lookout tower', 'kind': 'landmark', 'at': [-11300, -5300]},
  {'id': 'falls', 'name': 'Thornback falls', 'kind': 'park', 'at': [-9900, -6500]},
  {'id': 'cave', 'name': 'Echo cave', 'kind': 'attraction', 'at': [-10900, -6200]},
  {'id': 'cabin-colony', 'name': 'Lakeshore cabins', 'kind': 'camp', 'at': [-9700, -6950]},
  {'id': 'zipline', 'name': 'Canopy zipline', 'kind': 'attraction', 'at': [-9600, -7800]},
  {'id': 'still', 'name': 'Moonshine still', 'kind': 'industry', 'at': [-11500, -4300]},
  {'id': 'rock-quarry', 'name': 'Thornback rock quarry', 'kind': 'industry', 'at': [-8800, -7600]},
  {'id': 'campground', 'name': 'Gallowglass campground', 'kind': 'camp', 'at': [-9600, -3100]},
  {'id': 'radar', 'name': 'Air base radar dome', 'kind': 'civic', 'at': [-11600, -4900]},
  {'id': 'trading-post', 'name': 'Corran trading post', 'kind': 'attraction', 'at': [-6000, -8200]},
  {'id': 'ranch-high', 'name': 'High valley ranch', 'kind': 'farm', 'at': [-7500, -8200]},
]
w['roads'] += [
  {'id': 'sedge-airboat-trails', 'name': 'Sedge tram road', 'class': 'dirt', 'lanes': 1,
   'line': [[-9500, -600], [-10200, -900], [-11300, 300], [-10900, 1900], [-9900, 2150]]},
  {'id': 'gladewater-road', 'name': 'Gladewater Road', 'class': 'rural', 'lanes': 2, 'line': [[-5500, -400], [-5000, 600], [-5900, 1750], [-6100, 1100]]},
  {'id': 'sedge-north-track', 'name': 'Canal levee track', 'class': 'dirt', 'lanes': 1,
   'line': [[-4600, -337], [-4600, -900], [-6300, -1500], [-7000, -2100], [-8700, -1000], [-9600, -1300]]},
  {'id': 'hunting-track', 'name': 'Hunting club track', 'class': 'dirt', 'lanes': 1, 'line': [[-7900, 600], [-8200, 1700], [-7100, 1900], [-6800, 1200]]},
  {'id': 'north-thornback-road', 'name': 'Quarry road', 'class': 'dirt', 'lanes': 1, 'line': [[-7600, -7400], [-8800, -7600], [-9600, -7800], [-9900, -7700]]},
  {'id': 'corran-north', 'name': 'High valley road', 'class': 'rural', 'lanes': 2, 'line': [[-6000, -7700], [-6000, -8200], [-7500, -8200], [-8300, -8496]]},
  {'id': 'gallowglass-road', 'name': 'Gallowglass Road', 'class': 'rural', 'lanes': 2, 'line': [[-8900, -3500], [-9600, -3100], [-10600, -3600], [-11500, -4300], [-11600, -4900], [-11300, -5300]]},
  {'id': 'ashby-backroad', 'name': 'Mill Road', 'class': 'rural', 'lanes': 2, 'line': [[-3504, -5400], [-2000, -5400], [-1500, -5600], [-210, -5415], [600, -5300], [1900, -5200], [2390, -5300]]},
  {'id': 'garrow-west', 'name': 'Mills Avenue', 'class': 'arterial', 'lanes': 4, 'line': [[-4800, -6300], [-3400, -6300], [-3000, -6100], [-1200, -6100], [1100, -6150], [2000, -6150], [2450, -6100]]},
  {'id': 'orrin-east-road', 'name': 'Fairground Road', 'class': 'rural', 'lanes': 2, 'line': [[-3504, -2900], [-4200, -2400], [-5600, -3250]]},
]
json.dump(w, open(dst, 'w', encoding='utf8'), indent=1)
print('ok', len(w['districts']), 'districts')
