# Fine-tuning the scanner's text recognition

The scanner reads text with RapidOCR's `PP-OCRv6_rec_small` model. These scripts fine-tune that same
model on lines from our own declarations, so it reads this form's print (and the values the printer
runs over the blue pre-printed labels) better, then measure the result before it is used.

Nothing here runs in production. A trained model only reaches the scanner by copying its `.onnx` file
into `scanner/` and passing it to `build_converter(rec_model=...)`, after `evaluate.py` shows it
loses nothing.

## Setup (once)

```powershell
py -3.11 -m venv scanner/training/.venv
git clone --depth 1 https://github.com/PaddlePaddle/PaddleOCR.git scanner/training/PaddleOCR
scanner/training/.venv/Scripts/python -m pip install paddlepaddle paddle2onnx onnxruntime==1.32.0 -r scanner/training/PaddleOCR/requirements.txt
# paddle2onnx 2.1 fails to load next to Paddle 3.3 on Windows; convert with Paddle 3.1.1 in its own venv:
py -3.11 -m venv scanner/training/work/convert-venv
scanner/training/work/convert-venv/Scripts/python -m pip install paddlepaddle==3.1.1 paddle2onnx packaging
# Training weights of the model the scanner runs:
curl -o scanner/training/work/pretrained/PP-OCRv6_small_rec_pretrained.pdparams https://paddle-model-ecology.bj.bcebos.com/paddlex/official_pretrained_model/PP-OCRv6_small_rec_pretrained.pdparams
```

`PaddleOCR/` and `work/` are not committed: `work/` holds crops of customer documents.

## Steps

1. **Dataset.** `node scripts/export-ocr-dataset.mjs` writes `input/ocr-dataset/` (not committed): every
   scanned document saved to a register row, with that row's reviewed values as the answers. A fixed
   quarter of the documents (by id) is the **test** set and is never trained on.
   `input/ocr-dataset/corrections.json` fixes register values found to be wrong against the document.
2. **Baseline.** `scanner/.venv/Scripts/python scanner/evaluate.py input/ocr-dataset` scores the scanner as
   deployed. Keep `results/default.json` to compare against.
3. **Lines.** `scanner/.venv/Scripts/python scanner/training/build_crops.py input/ocr-dataset` cuts the
   training documents into line images. Confident plain lines train as read; value lines and lines
   with non-Latin characters need a person.
4. **Review.** Open `work/review.html`, type what each image actually says (only the value, where it is
   printed over a label), tick "skip" for unreadable lines, press Save and move the downloaded
   `reviewed.json` into `work/`. This is what the model learns the hard cases from.
5. **Training set.** `scanner/training/.venv/Scripts/python scanner/training/prepare_training.py input/ocr-dataset`
   adds synthetic overprints (real blue labels with real black values printed over them) and writes
   `work/train_data/` and `work/finetune_v6.yml`.
6. **Train.** On Google Colab (free T4): upload `work/kenzol-ocr-bundle.zip` to a Drive folder
   `kenzol-ocr`, open `colab_train.ipynb` in Colab and Run all; it saves checkpoints to Drive, resumes
   after a disconnect, and leaves `result.zip` there to unzip into `scanner/training/`. Delete the Drive
   folder afterwards (it holds document crops). Rebuild the zip after re-running prepare_training.py.
   Or on a Compute Engine GPU (needs a GPU quota, which this project was refused): `bash scanner/training/gpu_train.sh` (Git Bash) creates a temporary GPU machine
   in me-central2 (Dammam; me-central1 has no GPUs), uploads the lines, trains, exports, brings back
   `work/output/v6/` and `work/export/v6_tuned/`, and deletes the machine. The project needs a GPU
   quota (`GPUS_ALL_REGIONS`) of at least 1; a new project has 0.
   Locally, from `scanner/training/PaddleOCR`: `..\.venv\Scripts\python tools\train.py -c ..\work\finetune_v6.yml`,
   but on a 16-core laptop CPU one step of 32 lines took about 110 s (about 6 hours an epoch).
7. **Export.** Run the `export_model.py` line here, on CPU, even if the GPU machine exported too:
   paddle2onnx refuses a model exported on a GPU ("unsupported operators").
   ```powershell
   cd scanner/training/PaddleOCR
   ..\.venv\Scripts\python tools\export_model.py -c ..\work\finetune_v6.yml -o Global.pretrained_model=..\work\output\v6\best_accuracy Global.save_inference_dir=..\work\export\v6_tuned
   cd ..\work\export
   ..\convert-venv\Scripts\python -c "import paddle, paddle2onnx; paddle2onnx.export('v6_tuned/inference.json', 'v6_tuned/inference.pdiparams', save_file='v6_tuned.onnx', opset_version=14)"
   cd ..\..
   .venv\Scripts\python onnx_tools.py embed work\export\v6_tuned.onnx PaddleOCR\ppocr\utils\dict\ppocrv6_dict.txt
   .venv\Scripts\python onnx_tools.py compare ..\.venv\Lib\site-packages\rapidocr\models\PP-OCRv6_rec_small.onnx work\export\v6_tuned.onnx
   ```
8. **Measure.** `scanner/.venv/Scripts/python scanner/evaluate.py input/ocr-dataset --rec-model scanner/training/work/export/v6_tuned.onnx --split test`,
   then `--compare default v6_tuned`. Use the model only if it is better on the test documents and
   worse on none.

## What we know so far (29 Nov 2026, 47 labelled documents)

| Recognition model | Labelled values right |
| --- | --- |
| PP-OCRv6 small (deployed) | 483/491 (98.4%) |
| en PP-OCRv5 mobile | 474/491 (96.5%) |
| latin PP-OCRv5 mobile | 470/491 (95.7%) |

The off-the-shelf English and Latin models are worse on these forms, so fine-tuning starts from the
deployed model. The export path is checked: the PP-OCRv6 training weights, exported and converted,
read 200 of 200 lines exactly as RapidOCR's model does.

First fine-tune (29 Nov 2026, Colab T4, 30 epochs, 7,740 lines incl. 757 reviewed and 1,500
synthetic): line accuracy on the validation documents rose from 89% to 96%, but on the 10 test
documents it scored 103/105 values against the deployed model's 104/105. It lost TYPE on 3dc80275,
reading the overprinted "Export" as `odx3`, where the deployed model's `Exopot` was rescued by the
fuzzy match. Not deployed. Try again with more labelled documents.

On Windows, PaddleOCR skips the last batch of each training and evaluation loop (`tools/program.py`);
with one-batch lists nothing is evaluated.
