#!/bin/sh
set -eu
mkdir -p /app/models
base=https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models
curl --fail --location --retry 3 --connect-timeout 20 --max-time 180 "$base/face_detection_yunet/face_detection_yunet_2023mar.onnx" -o /app/models/yunet.onnx
curl --fail --location --retry 3 --connect-timeout 20 --max-time 300 "$base/face_recognition_sface/face_recognition_sface_2021dec.onnx" -o /app/models/sface.onnx
# Fail on a Git LFS pointer or an incomplete response.
test "$(wc -c < /app/models/yunet.onnx)" -gt 200000
test "$(wc -c < /app/models/sface.onnx)" -gt 35000000
curl --fail --location --retry 3 https://raw.githubusercontent.com/opencv/opencv_zoo/main/models/face_detection_yunet/LICENSE -o /app/models/YuNet-LICENSE
curl --fail --location --retry 3 https://raw.githubusercontent.com/opencv/opencv_zoo/main/models/face_recognition_sface/LICENSE -o /app/models/SFace-LICENSE
