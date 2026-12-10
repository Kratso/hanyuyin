# 汉语音 hanyuyin

Read a Mandarin Chinese text aloud and get feedback on your **tones**, **tone sandhi** and **sounds**
(initials and finals). It is a static site: everything, including speech analysis, runs in your
browser, so it can be hosted on GitHub Pages and your voice never leaves your device.

## How it works

1. **Expected reading.** The text is split into phrases (at punctuation) and words
   (`Intl.Segmenter`). [`pinyin-pro`](https://github.com/zh-lx/pinyin-pro) gives the dictionary
   reading of each character, then a sandhi pass (`src/text/analyze.ts`) works out how it is
   actually said:
   - 3rd-tone sandhi over runs of 3rd tones, including across words (我很好 → wó hén hǎo).
     Within a word the 2nd tone is required; across a word boundary a low half-3rd is also
     accepted, as long as two 3rd tones never end up next to each other.
   - 一 and 不 tone changes, with ordinals, numbers and 看一看 / 是不是 patterns.
   - Neutral (light) tones: particles, suffixes, reduplication and a list of words that are
     conventionally light.
   - Erhua (一点儿 → yì diǎnr).
   - 3rd tone realisation: at the end of a phrase both the full dipping 214 and the low
     (often creaky) half-3rd 21 are accepted; mid-phrase the half-3rd is expected and a full
     dip is accepted with a warning.
2. **Tones.** Pitch is tracked with YIN (`src/audio/pitch.ts`) and mapped to a 1–5 scale of
   *your own* voice range. Each syllable's contour is compared with tone templates; creaky
   voice (pitch tracking dropping out at low pitch) counts as evidence for a low 3rd tone,
   not as an error (`src/score/tone.ts`).
3. **Sounds.** A small wav2vec2 phone classifier (Charsiu, Mandarin, 40 MB) is downloaded in
   the background on first visit and cached. The recording is force-aligned to the expected
   initials and finals, which gives exact syllable boundaries, a goodness-of-pronunciation
   score per initial and final, and a second opinion on tone (`src/asr/`).
   Until the model has loaded, tones are checked with a model-free syllable splitter
   and you can re-check sounds for the same recording once it is ready.

## Development

```sh
npm install
npm run dev      # local dev server
npm test         # sandhi rules, pitch tracking, tone classification, alignment
npm run build    # static site in dist/
```

Pushing to `main` deploys to GitHub Pages via `.github/workflows/deploy.yml`
(Settings → Pages → Source: GitHub Actions).

## Credits

- Mandarin phone model: [Charsiu](https://github.com/lingjzhu/charsiu) (MIT, © 2021 jzhu),
  ONNX export from [charsiu-js](https://huggingface.co/mnaoizyyy/charsiu-js-models) (MIT).
  `public/models/vocab_zh.json` and the pinyin-to-phone tables in `src/asr/phones.ts` come from
  charsiu / charsiu-js.
- Neutral-tone word lists in `src/text/neutralWords.ts` are adapted from
  [PaddleSpeech](https://github.com/PaddlePaddle/PaddleSpeech) (Apache License 2.0,
  © 2021 PaddlePaddle Authors).
- [onnxruntime-web](https://github.com/microsoft/onnxruntime) (MIT),
  [pinyin-pro](https://github.com/zh-lx/pinyin-pro) (MIT).
