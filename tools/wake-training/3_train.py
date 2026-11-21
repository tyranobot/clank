import glob, wave, sys, numpy as np, torch, torch.nn as nn
from openwakeword.utils import AudioFeatures
torch.manual_seed(0); np.random.seed(0); torch.set_num_threads(8)
d = np.load("data/feats.npz"); val = np.load("data/val.npy")
acav = np.memmap("data/acav.f16", dtype="<f2", mode="r", shape=(1400000, 16, 96))
def windows(frames, stride):
    idx = np.arange(0, len(frames)-16, stride); return np.stack([frames[i:i+16] for i in idx])
cut = int(len(val)*0.75)
val_tr, val_te = windows(val[:cut], 3), windows(val[cut:], 1)
Xp = torch.tensor(d["tr_pos"]); Xn = torch.tensor(np.concatenate([d["tr_adv"], d["tr_bg"], val_tr]))
HID, DROP = int(sys.argv[1]), float(sys.argv[2])
class Net(nn.Module):
    def __init__(s):
        super().__init__()
        s.net = nn.Sequential(nn.Flatten(), nn.Dropout(DROP), nn.Linear(16*96, HID), nn.LayerNorm(HID), nn.ReLU(), nn.Dropout(DROP), nn.Linear(HID, HID), nn.LayerNorm(HID), nn.ReLU(), nn.Linear(HID, 1))
    def forward(s, x): return s.net(x)
net = Net(); opt = torch.optim.AdamW(net.parameters(), 1e-3, weight_decay=1e-2)
def score(x):
    net.eval(); out = []
    with torch.no_grad():
        for i in range(0, len(x), 16384): out.append(torch.sigmoid(net(torch.tensor(np.asarray(x[i:i+16384], dtype=np.float32)))).squeeze(1))
    return torch.cat(out).numpy()
EPOCHS, STEPS = 30, 500
sched = torch.optim.lr_scheduler.OneCycleLR(opt, 2e-3, total_steps=EPOCHS*STEPS)
hard = None
for ep in range(EPOCHS):
    net.train()
    for _ in range(STEPS):
        pi = torch.randint(0, len(Xp), (256,)); ni = torch.randint(0, len(Xn), (384,))
        ai = np.sort(np.random.randint(0, len(acav), 640)); xa = torch.tensor(np.asarray(acav[ai], dtype=np.float32))
        parts = [Xp[pi], Xn[ni], xa]
        if hard is not None: parts.append(hard[torch.randint(0, len(hard), (256,))])
        x = torch.cat(parts); y = torch.zeros(len(x)); y[:256] = 1
        x = x + 0.05*torch.randn_like(x)*x.std()
        y_s = y*0.97 + 0.01
        w = torch.ones(len(x)); w[256:] = 2.0
        loss = nn.functional.binary_cross_entropy_with_logits(net(x).squeeze(1), y_s, weight=w)
        opt.zero_grad(); loss.backward(); opt.step(); sched.step()
    if ep % 3 == 2:   # collect the negatives it is most wrong about
        sub = np.sort(np.random.choice(len(acav), 250000, replace=False)); sa = score(acav[sub]); sn = score(Xn.numpy())
        hi = np.argsort(sa)[-12000:]; hn = np.argsort(sn)[-12000:]
        hard = torch.cat([torch.tensor(np.asarray(acav[sub[hi]], dtype=np.float32)), Xn[hn]])
        print(f"epoch {ep+1} loss {loss.item():.3f} | of 250k everyday windows over 0.5: {(sa>0.5).sum()} | val held-out over 0.5: {(score(val_te)>0.5).sum()}", flush=True)
torch.save(net.state_dict(), f"data/net_{HID}_{DROP}.pt")
F = AudioFeatures(inference_framework="onnx", ncpu=4)
def frames_of(path):
    with wave.open(path) as w: x = np.frombuffer(w.readframes(10**9), dtype=np.int16)
    return F.embed_clips(x[None, :], batch_size=1)[0]
def events(scores, thr, need=2):
    """Separate detections: 'need' frames in a row over the threshold, at least 1.5 s apart."""
    n = 0; last = -100; run = 0
    for i, s in enumerate(scores):
        run = run + 1 if s > thr else 0
        if run >= need and i - last > 19: n += 1; last = i
    return n
real = {p.split("/")[-1]: score(windows(frames_of(p), 1)) for p in sorted(glob.glob("/private/tmp/claude-501/-Users-tylerwilson-Desktop-personal-projects-clank/214a6593-e692-454c-9369-f668d6243fca/scratchpad/real/r*.wav"))}
np.save("data/real_scores.npy", real, allow_pickle=True)
print("threshold | held-out voices 20/10/5/0 dB | other TTS engines 20/10/5/0 | false: sound-alikes, noise windows, general per hour | real voice: r02 r03 (want 1, 5), false on 14 min of TV")
for thr in (0.3, 0.5, 0.7, 0.85, 0.95):
    te = [f"{(score(d[f'te_pos_{s}'])>thr).mean()*100:.0f}" for s in (20,10,5,0)]
    kp = [f"{(score(d[f'kp_pos_{s}'])>thr).mean()*100:.0f}" for s in (20,10,5,0)]
    fa_val = events(score(val_te), thr) / (len(val_te)*0.08/3600)
    others = sum(events(s, thr) for n, s in real.items() if n not in ("r02.wav", "r03.wav"))
    print(f"{thr:.2f} | {'/'.join(te)}% | {'/'.join(kp)}% | {(score(d['te_adv'])>thr).mean()*100:.1f}%, {(score(d['te_bg'])>thr).mean()*100:.2f}%, {fa_val:.1f}/h | {events(real['r02.wav'], thr)} {events(real['r03.wav'], thr)}, {others}")
