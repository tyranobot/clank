import glob, pickle, random, time, wave, numpy as np, soundfile as sf
from scipy.signal import fftconvolve, resample_poly
from openwakeword.utils import AudioFeatures
SR, WIN = 16000, 32000
rng = np.random.default_rng(0); rnd = random.Random(0)
F = AudioFeatures(inference_framework="onnx", ncpu=8)

def load_wav(p):
    with wave.open(p) as w: return np.frombuffer(w.readframes(10**9), dtype=np.int16).astype(np.float32)
# ---- backgrounds, split into train and test pools
room = [load_wav(p) for p in sorted(glob.glob("/private/tmp/claude-501/-Users-tylerwilson-Desktop-personal-projects-clank/214a6593-e692-454c-9369-f668d6243fca/scratchpad/room/room*.wav"))]
room_tr, room_te = np.concatenate(room[:3]), np.concatenate(room[3:])
flacs = sorted(glob.glob("data/LibriSpeech/dev-clean/*/*/*.flac")); rnd.shuffle(flacs)
def read_flac(p): x, sr = sf.read(p, dtype="float32"); return x * 32768
libri_tr = np.concatenate([read_flac(p) for p in flacs[:900]]); libri_te = np.concatenate([read_flac(p) for p in flacs[900:1200]])
esc = sorted(glob.glob("data/ESC-50-master/audio/*.wav")); rnd.shuffle(esc)
def read_esc(p):
    x, sr = sf.read(p, dtype="float32"); x = x if x.ndim == 1 else x.mean(1)
    return resample_poly(x, SR, sr).astype(np.float32) * 32768
esc_tr = np.concatenate([read_esc(p) for p in esc[:1400]]); esc_te = np.concatenate([read_esc(p) for p in esc[1400:1700]])
print("pools (min):", [round(len(x)/SR/60,1) for x in (room_tr, room_te, libri_tr, libri_te, esc_tr, esc_te)], flush=True)

def rms(x): return float(np.sqrt(np.mean(x**2)) + 1e-6)
def speech_rms(x):
    loud = x[np.abs(x) > 0.1*np.abs(x).max()]; return rms(loud) if len(loud) else rms(x)
def colored(n):
    w = rng.standard_normal(n).astype(np.float32)
    if rng.random() < 0.5: w = np.cumsum(w); w -= w.mean()
    return w / (np.abs(w).max()+1e-6) * 3000
def background(n, test):
    r = rng.random(); pools = (room_te, libri_te, esc_te) if test else (room_tr, libri_tr, esc_tr)
    if r < 0.30: src = pools[0]
    elif r < 0.55: src = pools[1]
    elif r < 0.80: src = pools[2]
    elif r < 0.92: return colored(n) * rng.uniform(0.02, 0.5)
    else: return rng.standard_normal(n).astype(np.float32) * rng.uniform(5, 60)
    i = rng.integers(0, len(src)-n); x = src[i:i+n].copy()
    if r < 0.80 and rng.random() < 0.25:   # two things at once
        other = pools[rng.integers(0,3)]; j = rng.integers(0, len(other)-n); x += other[j:j+n] * rng.uniform(0.3, 1.0)
    return x
def reverb(x):
    rt = rng.uniform(0.15, 0.8); n = int(rt*SR)
    ir = rng.standard_normal(n).astype(np.float32) * np.exp(-6.9*np.arange(n)/n); ir *= rng.uniform(0.1, 0.6)/np.abs(ir).max(); ir[0] = 1
    return fftconvolve(x, ir)[:len(x)+n//2].astype(np.float32)
def place(clip, test, snr=None):
    """A two-second window that ends just after the clip does, over a background."""
    x = clip.astype(np.float32)
    if rng.random() < 0.5: x = reverb(x)
    x = x[-(WIN-4000):]
    bg = background(WIN, test)
    snr = rng.uniform(-3, 25) if snr is None else snr
    x = x * rms(bg) * 10**(snr/20) / speech_rms(x)
    tail = int(rng.uniform(0.0, 0.24)*SR); end = WIN - tail
    out = bg; out[end-len(x):end] += x
    out = out * (rng.uniform(600, 9000) / (np.abs(out).max()+1e-6)) if rng.random() < 0.9 else out
    return np.clip(out, -32767, 32767).astype(np.int16)
def embed(batch):
    return F.embed_clips(np.stack(batch), batch_size=256, ncpu=8)

def load(kind): return [c for p in sorted(glob.glob(f"data/{kind}_*.pkl")) for c in pickle.load(open(p, "rb"))]
pos, adv = load("pos"), load("adv")
is_test = lambda spk: spk % 10 == 0
out = {}; t = time.time()
out["tr_pos"] = embed([place(c, False) for s, _, c in pos if not is_test(s) for _ in range(5)]); print("tr_pos", out["tr_pos"].shape, f"{time.time()-t:.0f}s", flush=True)
out["tr_adv"] = embed([place(c, False) for s, _, c in adv if not is_test(s) for _ in range(3)]); print("tr_adv", out["tr_adv"].shape, f"{time.time()-t:.0f}s", flush=True)
out["tr_bg"] = embed([np.clip(background(WIN, False) * (rng.uniform(300, 9000)/3000), -32767, 32767).astype(np.int16) for _ in range(45000)]); print("tr_bg", f"{time.time()-t:.0f}s", flush=True)
for snr in (20, 10, 5, 0):
    out[f"te_pos_{snr}"] = embed([place(c, True, snr) for s, _, c in pos if is_test(s)])
out["te_adv"] = embed([place(c, True) for s, _, c in adv if is_test(s) for _ in range(2)])
out["te_bg"] = embed([np.clip(background(WIN, True) * (rng.uniform(300, 9000)/3000), -32767, 32767).astype(np.int16) for _ in range(12000)])
# other TTS engines entirely (Kokoro, Pocket): the fairest test of new voices
kp_pos, kp_neg = pickle.load(open("/private/tmp/claude-501/-Users-tylerwilson-Desktop-personal-projects-clank/214a6593-e692-454c-9369-f668d6243fca/scratchpad/kws/pcm.pkl", "rb"))
def tight(b):   # trim trailing silence so the phrase ends at the clip's end
    x = np.frombuffer(b, dtype=np.int16); idx = np.where(np.abs(x) > 500)[0]; return x[: idx[-1]+800] if len(idx) else x
for snr in (20, 10, 5, 0):
    out[f"kp_pos_{snr}"] = embed([place(tight(b), True, snr) for n, b in kp_pos.items() if n[-5] == "0" for _ in range(3)])
val = np.load("data/val.npy"); print("val", val.shape)
np.savez_compressed("data/feats.npz", **out); print({k: v.shape[0] for k, v in out.items()}, f"{time.time()-t:.0f}s")
