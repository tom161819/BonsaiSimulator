# List břízy bělokoré do atlasu listů: python3 scripts/assets/birch_leaf.py
# Naskenovaný list břízy v sadách ambientCG není; habr (LeafSet014) má ale stejnou stavbu listu – rovné souběžné
# žilky a dvojitě pilovitý okraj. Skript proto vezme čtyři listy habru z assets/tex/leaves.webp a přetvaruje je
# do obrysu břízy: kosníkovitě trojúhelníkovitá čepel s širokou, skoro rovně uťatou bází, nejširší v dolní třetině
# a s dlouze protaženou špičkou. Výsledek zapíše na místa tvaru 'delta' (src/leafAtlas.json). Lze spouštět opakovaně.
import json
import numpy as np
from PIL import Image
from scipy import ndimage
from scipy.interpolate import PchipInterpolator

ATLAS, LAYOUT = 'assets/tex/leaves.webp', 'src/leafAtlas.json'
CELL, PAD = 256, 4
IN = CELL - 2 * PAD
lay = json.load(open(LAYOUT))
img = np.asarray(Image.open(ATLAS).convert('RGBA'), np.float32)
ROWS = lay['rows']

# obrys břízy: poloviční šířka (1 = půl políčka) podle výšky od báze (0) ke špičce (1)
OUT_Y = [0.0, 0.025, 0.07, 0.14, 0.22, 0.3, 0.45, 0.6, 0.72, 0.82, 0.9, 0.96, 1.0]
OUT_W = [0.0, 0.42, 0.72, 0.92, 0.99, 0.95, 0.8, 0.6, 0.42, 0.26, 0.14, 0.06, 0.0]
outline = PchipInterpolator(OUT_Y, OUT_W)


def region(cx, cy):
    py, px = (ROWS - 1 - cy) * CELL + PAD, cx * CELL + PAD
    return slice(py, py + IN), slice(px, px + IN)


def envelope(alpha):
    """Levý a pravý okraj čepele po řádcích (shora dolů) přes špičky zubů, vyhlazený."""
    m = alpha > 127
    rows = np.arange(IN)
    left = np.full(IN, np.nan); right = np.full(IN, np.nan)
    for r in rows:
        xs = np.where(m[r])[0]
        if len(xs): left[r], right[r] = xs.min(), xs.max() + 1
    ok = ~np.isnan(left)
    left = np.interp(rows, rows[ok], left[ok]); right = np.interp(rows, rows[ok], right[ok])
    # špičky zubů: nejkrajnější bod v okolí ±7 řádků, pak vyhladit
    left = ndimage.gaussian_filter1d(ndimage.minimum_filter1d(left, 15), 3)
    right = ndimage.gaussian_filter1d(ndimage.maximum_filter1d(right, 15), 3)
    return left, right, rows[ok].min(), rows[ok].max()


for src, dst in zip(lay['cells']['ovate'], lay['cells']['delta']):
    sr = region(*src)
    s = img[sr].copy()
    left, right, top, bot = envelope(s[..., 3])
    # střední žilka: nejsvětlejší sloupec poblíž středu čepele (žilky jsou na skenu světlejší), silně vyhlazená;
    # levá a pravá polovina se pak přepočítávají každá zvlášť, aby žilka v listu břízy vedla rovně středem
    lum = ndimage.gaussian_filter(s[..., :3].mean(2), (2, 1.5))
    mid0 = (left + right) / 2
    mid = np.empty(IN)
    for r in range(IN):
        a, b = int(mid0[r] - 0.22 * (right[r] - left[r]) / 2), int(mid0[r] + 0.22 * (right[r] - left[r]) / 2) + 1
        a, b = max(a, 0), min(max(b, a + 1), IN)
        mid[r] = a + np.argmax(lum[r, a:b]) if b > a else mid0[r]
    # boční žilky dávají odlehlé body: hladká křivka (2. stupně) proložená středem listu s vyřazením odlehlých
    rr = np.arange(IN); use = (rr > top + 0.12 * (bot - top)) & (rr < bot - 0.08 * (bot - top))
    for _ in range(4):
        fit = np.polyfit(rr[use], mid[use], 2)
        res = np.abs(np.polyval(fit, rr) - mid)
        use &= res < max(2.5, np.percentile(res[use], 70))
    mid = np.clip(np.polyval(fit, rr), left + 4, right - 4)
    # cílový pixel → zdrojový: výška se zachová, šířka se přepočítá z obrysu břízy na obrys habru
    ii, jj = np.mgrid[0:IN, 0:IN].astype(np.float32)
    yt = 1 - (ii + 0.5) / IN  # 0 = báze dole, 1 = špička nahoře
    xt = (jj + 0.5) / IN * 2 - 1
    hw = np.maximum(outline(np.clip(yt, 0, 1)), 1e-4)
    xn = xt / hw
    srow = top + (1 - yt) * (bot - top)
    ri = np.clip(np.round(srow).astype(int), 0, IN - 1)
    scol = np.where(xn < 0, mid[ri] + xn * (mid[ri] - left[ri]), mid[ri] + xn * (right[ri] - mid[ri]))
    out = np.stack([ndimage.map_coordinates(s[..., c], [srow, scol], order=1, mode='constant', cval=0) for c in range(4)], -1)
    out[..., 3] *= (np.abs(xn) <= 1.04) & (hw > 2e-3)
    # průhledné okolí dostane barvu čepele (bez tmavého lemu u zmenšených úrovní textury)
    out[out[..., 3] < 8, :3] = 168
    img[region(*dst)] = out

Image.fromarray(np.clip(img, 0, 255).astype(np.uint8), 'RGBA').save(ATLAS, quality=88, method=6)
print('bříza:', lay['cells']['delta'])
