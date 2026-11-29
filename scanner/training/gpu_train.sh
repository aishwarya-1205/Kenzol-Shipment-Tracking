#!/usr/bin/env bash
# Fine-tune on a temporary Google Cloud GPU machine and bring the result back.
#
#     bash scanner/training/gpu_train.sh [zone]
#
# zone: me-central2-a (Dammam, NVIDIA L4; the default) or me-west1-b (Tel Aviv, NVIDIA T4). The
# scanner's own region, me-central1, has no GPUs.
#
# The machine gets the training lines (crops of customer documents), the pretrained weights and
# work/finetune_v6.yml, trains, exports, and is deleted when this script ends, also on failure or
# Ctrl+C. Google also deletes it itself after 6 hours, should this script die without cleaning up.
# Results land in work/output/v6/ (checkpoint, train.log) and work/export/v6_tuned/ (for the
# ONNX conversion in README step 7).
#
# Needs: gcloud signed in, a GPU quota of at least 1 (GPUS_ALL_REGIONS), and prepare_training.py run.
set -euo pipefail

PROJECT=${PROJECT:-project-410827a6-10a5-4b76-91a}
ZONE=${1:-me-central2-a}
NAME=kenzol-ocr-train
HERE=$(cd "$(dirname "$0")" && pwd)
COMMIT=$(git -C "$HERE/PaddleOCR" rev-parse HEAD)  # the same PaddleOCR the config was written for

case $ZONE in
  me-west1-*) MACHINE=(--machine-type=n1-standard-8 --accelerator=type=nvidia-tesla-t4,count=1) ;;
  *)          MACHINE=(--machine-type=g2-standard-8) ;;  # comes with one L4
esac
G=(--project="$PROJECT" --zone="$ZONE")

for f in work/finetune_v6.yml work/train_data/train_list.txt work/pretrained/PP-OCRv6_small_rec_pretrained.pdparams; do
  [[ -f $HERE/$f ]] || { echo "missing $f (run prepare_training.py first)"; exit 1; }
done

TMP=$(mktemp -d)
cleanup() {
  echo "Deleting $NAME..."
  gcloud compute instances delete "$NAME" "${G[@]}" --quiet 2>/dev/null || true
  rm -rf "$TMP"
}
trap cleanup EXIT

echo "Packing training data..."
tar -czf "$TMP/bundle.tgz" -C "$HERE" work/crops work/synthetic work/train_data work/finetune_v6.yml \
  work/pretrained/PP-OCRv6_small_rec_pretrained.pdparams gpu_remote.sh

echo "Creating $NAME in $ZONE..."
gcloud compute instances create "$NAME" "${G[@]}" "${MACHINE[@]}" \
  --image-family=common-cu129-ubuntu-2204-nvidia-580 --image-project=deeplearning-platform-release \
  --boot-disk-size=100GB --maintenance-policy=TERMINATE --metadata=install-nvidia-driver=True \
  --max-run-duration=6h --instance-termination-action=DELETE

for i in $(seq 30); do
  gcloud compute ssh "$NAME" "${G[@]}" --command=true --quiet >/dev/null 2>&1 && break
  echo "waiting for the machine ($i)..."; sleep 20
done

gcloud compute scp "$TMP/bundle.tgz" "$NAME":bundle.tgz "${G[@]}" --quiet
gcloud compute ssh "$NAME" "${G[@]}" --quiet --command="tar -xzf bundle.tgz gpu_remote.sh && (nohup bash gpu_remote.sh $COMMIT > job.log 2>&1 &)"

echo "Training; progress every 2 minutes:"
while true; do
  sleep 120
  state=$(gcloud compute ssh "$NAME" "${G[@]}" --quiet --command="tail -n 2 job.log; test -f DONE && echo @@DONE; test -f FAILED && echo @@FAILED" 2>/dev/null || true)
  echo "$state" | grep -v '^@@'
  [[ $state == *@@DONE* ]] && break
  if [[ $state == *@@FAILED* ]]; then
    gcloud compute scp "$NAME":job.log "$HERE/work/gpu_job.log" "${G[@]}" --quiet || true
    echo "Training failed; log in work/gpu_job.log"; exit 1
  fi
done

gcloud compute scp "$NAME":result.tgz "$TMP/result.tgz" "${G[@]}" --quiet
gcloud compute scp "$NAME":job.log "$HERE/work/gpu_job.log" "${G[@]}" --quiet
tar -xzf "$TMP/result.tgz" -C "$HERE"
echo "Done: work/output/v6/best_accuracy.pdparams and work/export/v6_tuned/. Next: README step 7."
