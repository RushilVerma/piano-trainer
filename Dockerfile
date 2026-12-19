# The backend (Python, FastAPI) as a Cloudflare Container. CPU only: Cloudflare Containers have no GPU.
# Cloudflare builds this for linux/amd64 when you run `npx wrangler deploy` (Docker must be running).
FROM --platform=linux/amd64 python:3.12

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    TORCH_HOME=/opt/torch \
    PIANO_CLOUD=1

RUN apt-get update \
    && apt-get install -y --no-install-recommends libsndfile1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# CPU-only PyTorch: the default PyPI wheel is the CUDA build, several GB larger, and the image
# has to fit in the instance disk (20 GB).
RUN pip install torch==2.6.0 torchaudio==2.6.0 --index-url https://download.pytorch.org/whl/cpu

# `deno` gives yt-dlp the JavaScript runtime YouTube needs (see backend/youtube.py).
COPY backend/requirements.txt backend/requirements.txt
RUN pip install -r backend/requirements.txt deno

COPY backend backend
COPY frontend frontend

# Put the model weights in the image so a cold start does not download them.
# (Transkun's weights ship inside its pip package.)
RUN python -c "from backend import transcribe as t; t._ensure_bytedance_checkpoint(); \
from demucs.pretrained import get_model; get_model('htdemucs_6s')"

EXPOSE 8000
CMD ["python", "-m", "uvicorn", "backend.app:app", "--host", "0.0.0.0", "--port", "8000"]
