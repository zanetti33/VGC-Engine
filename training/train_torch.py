"""
GPU trainer for the engine's networks (value network and policy prior), with PyTorch.

Reads the same self-play files as scripts/train-value.ts / train-policy.ts and writes the same
JSON weight format (src/nn/mlp.ts), so the bot uses the result unchanged:

    python training/train_torch.py value  --data "data/nn/selfplay-*.jsonl" --out data/nn/value.json
    python training/train_torch.py policy --data "data/nn/policy-*.jsonl"   --out data/nn/policy.json

Uses CUDA when available (an RTX 4060 / 4060 Ti trains these in seconds), otherwise the CPU.
Bigger networks (--hidden 256,128) fit easily in 8 GB, but every extra unit also costs time at
each leaf of the search, which runs on the CPU: measure in the arena before keeping one.

Setup: pip install torch  (see https://pytorch.org for the CUDA build matching your driver)
"""
import argparse
import glob
import json
import math
import random
import re

import torch
from torch import nn

ap = argparse.ArgumentParser()
ap.add_argument("kind", choices=["value", "policy"])
ap.add_argument("--data", required=True)
ap.add_argument("--out", required=True)
ap.add_argument("--hidden", default="")
ap.add_argument("--epochs", type=int, default=0)
ap.add_argument("--lr", type=float, default=1e-3)
ap.add_argument("--l2", type=float, default=1e-4)
ap.add_argument("--batch", type=int, default=0)
ap.add_argument("--lam", type=float, default=0.5, help="value target = lam*result + (1-lam)*search value")
ap.add_argument("--min-iter", type=int, default=None, help="only selfplay-<iter>-<shard>.jsonl from this iteration on")
ap.add_argument("--seed", type=int, default=1)
ap.add_argument("--device", default="auto")
args = ap.parse_args()

dev = torch.device("cuda" if args.device == "auto" and torch.cuda.is_available() else ("cpu" if args.device == "auto" else args.device))
torch.manual_seed(args.seed)
rng = random.Random(args.seed)
print(f"device: {dev}" + (f" ({torch.cuda.get_device_name(0)})" if dev.type == "cuda" else ""))

files = sorted(glob.glob(args.data))
if args.min_iter is not None:
    def it(f):
        m = re.search(r"-(\d+)-\d+\.jsonl$", f)
        return int(m.group(1)) if m else 0
    files = [f for f in files if it(f) >= args.min_iter]
if not files:
    raise SystemExit(f"no files match {args.data}")


def split_games(keys):
    games = sorted(set(keys))
    valid = {g for g in games if rng.random() < 0.15}
    return valid


def build(sizes, linear_out):
    layers = []
    for i in range(len(sizes) - 1):
        lin = nn.Linear(sizes[i], sizes[i + 1])
        nn.init.normal_(lin.weight, 0, math.sqrt(1 / sizes[i]))
        nn.init.zeros_(lin.bias)
        layers.append(lin)
        if i + 2 < len(sizes) or not linear_out:
            layers.append(nn.Tanh())
    return nn.Sequential(*layers)


def export(model, sizes, mean, std, linear_out, path):
    lins = [m for m in model if isinstance(m, nn.Linear)]
    out = {
        "sizes": sizes,
        "w": [l.weight.detach().cpu().double().flatten().tolist() for l in lins],  # [out][in] row-major
        "b": [l.bias.detach().cpu().double().tolist() for l in lins],
        "mean": mean.cpu().double().tolist(),
        "std": std.cpu().double().tolist(),
    }
    if linear_out:
        out["linearOut"] = True
    with open(path, "w") as f:
        json.dump(out, f)
    print(f"saved {path}")


def normalisation(x):
    mean = x.mean(0)
    std = x.std(0, unbiased=False)
    std[std == 0] = 1
    return mean, std


if args.kind == "value":
    xs, ys, zs, keys = [], [], [], []
    for f in files:
        for line in open(f):
            if not line.strip():
                continue
            r = json.loads(line)
            xs.append(r["x"]); ys.append(args.lam * r["z"] + (1 - args.lam) * r["v"]); zs.append(r["z"]); keys.append(f"{f}:{r['g']}")
    valid = split_games(keys)
    vi = [i for i, k in enumerate(keys) if k in valid]
    ti = [i for i, k in enumerate(keys) if k not in valid]
    X = torch.tensor(xs, dtype=torch.float32)
    Y = torch.tensor(ys, dtype=torch.float32)
    Z = torch.tensor(zs, dtype=torch.float32)
    mean, std = normalisation(X[ti])
    Xn = ((X - mean) / std).to(dev)
    Y = Y.to(dev)
    sizes = [X.shape[1]] + [int(h) for h in (args.hidden or "128,64").split(",")] + [1]
    model = build(sizes, False).to(dev)
    opt = torch.optim.Adam(model.parameters(), lr=args.lr, weight_decay=args.l2)
    tI = torch.tensor(ti, device=dev); vI = torch.tensor(vi, device=dev)
    batch = args.batch or 512
    best, best_state = float("inf"), None
    print(f"{len(files)} files, {len(ti)} training / {len(vi)} validation positions, network {sizes}")
    for epoch in range(args.epochs or 60):
        model.train()
        perm = tI[torch.randperm(len(tI), device=dev)]
        for s in range(0, len(perm), batch):
            idx = perm[s:s + batch]
            loss = ((model(Xn[idx]).squeeze(1) - Y[idx]) ** 2).mean()
            opt.zero_grad(); loss.backward(); opt.step()
        model.eval()
        with torch.no_grad():
            v = ((model(Xn[vI]).squeeze(1) - Y[vI]) ** 2).mean().item()
        if v < best:
            best, best_state = v, {k: t.clone() for k, t in model.state_dict().items()}
        if (epoch + 1) % 10 == 0:
            print(f"epoch {epoch + 1}: validation MSE {v:.4f}")
    model.load_state_dict(best_state)
    with torch.no_grad():
        p = model(Xn[vI]).squeeze(1).cpu()
    z = Z[vi]
    dec = z != 0
    acc = ((p[dec].sign() == z[dec].sign()).float().mean().item()) if dec.any() else float("nan")
    print(f"best validation MSE {best:.4f}, winner accuracy {100 * acc:.1f}%")
    export(model, sizes, mean, std, False, args.out)

else:
    groups = []
    for f in files:
        for line in open(f):
            if not line.strip():
                continue
            r = json.loads(line)
            s = sum(r["t"])
            if s <= 0 or len(r["c"]) < 2:
                continue
            groups.append(([r["b"] + c for c in r["c"]], [t / s for t in r["t"]], f"{f}:{r['g']}"))
    valid = split_games([g[2] for g in groups])
    # Pad every decision to the same number of candidates, with a mask.
    C = max(len(g[0]) for g in groups)
    D = len(groups[0][0][0])
    X = torch.zeros(len(groups), C, D)
    T = torch.zeros(len(groups), C)
    M = torch.zeros(len(groups), C, dtype=torch.bool)
    for i, (x, t, _) in enumerate(groups):
        X[i, :len(x)] = torch.tensor(x); T[i, :len(t)] = torch.tensor(t); M[i, :len(x)] = True
    vi = [i for i, g in enumerate(groups) if g[2] in valid]
    ti = [i for i, g in enumerate(groups) if g[2] not in valid]
    mean, std = normalisation(X[ti][M[ti]])
    Xn = ((X - mean) / std).to(dev); T = T.to(dev); M = M.to(dev)
    sizes = [D] + [int(h) for h in (args.hidden or "64").split(",")] + [1]
    model = build(sizes, True).to(dev)
    opt = torch.optim.Adam(model.parameters(), lr=args.lr, weight_decay=args.l2)
    tI = torch.tensor(ti, device=dev); vI = torch.tensor(vi, device=dev)
    batch = args.batch or 64

    def ce(idx):
        z = model(Xn[idx]).squeeze(-1).masked_fill(~M[idx], -1e9)
        return -(T[idx] * torch.log_softmax(z, -1)).sum(-1).mean(), z

    best, best_state = float("inf"), None
    print(f"{len(groups)} decisions ({len(ti)} training / {len(vi)} validation), network {sizes}")
    for epoch in range(args.epochs or 40):
        model.train()
        perm = tI[torch.randperm(len(tI), device=dev)]
        for s in range(0, len(perm), batch):
            loss, _ = ce(perm[s:s + batch])
            opt.zero_grad(); loss.backward(); opt.step()
        model.eval()
        with torch.no_grad():
            v, _ = ce(vI)
        if v.item() < best:
            best, best_state = v.item(), {k: t.clone() for k, t in model.state_dict().items()}
        if (epoch + 1) % 10 == 0:
            print(f"epoch {epoch + 1}: validation cross-entropy {v.item():.4f}")
    model.load_state_dict(best_state)
    with torch.no_grad():
        _, z = ce(vI)
    top = T[vI].argmax(-1)
    for k in (3, 5, 8):
        hit = (z.topk(min(k, C), -1).indices == top.unsqueeze(-1)).any(-1).float().mean().item()
        chance = (torch.clamp(k / M[vI].sum(-1).float(), max=1)).mean().item()
        print(f"search's top play in the prior's top {k}: {100 * hit:.1f}% (chance {100 * chance:.1f}%)")
    export(model, sizes, mean, std, True, args.out)
