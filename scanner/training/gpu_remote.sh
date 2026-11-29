#!/usr/bin/env bash
# Runs on the GPU machine gpu_train.sh creates; not meant to be run by hand.
# $1: the PaddleOCR commit the training config was written for.
set -euo pipefail
trap 'echo "FAILED at line $LINENO"; touch ~/FAILED' ERR
cd ~
mkdir -p job && tar -xzf bundle.tgz -C job && cd job

echo "== setup"
sudo DEBIAN_FRONTEND=noninteractive apt-get update -q
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -q python3-venv libgl1 libglib2.0-0 git
for i in $(seq 60); do nvidia-smi >/dev/null 2>&1 && break; echo "waiting for the GPU driver"; sleep 10; done
nvidia-smi
python3 -m venv venv
venv/bin/pip install -q --upgrade pip
venv/bin/pip install -q paddlepaddle-gpu==3.3.1 -i https://www.paddlepaddle.org.cn/packages/stable/cu126/
git init -q PaddleOCR && cd PaddleOCR
git fetch -q --depth 1 https://github.com/PaddlePaddle/PaddleOCR.git "$1" && git checkout -q FETCH_HEAD
../venv/bin/pip install -q -r requirements.txt
../venv/bin/python -c "import paddle; paddle.utils.run_check()"

echo "== train"
../venv/bin/python tools/train.py -c ../work/finetune_v6.yml \
  -o Global.use_gpu=True Train.loader.num_workers=4 Eval.loader.num_workers=2

echo "== export"
../venv/bin/python tools/export_model.py -c ../work/finetune_v6.yml \
  -o Global.pretrained_model=../work/output/v6/best_accuracy Global.save_inference_dir=../work/export/v6_tuned
cd ..
tar -czf ~/result.tgz work/output/v6/best_accuracy.* work/output/v6/train.log work/export/v6_tuned
touch ~/DONE
echo "== done"
