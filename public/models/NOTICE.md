# Models bundled with the app

## u2netp.onnx

- **What:** U²-Net small (`u2netp`), a salient-object segmentation model. Processing on the phone uses it to cut the scanned object out of each photo (`src/segment.ts`, `src/phone-worker.ts`).
- **Authors:** Xuebin Qin, Zichen Zhang, Chenyang Huang, Masood Dehghan, Osmar R. Zaiane and Martin Jagersand, "U²-Net: Going Deeper with Nested U-Structure for Salient Object Detection", Pattern Recognition 106, 2020. Original weights: https://github.com/xuebinqin/U-2-Net
- **License:** Apache License 2.0 (https://www.apache.org/licenses/LICENSE-2.0), as published by the authors.
- **This file:** the ONNX export distributed by the rembg project (MIT), https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx, unchanged.
- **SHA-256:** `309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8`
- **Size:** 4,574,861 bytes.

It runs entirely on the user's device; no photo is sent anywhere.
