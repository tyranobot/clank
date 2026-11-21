import sys, io, wave, pickle, random, time, numpy as np
from scipy.signal import resample_poly
from piper import PiperVoice, SynthesisConfig
voice = PiperVoice.load("piper/en_US-libritts_r-medium.onnx")
N_SPK = voice.config.num_speakers; print("speakers", N_SPK, "rate", voice.config.sample_rate)
def say(text, spk, rng):
    cfg = SynthesisConfig(speaker_id=spk, length_scale=rng.uniform(0.75, 1.35), noise_scale=rng.uniform(0.4, 0.9), noise_w_scale=rng.uniform(0.5, 1.0))
    b = io.BytesIO()
    with wave.open(b, "wb") as w: voice.synthesize_wav(text, w, cfg)
    b.seek(0)
    with wave.open(b) as w: x = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16)
    return resample_poly(x.astype(np.float32), 320, 441).astype(np.int16)
POS = ["Hey Clank.", "Hey, Clank.", "Hey Clank!", "hey clank", "Hey Clank?", "Hey Clank,"]
ADV = ["Hey Frank.", "Hey Hank.", "Hey Blake.", "Hey Clint.", "Hey Clark.", "Hey Claire.", "Hey plank.", "Hey, thanks.", "Hey, clean.", "Hey clown.", "Hey Siri.", "Hey there.", "Hey Google.", "Hey Jack.",
       "Clank.", "A clank.", "The clank.", "Blank.", "Thank you.", "Hey.", "Hey, can you", "Hey, come here.", "Hey Clay.", "Hey, class.", "Hey Lance.", "Hey Blanca.", "Okay, thanks.", "Say thanks.", "Hey Kyle.", "Hey, look.",
       "Take a plank.", "They clanked.", "Hey, clap.", "Hey Craig.", "Hey gang.", "Hey, link.", "A blank check.", "Hay bale.", "Hey you.", "Hey man.", "Hey Glenn.", "Hey Yank.", "Hey, crank it.", "He drank.", "Hey bank.", "Hey Quinn."]
kind, count, seed = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
rng = random.Random(seed); out = []; t = time.time()
for i in range(count):
    spk = rng.randrange(N_SPK)
    text = rng.choice(POS if kind == "pos" else ADV)
    out.append((spk, text, say(text, spk, rng)))
pickle.dump(out, open(f"data/{kind}_{seed}.pkl", "wb")); print(kind, len(out), f"{time.time()-t:.0f}s", np.mean([len(x[2]) for x in out])/16000)
