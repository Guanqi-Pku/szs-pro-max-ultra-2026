
"""Train a regularized hero-by-mode and side value model on completed league seats."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import torch
from torch import nn
from torch.nn import functional as F


class DraftValue(nn.Module):
    def __init__(self, hero_count, band_count):
        super().__init__()
        self.heroes = nn.Embedding(hero_count, 10)
        self.bands = nn.Embedding(band_count, 6)
        self.combine = nn.Sequential(nn.Linear(16, 24), nn.Tanh(), nn.Linear(24, 1))

    def forward(self, hero, band, base):
        return base + self.combine(torch.cat((self.heroes(hero), self.bands(band)), dim=-1)).squeeze(-1)


def main(args):
    data = json.loads(args.league.read_text(encoding="utf-8"))
    device = torch.device(args.device)
    torch.manual_seed(677)
    heroes = [c["id"] for c in data["characters"]]
    to_hero = {name: index for index, name in enumerate(heroes)}
    bands = [(mode, role) for mode, stats in data["modes"].items() for role in stats["roles"]]
    to_band = {pair: index for index, pair in enumerate(bands)}
    examples = []
    for mode, stats in data["modes"].items():
        for info, counts in stats["byHeroRole"].items():
            hero, role = info.split(":")
            band = stats["roles"][role]
            baseline = band["wins"] / band["n"]
            examples.append((to_hero[hero], to_band[mode, role],
                             counts["wins"] / counts["n"], counts["n"], baseline))
    entries = torch.tensor(examples, dtype=torch.float32, device=device)
    hero, band = entries[:, 0].long(), entries[:, 1].long()
    usable = ((hero * 11 + band * 5) % 13) != 0
    y, n, prior = entries[:, 2], entries[:, 3], entries[:, 4].clamp(.02, .98).logit()
    weight = n.sqrt()
    model = DraftValue(len(heroes), len(bands)).to(device)
    optim = torch.optim.AdamW(model.parameters(), lr=.018, weight_decay=.06)
    for _ in range(150):
        pred = model(hero[usable], band[usable], prior[usable])
        loss = (F.binary_cross_entropy_with_logits(pred, y[usable], reduction="none") * weight[usable]).sum() / weight[usable].sum()
        optim.zero_grad(set_to_none=True)
        loss.backward()
        optim.step()
    with torch.no_grad():
        val = model(hero, band, prior)
        bce = F.binary_cross_entropy_with_logits
        cells = int((~usable).sum())
        model_loss = (bce(val[~usable], y[~usable], reduction="none") * n[~usable]).sum() / n[~usable].sum()
        base_loss = (bce(prior[~usable], y[~usable], reduction="none") * n[~usable]).sum() / n[~usable].sum()
        table = {}
        for (mode, role), band_id in to_band.items():
            distribution = data["modes"][mode]["roles"]
            sample = distribution[role]
            rate = min(.98, max(.02, sample["wins"] / sample["n"]))
            players = torch.arange(len(heroes), dtype=torch.long, device=device)
            roles = torch.full_like(players, band_id)
            probabilities = model(players, roles, torch.full(players.shape, rate, device=device).logit()).sigmoid().tolist()
            table[f"{mode}:{role}"] = dict(zip(heroes, probabilities))
        for mode, stats in data["modes"].items():
            denominator = sum(counts["n"] for counts in stats["roles"].values())
            table[f"{mode}:all"] = {
                h: sum(table[f"{mode}:{r}"][h] * count["n"] / denominator for r, count in stats["roles"].items())
                for h in heroes
            }
    result = {"kind": "draft-value-v1", "training_source": data["ruleSource"], "heroes": len(heroes),
              "cells": len(examples), "held_out_cells": cells, "holdout_prior_bce": base_loss.item(),
              "holdout_learned_bce": model_loss.item(), "table": table,
              "device": torch.cuda.get_device_name(device) if device.type == "cuda" else "CPU"}
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / "draft-value.json").write_text(json.dumps(result, separators=(",", ":")), encoding="utf-8")
    print(json.dumps({k: v for k, v in result.items() if k != "table"}))


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--league", type=Path, default=Path("reports/strength-study.json"))
    p.add_argument("--out", type=Path, default=Path("runtime/ai/checkpoints"))
    p.add_argument("--device", default="cuda")
    main(p.parse_args())

