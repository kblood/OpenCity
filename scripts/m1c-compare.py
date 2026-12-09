"""M1-C A/B comparison.
  python scripts/m1c-compare.py <control> <candidate> [--noise=<control2>] [--tol=N] [--grow=PX]
Per-image pixel diff of control vs candidate (max channel delta, pixels over --tol, default 2), then the draw-call / triangle /
program JSON diff. Pedestrians and traffic move with wall-clock time, so two runs of the SAME build never match pixel for pixel.
With --noise=<second control run> a pixel only counts as a real difference where the two control runs agree (after growing their
disagreement by --grow px, default 6) and the candidate still differs from both. Pass the noise run to make the verdict meaningful."""
import json, sys
from pathlib import Path
import numpy as np
from PIL import Image

root = Path(__file__).resolve().parent.parent / 'test-results' / 'm1c' / 'ab'
args = [a for a in sys.argv[1:] if not a.startswith('--')]
opt = lambda name, default: next((a.split('=', 1)[1] for a in sys.argv if a.startswith(f'--{name}=')), default)
tol, grow, noise = int(opt('tol', 2)), int(opt('grow', 6)), opt('noise', None)
a, b = args
load = lambda tag, name: np.asarray(Image.open(root / tag / name).convert('RGB'), dtype=np.int16)

def dilate(mask, r):
    out = mask.copy()
    for _ in range(r):
        m = out.copy()
        m[1:] |= out[:-1]; m[:-1] |= out[1:]; m[:, 1:] |= out[:, :-1]; m[:, :-1] |= out[:, 1:]
        out = m
    return out

bad = 0
for png in sorted((root / a).glob('*.png')):
    if not (root / b / png.name).exists():
        print('MISSING', png.name); bad += 1; continue
    x, y = load(a, png.name), load(b, png.name)
    if x.shape != y.shape:
        print('SHAPE', png.name); bad += 1; continue
    d = np.abs(x - y).max(axis=2) > tol
    note = ''
    if noise:
        z = load(noise, png.name)
        unstable = dilate(np.abs(x - z).max(axis=2) > tol, grow)
        real = d & ~unstable & (np.abs(z - y).max(axis=2) > tol)
        note = f' raw={int(d.sum()):7d} noise={int(unstable.sum()):7d}'
        d = real
    over = int(d.sum())
    if over: bad += 1
    print(f"{'ok  ' if not over else 'DIFF'} {png.name:34s} real_over{tol}={over:7d} ({100 * over / d.size:.3f}%){note}")
sa = lambda t: json.loads((root / t / f'{t}.json').read_text())['scenes']
ja, jb = sa(a), sa(b)
jn = sa(noise) if noise else None
for scene in sorted(ja):
    delta = {k: (ja[scene][k], jb[scene].get(k)) for k in ja[scene] if ja[scene][k] != jb[scene].get(k)}
    if delta:
        extra = ''
        if jn: extra = ' | control-vs-control: ' + str({k: (ja[scene][k], jn[scene].get(k)) for k in delta if ja[scene][k] != jn[scene].get(k)})
        print('STATS', scene, delta, extra)
print('images with real differences:', bad)
