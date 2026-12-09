
"""Check exported Node and CUDA decisions from the same observation batches."""
import argparse
import importlib.util
import json
import time
from pathlib import Path

import torch

file = Path(__file__).with_name("train-decision-tree.py")
spec = importlib.util.spec_from_file_location("tree_training", file)
training = importlib.util.module_from_spec(spec)
spec.loader.exec_module(training)

p = argparse.ArgumentParser(description=__doc__)
p.add_argument("checkpoint", type=Path)
p.add_argument("--input", type=Path, default=Path("runtime/ai/parity.json"))
p.add_argument("--report", type=Path, default=Path("reports/ai-runtime-validation.json"))
p.add_argument("--device", default="cuda")
args = p.parse_args()
device = torch.device(args.device)
with torch.serialization.safe_globals([torch.torch_version.TorchVersion]):
    export = torch.load(args.checkpoint, map_location=device, weights_only=True)
net = training.DecisionTree(export["state_dim"], export["action_dim"]).to(device).eval()
net.load_state_dict(export["model"])
rows = json.loads(args.input.read_text(encoding="utf-8"))
fixtures = rows["input"]
n = len(fixtures)
k = max(len(row["options"]) for row in fixtures)
observation = torch.tensor([row["observation"] for row in fixtures], device=device)
options = torch.zeros(n, k, export["action_dim"], device=device)
family = torch.full((n, k), -1, dtype=torch.long, device=device)
prior = torch.zeros(n, k, device=device)
expected = torch.full((n, k), -1e9, device=device)
for index, row in enumerate(fixtures):
    size = len(row["options"])
    options[index, :size] = torch.tensor([o["features"] for o in row["options"]], device=device)
    prior[index, :size] = torch.tensor([o["prior"] for o in row["options"]], device=device)
    family[index, :size] = torch.tensor([o["family"] for o in row["options"]], device=device)
    expected[index, :size] = torch.tensor(row["logits"], device=device) + 1.5 * prior[index, :size]
if device.type == "cuda":
    torch.backends.cuda.matmul.allow_tf32 = False
with torch.inference_mode():
    logits, _, value = net(observation, options, family, prior)
    action_error = (logits - expected).abs().max().item()
    value_error = (value.sigmoid() - torch.tensor([r["value"] for r in fixtures], device=device)).abs().max().item()
    if action_error > 1e-4 or value_error > 1e-4:
        raise RuntimeError(f"Tensor export parity failed: policy={action_error}, value={value_error}")
    for _ in range(15):
        net(observation, options, family, prior)
    if device.type == "cuda":
        torch.cuda.synchronize()
    start = time.perf_counter()
    for _ in range(125):
        net(observation, options, family, prior)
    if device.type == "cuda":
        torch.cuda.synchronize()
    batch_ms = (time.perf_counter() - start) / 125 * 1000
rows["info"].update(gpu=torch.cuda.get_device_name(device) if device.type == "cuda" else "CPU",
                    compared_states=n, max_policy_error=action_error, max_value_error=value_error,
                    cuda_batch_ms=batch_ms,
                    peak_mib=torch.cuda.max_memory_allocated(device) / (1024 ** 2) if device.type == "cuda" else None)
args.report.parent.mkdir(parents=True, exist_ok=True)
args.report.write_text(json.dumps(rows["info"], ensure_ascii=False, indent=2), encoding="utf-8")
print(json.dumps(rows["info"], ensure_ascii=False))

