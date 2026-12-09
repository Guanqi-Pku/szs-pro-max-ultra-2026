
"""Train the decision tree's learned intent, target, option and value heads."""
from __future__ import annotations

import argparse
import copy
import datetime as dt
import json
import math
import pathlib
import time

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

WIDTH = 32
FAMILIES = 12


class DecisionTree(nn.Module):
    def __init__(self, state_dim: int, action_dim: int):
        super().__init__()
        self.layers = nn.ModuleDict({
            "state": nn.Linear(state_dim, WIDTH),
            "gate": nn.Linear(WIDTH, FAMILIES),
            "context": nn.Linear(WIDTH, WIDTH),
            "candidate": nn.Linear(action_dim, WIDTH),
            "leaf": nn.Linear(WIDTH, 1),
            "target": nn.Linear(12, FAMILIES),
            "value": nn.Linear(WIDTH, 1),
        })

    def forward(self, views, actions, family, prior):
        layers = self.layers
        belief = layers["state"](views).tanh()
        gate = layers["gate"](belief).float()
        context = layers["context"](belief).unsqueeze(1)
        leaves = layers["leaf"]((layers["candidate"](actions) + context).tanh()).squeeze(-1).float()
        branch = layers["target"](actions[:, :, 67:79]).float()
        index = family.clamp_min(0)
        targets = branch.gather(-1, index.unsqueeze(-1)).squeeze(-1)
        logits = 1.5 * prior + gate.gather(1, index) + .5 * targets + leaves
        return logits.masked_fill(family < 0, -1e9), gate, layers["value"](belief).squeeze(-1).float()


class Corpus:
    def __init__(self, directory: pathlib.Path, device: torch.device, terminal_only: bool = False):
        self.manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
        manifest = self.manifest
        self.state_dim = manifest["state"]
        self.action_dim = manifest["action"]
        self.k = manifest["candidates"]
        self.stride = manifest["floats"]
        self.size = sum(shard["rows"] for shard in manifest["shards"])
        self.dtype = torch.float16 if device.type == "cuda" else torch.float32
        self.metadata = np.empty((self.size, 8), dtype=np.float32)
        self.samples = torch.empty((self.size, self.stride - 8), dtype=self.dtype, device=device)
        offset = 0
        for shard in manifest["shards"]:
            block = np.fromfile(directory / shard["filename"], dtype="<f4").reshape(-1, self.stride)
            if len(block) != shard["rows"] or not np.isfinite(block).all():
                raise ValueError(f"Invalid binary shard {shard['filename']}")
            self.samples[offset:offset + len(block)].copy_(torch.from_numpy(block[:, :-8]))
            self.metadata[offset:offset + len(block)] = block[:, -8:]
            offset += len(block)
        game = self.metadata[:, 4].astype(np.int64)
        hold = game % 11 == 0
        self.device = device
        eligible = self.metadata[:, 3] >= .5 if terminal_only else np.ones(game.size, dtype=bool)
        self.train = torch.from_numpy(np.flatnonzero(~hold & eligible)).to(device)
        self.validation = torch.from_numpy(np.flatnonzero(hold & eligible)).to(device)
        self.targets = torch.from_numpy(self.metadata[:, :4].copy()).to(device)

    def batch(self, indices):
        rows = self.samples[indices]
        view = rows[:, :self.state_dim]
        alternatives = rows[:, self.state_dim:].reshape(-1, self.k, self.action_dim + 2)
        actions = alternatives[:, :, :self.action_dim]
        prior = alternatives[:, :, self.action_dim].float()
        family = alternatives[:, :, self.action_dim + 1].long()
        meta = self.targets[indices]
        return view, actions, family, prior, meta


def to_json(model, manifest, record):
    layers = {}
    for name, layer in model.layers.items():
        layers[name] = {
            "in": layer.in_features, "out": layer.out_features,
            "w": layer.weight.detach().cpu().flatten().tolist(),
            "b": layer.bias.detach().cpu().tolist(),
        }
    return {
        "version": manifest["version"], "state": manifest["state"], "action": manifest["action"],
        "families": FAMILIES, "checkpoint": record["name"], "layers": layers,
    }


def group_loss(gate, family, labels):
    visible = torch.zeros_like(gate)
    visible.scatter_add_(1, family.clamp_min(0), (family >= 0).float())
    intent = family.gather(1, labels.unsqueeze(1)).squeeze(1)
    return F.cross_entropy(gate.masked_fill(visible == 0, -1e9), intent)


@torch.no_grad()
def validate(model, corpus, device, batch):
    model.eval()
    total = np.zeros(9, dtype=np.float64)
    for ix in corpus.validation.split(batch):
        with torch.autocast(device.type, dtype=torch.bfloat16, enabled=device.type == "cuda"):
            views, actions, family, prior, meta = corpus.batch(ix)
            logits, gates, value = model(views, actions, family, prior)
            labels = torch.zeros_like(meta[:, 0], dtype=torch.long)
            predicted = logits.argmax(1)
            available = torch.zeros_like(gates).scatter_add_(1, family.clamp_min(0), (family >= 0).float())
            intent = gates.masked_fill(available == 0, -1e9).argmax(1)
            if corpus.manifest.get("compare"):
                favored = logits.gather(1, meta[:, :1].long()).squeeze(1)
                rejected = logits.gather(1, meta[:, 2:3].long()).squeeze(1)
                weight = meta[:, 3]
                pair_correct = ((favored > rejected).float() * weight).sum()
                pair_loss = (F.softplus(rejected - favored) * weight).sum()
            else:
                weight = torch.zeros_like(meta[:, 3])
                pair_correct = pair_loss = weight.sum()
            block = torch.stack((
                F.cross_entropy(logits, labels, reduction="sum"),
                F.binary_cross_entropy_with_logits(value, meta[:, 1], reduction="sum"),
                (predicted == labels).sum(),
                ((value.sigmoid() - meta[:, 1]) ** 2).sum(),
                (gates.argmax(1) == family[:, 0]).sum(),
                (intent == family[:, 0]).sum(),
                pair_correct, pair_loss, weight.sum(),
            ))
        total += block.detach().cpu().numpy()
    n = len(corpus.validation)
    metrics = dict(zip(["policy_nll", "value_bce", "teacher_top1", "value_brier",
                        "raw_intent_top1", "legal_intent_top1"], (total[:6] / max(1, n)).tolist()))
    if total[8] > 0:
        metrics.update(pair_accuracy=float(total[6] / total[8]), pair_nll=float(total[7] / total[8]))
    return metrics


def train(args):
    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    device = torch.device(args.device)
    if device.type == "cuda" and not torch.cuda.is_available():
        raise RuntimeError("CUDA was requested but is unavailable")
    if device.type == "cpu":
        torch.set_num_threads(min(12, torch.get_num_threads()))
    torch.set_float32_matmul_precision("high")
    if (args.terminal_only or args.residual_pairs) and args.stage != "preference":
        raise ValueError("Terminal and residual options apply to preference training")
    corpus = Corpus(args.data, device, args.terminal_only)
    if not len(corpus.train) or not len(corpus.validation):
        raise ValueError("The corpus needs training and validation matches")
    if (args.stage == "preference") != bool(corpus.manifest.get("compare")):
        raise ValueError("Preference training requires a counterfactual data manifest")
    net = DecisionTree(corpus.state_dim, corpus.action_dim).to(device)
    reference = None
    if args.init:
        with torch.serialization.safe_globals([torch.torch_version.TorchVersion]):
            data = torch.load(args.init, map_location=device, weights_only=True)
        net.load_state_dict(data["model"])
        if args.stage == "rl":
            reference = copy.deepcopy(net).requires_grad_(False).eval()
    if args.stage == "rl" and reference is None:
        raise ValueError("Self-play fine-tuning needs a checkpoint")
    optimizer = torch.optim.AdamW(net.parameters(), lr=args.lr, weight_decay=0.02, fused=device.type == "cuda")
    cuda = device.type == "cuda"
    record = {
        "name": args.name, "stage": args.stage, "device": torch.cuda.get_device_name(device) if cuda else "CPU",
        "torch": str(torch.__version__), "cuda": torch.version.cuda,
        "started": dt.datetime.now(dt.timezone.utc).isoformat(),
        "training_rows": len(corpus.train), "validation_rows": len(corpus.validation),
        "matches": sum(shard["finished"] for shard in corpus.manifest["shards"]),
        "optimized_rows": int((corpus.metadata[:, 3] > 0).sum()),
        "parameters": sum(p.numel() for p in net.parameters()), "seed": args.seed,
        "batch": args.batch, "lr": args.lr, "epochs": [],
        "terminal_only": args.terminal_only, "residual_pairs": args.residual_pairs, "anchor": args.anchor,
    }
    args.out.mkdir(parents=True, exist_ok=True)
    start = time.monotonic()
    best_score = math.inf
    best = None
    for epoch in range(1, args.epochs + 1):
        net.train()
        order = corpus.train[torch.randperm(len(corpus.train), device=device)]
        losses = torch.zeros(4, device=device)
        n = 0
        for ix in order.split(args.batch):
            optimizer.zero_grad(set_to_none=True)
            with torch.autocast(device.type, dtype=torch.bfloat16, enabled=cuda):
                view, action, family, prior, meta = corpus.batch(ix)
                logits, gate, value = net(view, action, family, prior)
                teacher = torch.zeros_like(meta[:, 0], dtype=torch.long)
                critic = F.binary_cross_entropy_with_logits(value, meta[:, 1])
                imitation = F.cross_entropy(logits, teacher)
                auxiliary = group_loss(gate, family, teacher)
                policy = imitation
                if reference is not None:
                    with torch.no_grad():
                        old_logits, _, old_value = reference(view, action, family, prior)
                    temperature = corpus.manifest["temperature"]
                    logmix = F.log_softmax(logits / temperature, dim=1)
                    previous = F.softmax(old_logits / temperature, dim=1)
                    selection = meta[:, 0].long()
                    logp = logmix.gather(1, selection.unsqueeze(1)).squeeze(1)
                    advantage = meta[:, 1] - old_value.sigmoid()
                    mask = meta[:, 3]
                    ratio = (logp - meta[:, 2]).clamp(-4, 4).exp()
                    clipped = ratio.clamp(.86, 1.14)
                    reward = (torch.minimum(ratio * advantage, clipped * advantage) * mask).sum() / mask.sum().clamp_min(1)
                    kl = F.kl_div(logmix, previous, reduction="batchmean")
                    policy = -reward + args.anchor * kl + .10 * imitation
                if args.stage == "preference":
                    pair_scores = logits - 1.5 * prior if args.residual_pairs else logits
                    chosen = pair_scores.gather(1, meta[:, 0].long().unsqueeze(1)).squeeze(1)
                    rejected = pair_scores.gather(1, meta[:, 2].long().unsqueeze(1)).squeeze(1)
                    advantage = meta[:, 3]
                    pair = (F.softplus(-(chosen - rejected)) * advantage).sum() / advantage.sum().clamp_min(1)
                    policy = pair + args.anchor * imitation
                loss = policy + .30 * critic + .10 * auxiliary
            loss.backward()
            nn.utils.clip_grad_norm_(net.parameters(), 2.0)
            optimizer.step()
            count = ix.numel()
            losses += torch.stack((loss.detach(), policy.detach(), critic.detach(), auxiliary.detach())) * count
            n += count
        metrics = validate(net, corpus, device, args.batch)
        line = dict(zip(["loss", "policy", "critic", "intent"], (losses / max(1, n)).cpu().tolist()))
        line.update(metrics, epoch=epoch, elapsed=round(time.monotonic() - start, 2))
        record["epochs"].append(line)
        print(json.dumps(line, ensure_ascii=False), flush=True)
        score = metrics["policy_nll"] + .22 * metrics["value_bce"]
        if args.stage == "preference":
            score = metrics["pair_nll"] + .15 * metrics["policy_nll"]
        if args.stage == "rl" or score < best_score:
            best = {key: val.detach().cpu().clone() for key, val in net.state_dict().items()}
            best_score = score
            record["export_epoch"] = epoch
    net.load_state_dict(best)
    record["seconds"] = round(time.monotonic() - start, 2)
    if cuda:
        record["peak_gpu_mib"] = round(torch.cuda.max_memory_allocated(device) / 2 ** 20, 1)
    path = args.out / args.name
    torch.save({"model": net.state_dict(), "record": record,
                "state_dim": corpus.state_dim, "action_dim": corpus.action_dim}, str(path) + ".pt")
    pathlib.Path(str(path) + ".json").write_text(json.dumps(to_json(net, corpus.manifest, record), separators=(",", ":")), encoding="utf-8")
    pathlib.Path(str(path) + ".metrics.json").write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({k:v for k,v in record.items() if k != "epochs"}, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=pathlib.Path, required=True)
    parser.add_argument("--out", type=pathlib.Path, default=pathlib.Path("runtime/ai/checkpoints"))
    parser.add_argument("--name", required=True)
    parser.add_argument("--stage", choices=("teacher", "rl", "preference"), default="teacher")
    parser.add_argument("--init", type=pathlib.Path)
    parser.add_argument("--device", default="cuda")
    parser.add_argument("--epochs", type=int, default=8)
    parser.add_argument("--batch", type=int, default=512)
    parser.add_argument("--lr", type=float, default=.0015)
    parser.add_argument("--anchor", type=float, default=.45)
    parser.add_argument("--terminal-only", action="store_true")
    parser.add_argument("--residual-pairs", action="store_true")
    parser.add_argument("--seed", type=int, default=4060)
    train(parser.parse_args())

