# MIT License
# Copyright (c) 2023 Sangeon Yong
#
# Permission is hereby granted, free of charge, to any person obtaining a copy
# of this software and associated documentation files (the "Software"), to deal
# in the Software without restriction, including without limitation the rights
# to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
# copies of the Software, and to permit persons to whom the Software is
# furnished to do so, subject to the following conditions:
#
# The above copyright notice and this permission notice shall be included in all
# copies or substantial portions of the Software.
#
# THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
# IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
# FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
# AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
# LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
# OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
# SOFTWARE.

"""Inference architecture from seyong92/phoneme-informed-note-level-singing-transcription.

The published checkpoint uses the same features in its pitch and phoneme branches.
Calculate them once, keeping the original parameter names for strict checkpoint loading.
"""

from __future__ import annotations

import torch
from torch import nn

from functools import lru_cache
import hashlib
from pathlib import Path

WEIGHTS = Path(__file__).resolve().parents[2]/".local-models"/"phoneme.pt"
SHA256 = "e56d1c7438f10afb61bbfe54a856a0355d4556fca6038dc67567fe68930ade17"


class _ConvStack(nn.Module):
    def __init__(self, features: int, size: int, dilation: int = 1) -> None:
        super().__init__()
        self.cnn = nn.Sequential(
            nn.Conv2d(1, size // 16, (3, 3), padding=(dilation, 1), dilation=(dilation, 1)),
            nn.BatchNorm2d(size // 16),
            nn.ReLU(),
            nn.Conv2d(size // 16, size // 16, (3, 3), padding=1),
            nn.BatchNorm2d(size // 16),
            nn.ReLU(),
            nn.MaxPool2d((1, 2)),
            nn.Dropout(0.25),
            nn.Conv2d(size // 16, size // 8, (3, 3), padding=1),
            nn.BatchNorm2d(size // 8),
            nn.ReLU(),
            nn.MaxPool2d((1, 2)),
            nn.Dropout(0.25),
        )
        self.fc = nn.Sequential(nn.Linear((size // 8) * (features // 4), size), nn.Dropout(0.5))

    def forward(self, features: torch.Tensor) -> torch.Tensor:
        result: torch.Tensor = self.fc(self.cnn(features).transpose(1, 2).flatten(-2))
        return result


class _Recurrent(nn.Module):
    def __init__(self, features: int, size: int) -> None:
        super().__init__()
        self.rnn = nn.LSTM(features, size // 2, batch_first=True, bidirectional=True)

    def forward(self, features: torch.Tensor) -> torch.Tensor:
        return self.rnn(features)[0]


class _LanguageModel(nn.Module):
    def __init__(self) -> None:
        super().__init__()
        self.conv_stack = _ConvStack(80, 1024)
        self.rnn = _Recurrent(1024, 1024)
        self.fc = nn.Linear(1024, 39)

    def forward(self, features: torch.Tensor) -> torch.Tensor:
        result: torch.Tensor = self.fc(self.rnn(self.conv_stack(features)))
        return result


class PhonemeNoteModel(nn.Module):
    def __init__(self) -> None:
        super().__init__()
        self.lang_model = _LanguageModel()
        self.pitch_conv_stack = _ConvStack(80, 768, 2)
        self.lang_conv_stack = _ConvStack(38, 768, 2)
        self.pitch_rnn = _Recurrent(768, 768)
        self.lang_rnn = _Recurrent(768, 768)
        self.combined_rnn = _Recurrent(1536, 768)
        self.combined_fc = nn.Linear(768, 3)

    def forward(self, features: torch.Tensor) -> torch.Tensor:
        language = self.lang_model(features).unsqueeze(1)
        pitch = self.pitch_rnn(self.pitch_conv_stack(features))
        language = self.lang_rnn(self.lang_conv_stack(language))
        result: torch.Tensor = self.combined_fc(
            self.combined_rnn(torch.cat([pitch, language], dim=2))
        )
        return result


@lru_cache(maxsize=1)
def load_model():
    with WEIGHTS.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != SHA256:
            raise ValueError("Unexpected phoneme note checkpoint")
        stream.seek(0)
        state = torch.load(stream, map_location="cpu", weights_only=True)["model_state_dict"]
    mel = state["pitch_feat_ext.feat.mel_basis"]
    model = PhonemeNoteModel()
    model.load_state_dict({k: v for k, v in state.items() if "feat_ext." not in k})
    return model.eval().half().cuda(), mel.cuda()


@torch.inference_mode()
def predict(audio):
    """20 ms onset, release and activity probabilities on overlapping CUDA batches."""
    model, mel = load_model()
    signal = torch.as_tensor(audio, device="cuda", dtype=torch.float32)
    spectrum = torch.stft(signal, 1024, hop_length=320, window=torch.hann_window(
        1024, device="cuda"), return_complex=True)
    db = 10*torch.log10((mel @ spectrum.abs().square()).clamp_min(1e-10))
    db = db.clamp_min(db.max()-80).T
    # Evaluate both directions once per block. Discard 1.28 s of context
    # at either side so the recurrent states can settle before each join.
    size, context = 256, 64
    padded = nn.functional.pad(db, (0, 0, context, context+(-len(db)) % size), mode="constant",
                               value=-80)
    windows = padded.unfold(0, size+2*context, size).transpose(1, 2)
    pieces = []
    for batch in windows.split(16):
        prediction = model(batch.unsqueeze(1).contiguous().half())
        pieces.append(prediction[:, context:context+size].reshape(-1, 3))
    return torch.cat(pieces)[:len(db)].float().sigmoid().cpu().numpy()
