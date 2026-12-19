"""Download the model weights that are not shipped inside their pip packages.

The desktop installer (desktop/setup.ps1) runs this once so the first song does not wait for downloads
(Transkun's weights come with its pip package). Run from the project folder:
  python -m backend.prefetch_models
"""
from . import transcribe as tx


def main() -> None:
    tx._ensure_bytedance_checkpoint()
    from demucs.pretrained import get_model

    get_model("htdemucs_6s")
    tx.log("model weights are in place")


if __name__ == "__main__":
    main()
