"""Optional offline CPU segmentation. Read 320x320 RGB and return an 8-bit mask."""
import sys

import numpy as np
import onnxruntime as ort

def main():
    raw = sys.stdin.buffer.read(320 * 320 * 3)
    pixels = np.frombuffer(raw, dtype=np.uint8).reshape(320, 320, 3).astype(np.float32)
    pixels /= max(float(pixels.max()), 1.0)
    pixels -= np.array([0.485, 0.456, 0.406], dtype=np.float32)
    pixels /= np.array([0.229, 0.224, 0.225], dtype=np.float32)
    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    options.inter_op_num_threads = 1
    options.log_severity_level = 3
    session = ort.InferenceSession(sys.argv[1], options, providers=['CPUExecutionProvider'])
    result = session.run([session.get_outputs()[0].name], {
        session.get_inputs()[0].name: pixels.transpose(2, 0, 1)[None]
    })[0].reshape(320, 320)
    lo, hi = float(result.min()), float(result.max())
    if not np.isfinite(result).all() or hi - lo < 0.05:
        raise ValueError('No confident foreground')
    mask = (result - lo) / (hi - lo)
    sys.stdout.buffer.write(np.round(mask * 255).astype(np.uint8).tobytes())

if __name__ == '__main__':
    main()
