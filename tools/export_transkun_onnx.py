"""Export Transkun's neural network to ONNX so a browser can run it (onnxruntime-web).

  python tools/export_transkun_onnx.py OUTPUT_DIR

Needs the packages already used by the desktop app (torch, torchaudio, transkun) plus `onnx` and
`onnxruntime`, and a recent torch: with torch 2.6 the export stops at `aten::diag_embed`, which only newer
versions can export (the community export below used torch 2.13, onnx 1.22, onnxruntime 1.27). Writes into OUTPUT_DIR:
  transkun.onnx        featuresBatch [1,T,229,6] -> S [T,T,90] (interval scores), ctx [90,T,256]
  transkun-heads.onnx  attr [N,768] -> velLogits [N,128], ofRaw [N,4]
  melfilters.json      the mel filterbank, only the non-zero part of each filter
  windows.f32          the 6 analysis windows, [6,4096] float32 little-endian

What is NOT in the ONNX files (torch.fft and the semi-CRF Viterbi decoding cannot be exported) is
re-implemented in frontend/js/transkun/. Transkun is by Yujia Yan, Frank Cwitkowitz and Zhiyao Duan
(MIT licence, https://github.com/Yujia-Yan/Skipping-The-Frame-Level). The 5-D attention workaround below
follows the community export at https://huggingface.co/TuesdayCrowd/transkun-onnx (MIT).
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F


def load_model():
    import moduleconf
    import transkun

    pre = Path(transkun.__file__).parent / "pretrained"
    cm = moduleconf.parseFromFile(str(pre / "2.0.conf"))
    model = cm["Model"].module.TransKun(conf=cm["Model"].config)
    ckpt = torch.load(str(pre / "2.0.pt"), map_location="cpu")
    model.load_state_dict(ckpt["best_state_dict" if "best_state_dict" in ckpt else "state_dict"], strict=False)
    model.eval()
    torch.set_grad_enabled(False)
    return model


def patch_attention():
    """The backbone calls scaled_dot_product_attention on 5-D tensors; the ONNX exporter only takes 4-D.
    Folding the two leading dimensions together is mathematically identical."""
    original = F.scaled_dot_product_attention

    def sdpa(q, k, v, *args, **kwargs):
        if q.ndim == 5:
            b, x, h, n, d = q.shape
            flat = lambda t: t.reshape(b * x, h, n, d)
            return original(flat(q), flat(k), flat(v), *args, **kwargs).reshape(b, x, h, n, d)
        return original(q, k, v, *args, **kwargs)

    F.scaled_dot_product_attention = sdpa
    torch.nn.functional.scaled_dot_product_attention = sdpa

    # Gradient checkpointing is only for training and cannot be traced by older torch versions: call through.
    import torch.utils.checkpoint as ckpt
    ckpt.checkpoint = lambda fn, *args, **kwargs: fn(*args)
    ckpt.checkpoint_sequential = lambda fns, segments, x, *args, **kwargs: (
        [x := f(x) for f in (fns.children() if hasattr(fns, "children") else fns)] and x)


class Main(torch.nn.Module):
    def __init__(self, m):
        super().__init__()
        self.backbone, self.scorer = m.backbone, m.scorer
        self.register_buffer("outputIndices", torch.tensor(m.targetMIDIPitch))

    def forward(self, features):
        ctx = self.backbone(features, outputIndices=self.outputIndices)   # [1, 90, T, 256]
        scores, _ = self.scorer(ctx)                                       # [T, T, 1, 90]; the skip score is 0
        return scores.flatten(-2, -1), ctx.squeeze(0)                      # [T, T, 90], [90, T, 256]


class Heads(torch.nn.Module):
    def __init__(self, m):
        super().__init__()
        self.vel, self.of = m.velocityPredictor, m.refinedOFPredictor

    def forward(self, attr):
        return self.vel(attr), self.of(attr)


def export(out: Path):
    import onnxruntime as ort

    out.mkdir(parents=True, exist_ok=True)
    torch.manual_seed(0)
    model = load_model()
    patch_attention()

    main, heads = Main(model).eval(), Heads(model).eval()
    feat = torch.randn(1, 64, 229, 6)
    main_path, heads_path = out / "transkun.onnx", out / "transkun-heads.onnx"
    torch.onnx.export(main, (feat,), str(main_path), opset_version=17, input_names=["featuresBatch"],
                      output_names=["S", "ctx"], dynamic_axes={"featuresBatch": {1: "T"}, "S": {0: "T", 1: "T"}, "ctx": {1: "T"}})
    attr = torch.randn(7, 768)
    torch.onnx.export(heads, (attr,), str(heads_path), opset_version=17, input_names=["attr"],
                      output_names=["velLogits", "ofRaw"], dynamic_axes={"attr": {0: "N"}, "velLogits": {0: "N"}, "ofRaw": {0: "N"}})

    # The exported graphs must give the PyTorch answers, also for a length they were not traced with.
    for t in (64, 150):
        x = torch.randn(1, t, 229, 6)
        s_t, c_t = main(x)
        s_o, c_o = ort.InferenceSession(str(main_path), providers=["CPUExecutionProvider"]).run(None, {"featuresBatch": x.numpy()})
        print(f"T={t}: S max|diff| {np.abs(s_t.numpy() - s_o).max():.2e}, ctx max|diff| {np.abs(c_t.numpy() - c_o).max():.2e}")
        assert np.abs(s_t.numpy() - s_o).max() < 1e-3 and np.abs(c_t.numpy() - c_o).max() < 1e-3
    v_t, o_t = heads(attr)
    v_o, o_o = ort.InferenceSession(str(heads_path), providers=["CPUExecutionProvider"]).run(None, {"attr": attr.numpy()})
    print(f"heads: vel max|diff| {np.abs(v_t.numpy() - v_o).max():.2e}, of max|diff| {np.abs(o_t.numpy() - o_o).max():.2e}")
    assert np.abs(v_t.numpy() - v_o).max() < 1e-3 and np.abs(o_t.numpy() - o_o).max() < 1e-3

    # Front-end constants
    ext = model.framewiseFeatureExtractor
    fb = ext.freq2mels.numpy().astype(np.float32)                                    # [2049, 229]
    spec = ext.spectrogramExtractor
    wins = torch.cat([spec.win.unsqueeze(0), spec.winGen.get().t()], dim=0).numpy().astype("<f4")  # [6, 4096]
    wins.tofile(out / "windows.f32")
    start, end, weights = [], [], []
    for m in range(fb.shape[1]):
        nz = np.nonzero(fb[:, m])[0]
        lo, hi = (int(nz[0]), int(nz[-1]) + 1) if len(nz) else (0, 0)
        start.append(lo); end.append(hi); weights.extend(float(w) for w in fb[lo:hi, m])
    (out / "melfilters.json").write_text(json.dumps({"nFreq": fb.shape[0], "nMels": fb.shape[1], "start": start, "end": end,
                                                    "weights": weights}, separators=(",", ":")))
    for name in ("transkun.onnx", "transkun-heads.onnx", "melfilters.json", "windows.f32"):
        print(f"  {name}: {os.path.getsize(out / name) / 1e6:.2f} MB")


if __name__ == "__main__":
    export(Path(sys.argv[1] if len(sys.argv) > 1 else "transkun-onnx"))
