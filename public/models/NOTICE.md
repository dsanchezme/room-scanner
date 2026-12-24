# Models bundled with the app

## u2netp.onnx

- **What:** U²-Net small (`u2netp`), a salient-object segmentation model. Processing on the phone uses it to cut the scanned object out of each photo (`src/segment.ts`, `src/phone-worker.ts`).
- **Authors:** Xuebin Qin, Zichen Zhang, Chenyang Huang, Masood Dehghan, Osmar R. Zaiane and Martin Jagersand, "U²-Net: Going Deeper with Nested U-Structure for Salient Object Detection", Pattern Recognition 106, 2020. Original weights: https://github.com/xuebinqin/U-2-Net
- **License:** Apache License 2.0 (https://www.apache.org/licenses/LICENSE-2.0), as published by the authors.
- **This file:** the ONNX export distributed by the rembg project (MIT), https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx, unchanged.
- **SHA-256:** `309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8`
- **Size:** 4,574,861 bytes.

## magic_touch.tflite

- **What:** MediaPipe MagicTouch, an interactive segmentation model: given a photo and a point, it outlines the object at that point. The capture screen uses it to outline the object the user taps and to follow it (`src/outline-worker.ts`, `src/selection.ts`).
- **Authors:** Valentin Bazarevsky and Ben Hahn, Google (model card dated 13 March 2023: https://storage.googleapis.com/mediapipe-assets/Model%20Card%20MagicTouch.pdf).
- **License:** Apache License 2.0 (https://www.apache.org/licenses/LICENSE-2.0), as stated in the model card.
- **This file:** https://storage.googleapis.com/mediapipe-models/interactive_segmenter/magic_touch/float32/1/magic_touch.tflite, unchanged.
- **SHA-256:** `e24338a717c1b7ad8d159666677ef400babb7f33b8ad60c4d96db4ecf694cd25`
- **Size:** 6,227,884 bytes.

## efficientdet_lite0.tflite

- **What:** EfficientDet-Lite0 (int8), an object detector trained on COCO 2017. Before the user taps, the capture screen uses it to mark common objects in the preview (`src/outline-worker.ts`). Only the boxes are used; no labels are shown.
- **Authors:** Mingxing Tan, Ruoming Pang and Quoc V. Le, "EfficientDet: Scalable and Efficient Object Detection", CVPR 2020; Lite version and conversion by the TensorFlow and MediaPipe teams, Google.
- **License:** Apache License 2.0 (https://www.apache.org/licenses/LICENSE-2.0).
- **This file:** https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/int8/1/efficientdet_lite0.tflite, unchanged.
- **SHA-256:** `0720bf247bd76e6594ea28fa9c6f7c5242be774818997dbbeffc4da460c723bb`
- **Size:** 4,602,795 bytes.

## hand_landmarker.task

- **What:** MediaPipe Hand Landmarker (float16): finds hands in a photo and 21 points on each. When an object is scanned in the hand, the capture screen uses it to take the user's fingers out of the object's outline (`src/outline-worker.ts`, `src/hand-cut.ts`).
- **Authors:** Google (model card "Hand Tracking (Lite/Full) with Fairness", October 2021: https://storage.googleapis.com/mediapipe-assets/Model%20Card%20Hand%20Tracking%20(Lite_Full)%20with%20Fairness%20Oct%202021.pdf).
- **License:** Apache License 2.0 (https://www.apache.org/licenses/LICENSE-2.0), as stated in the model card.
- **This file:** https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task, unchanged.
- **SHA-256:** `fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1`
- **Size:** 7,819,105 bytes.

They run with MediaPipe Tasks for Web (`@mediapipe/tasks-vision` 0.10.35, Apache License 2.0), whose WebAssembly is also served by the app. That version is pinned on purpose: later versions report usage statistics to Google.

They all run entirely on the user's device; no photo is sent anywhere.

## depth-anything-v2-small-uint8.part0, .part1

- **What:** Depth Anything V2 Small, a monocular depth model: from one photo it gives each pixel a value that orders it from near to far (a relative inverse depth). The photo depth test (`src/views/photo-depth-test.ts`, `src/depth-worker.ts`) fits those values to ARCore's hit tests to measure in meters, on phones whose ARCore gives no depth.
- **Authors:** Lihe Yang, Bingyi Kang, Zilong Huang, Zhen Zhao, Xiaogang Xu, Jiashi Feng and Hengshuang Zhao, "Depth Anything V2", NeurIPS 2024. Original weights: https://github.com/DepthAnything/Depth-Anything-V2
- **License:** Apache License 2.0 (https://www.apache.org/licenses/LICENSE-2.0). The Small model is Apache-2.0 per the authors' README; the Base, Large and Giant models are CC-BY-NC-4.0 and are not used.
- **This file:** the 8-bit quantized ONNX export by the onnx-community on Hugging Face, https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/main/onnx/model_uint8.onnx, unchanged, cut in two parts (Cloudflare Pages serves files up to 25 MiB). The app joins the parts in order and checks the result's SHA-256 before using it.
- **SHA-256 (joined):** `fcf51f1b230362b28690bb9d1809bf0431f29cad20534e3f589bd7285547f20d`
- **Size (joined):** 27,258,801 bytes.

## Depth Anything 3 (not served by the app)

- **What:** Depth Anything 3 Small and Base, which give several photos of one place a depth map each. The depth test with several photos (`src/views/multi-view-test.ts`) downloads the chosen one from Hugging Face the first time it runs; no copy is kept in this repository or on the app's site.
- **License:** Apache License 2.0 (https://www.apache.org/licenses/LICENSE-2.0) for these two sizes.
- **Files:** the ONNX exports by the onnx-community, https://huggingface.co/onnx-community/depth-anything-v3-small and https://huggingface.co/onnx-community/depth-anything-v3-base, unchanged. The exact revisions, sizes and SHA-256 are in `src/multi-view-model.ts` and are checked before use.
