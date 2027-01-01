/* Depth cut-outs for the TV's 3D art.
   For a background picture, this finds the subject (usually the creature) and makes a copy of the
   picture with everything but the subject see-through, with a soft shadow under it. The TV lays that
   copy over a darker, softer copy of the whole picture and moves the two at different speeds, so the
   subject stands out in front, like a phone's photo depth effect.

   The subject is found by MediaPipe's interactive segmenter (vendor/mediapipe, Apache 2.0), told to
   look at the middle of the picture, where the creature usually is. Its files (about 16 MB) load the
   first time the TV needs them. Where they can't load, or a picture can't be read, nothing is cut and
   the plain 3D art stays. One result is kept per picture for the session. */
(function (root) {
  "use strict";
  const cache = new Map();
  let segP = null;

  function segmenter() {
    if (!segP) {
      const base = new URL("vendor/mediapipe/", document.baseURI).href;
      segP = import(base + "vision_bundle.mjs").then(async (mp) => {
        const files = await mp.FilesetResolver.forVisionTasks(base + "wasm");
        return mp.InteractiveSegmenter.createFromOptions(files, {
          baseOptions: { modelAssetPath: base + "magic_touch.tflite", delegate: "CPU" },
          outputCategoryMask: false, outputConfidenceMasks: true,
        });
      });
      segP.catch(() => {});
    }
    return segP;
  }
  function load(url) {
    return new Promise((res, rej) => {
      const im = new Image();
      im.crossOrigin = "anonymous";
      im.onload = () => res(im);
      im.onerror = () => rej(new Error("image"));
      im.src = url;
    });
  }
  // Runs one at a time, so several panels loading together don't fight over the segmenter.
  let queue = Promise.resolve();
  function maskOf(seg, im) {
    const run = () => {
      // the picture goes in through a canvas, so one the page can't read fails here and not inside the model
      const W = Math.min(640, im.naturalWidth), H = Math.round(im.naturalHeight * W / im.naturalWidth);
      const c = document.createElement("canvas"); c.width = W; c.height = H;
      const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(im, 0, 0, W, H); x.getImageData(0, 0, 1, 1);
      const tries = [[0.5, 0.45], [0.5, 0.38], [0.5, 0.55]];
      for (const [kx, ky] of tries) {
        const r = seg.segment(c, { keypoint: { x: kx, y: ky } });
        const m = r.confidenceMasks && r.confidenceMasks[0];
        if (!m) { if (r.close) r.close(); continue; }
        const q = Float32Array.from(m.getAsFloat32Array()), w = m.width, h = m.height;
        if (r.close) r.close();
        let cover = 0; for (let i = 0; i < q.length; i++) cover += q[i] > 0.5 ? 1 : 0;
        cover /= q.length;
        if (cover > 0.05 && cover < 0.88) return { q, w, h, src: c };
      }
      return null;
    };
    const p = queue.then(run, run);
    queue = p.catch(() => null);
    return p;
  }
  function cutout(m) {
    const { w, h, src } = m, W = src.width, H = src.height;
    const mc = document.createElement("canvas"); mc.width = w; mc.height = h;
    const mx = mc.getContext("2d"), md = mx.createImageData(w, h);
    for (let i = 0; i < m.q.length; i++) {
      const t = Math.min(1, Math.max(0, (m.q[i] - 0.3) / 0.4));
      md.data[i * 4] = md.data[i * 4 + 1] = md.data[i * 4 + 2] = 255; md.data[i * 4 + 3] = Math.round(t * t * (3 - 2 * t) * 255);
    }
    mx.putImageData(md, 0, 0);
    const cut = document.createElement("canvas"); cut.width = W; cut.height = H;
    const cx = cut.getContext("2d");
    cx.filter = "brightness(1.12) saturate(1.2) contrast(1.06)";
    cx.drawImage(src, 0, 0);
    cx.filter = "blur(" + Math.max(0.6, W / 700) + "px)";   // a soft edge, so the cut doesn't look pasted on
    cx.globalCompositeOperation = "destination-in";
    cx.drawImage(mc, 0, 0, W, H);
    // the shadow goes under the subject, so it looks lifted off the picture behind it
    const out = document.createElement("canvas"); out.width = W; out.height = H;
    const ox = out.getContext("2d");
    ox.shadowColor = "rgba(0,0,0,.92)"; ox.shadowBlur = W * 0.04; ox.shadowOffsetY = W * 0.02;
    ox.drawImage(cut, 0, 0);
    ox.shadowColor = "transparent";
    ox.drawImage(cut, 0, 0);
    return new Promise((res) => out.toBlob((b) => res(b ? URL.createObjectURL(b) : null), "image/png"));
  }

  // A promise of the cut-out's address, or null where the picture can't be cut.
  function cut(url) {
    if (!url) return Promise.resolve(null);
    if (!cache.has(url)) {
      cache.set(url, Promise.all([segmenter(), load(url)])
        .then(([seg, im]) => maskOf(seg, im))
        .then((m) => (m ? cutout(m) : null))
        .catch(() => null));
    }
    return cache.get(url);
  }

  root.MTGDepth = { cut };
})(typeof window !== "undefined" ? window : globalThis);
