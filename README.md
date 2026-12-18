# FOVEATOR

**Interactive Human Retinal Foveation, Webcam Eye-Gaze Tracking & Perceptual Scene Memory Lab.**

> **Live Demo:** https://foveator-422792853538.us-central1.run.app *(deployed on Google Cloud Run)*

![Foveator retinal view with perceptual memory reconstruction](docs/retina-memory.webp)

Foveator transforms any image (uploaded, dropped, pasted, or loaded via URL) into a real-time, biologically grounded simulation of the human retina at 60–120 FPS in WebGL2 — exploring how biological vision achieves **~90–96% spatial/chromatic data compression** without sacrificing our continuous perception of the world.

---

## Core Capabilities

### 1. Biologically Grounded Human Retinal Model (WebGL2)
- **Linear-Light 7-Level Gaussian Pyramid**: Separable 9-tap downsampling in linear light (`RGBA16F` with `RGBA8` fallback) with smooth cubic trilinear interpolation — eliminating mipmap blockiness and preserving highlight luminance.
- **Cortical Magnification ($M$-Scaling)**: Eccentricity-dependent spatial acuity modeled on Rovamo & Virsu / Strasburger cortical magnification $M(e) = M_0 / (1 + e / E_2)$ in degrees of visual angle.
- **LMS Opponent Cone & Rod Pathways**: Transforms linear sRGB into Hunt–Pointer–Estevez LMS cone excitations and human opponent channels:
  - **Red–Green ($L - M$)**: Steep parafoveal/perifoveal dropoff ($E_{2,RG} \approx 2.8^\circ$).
  - **Blue–Yellow ($S - \frac{L+M}{2}$)**: More gradual S-cone persistence into near periphery ($E_{2,BY} \approx 7.4^\circ$).
  - **Scotopic Rod Shift (Purkinje Effect)**: Subtle peripheral luminance shift toward rod spectral sensitivity ($V'(\lambda) \approx 498\text{ nm}$).
- **Bouma's Law Radial Crowding**: World-locked, radially elongated receptive-field pooling in peripheral vision with zero temporal swimming.
- **Dual Retinal Screen Geometry Modes (`C` / `V`)**:
  - **Concave Dome (`C`)**: Curves the display around your point of view like the inside of a concave retinal hemisphere / spatial dome, flaring peripheral corners forward around your gaze.
  - **Retinal / V1 Map (`V`)**: Unrolled retinal tissue & cortical foveal magnification barrel projection, compressing peripheral arc length while keeping the fovea 1:1 conformal.
  - Both modes transition smoothly through flat at 60–120 FPS while keeping Perceptual Scene Memory locked to world coordinates.

![Foveator curved spherical retinal screen centered on live fovea](docs/curved-retina.webp)

### 2. Perceptual Scene Memory (Saccadic Reconstruction)
Toggle **Scene Memory** (`M`) to simulate how the brain builds a smooth internal world model across saccades from a fixed observer point of view:
- Gaze at **Point A** → highest foveal resolution & full trichromatic color.
- Shift gaze to **Point B** → **B** becomes the razor-sharp fovea while **A** remains remembered (vivid color and elevated resolution, subtly softer than live foveal peak).
- **Revisit Point A** multiple times → GPU ping-pong consolidation memory raises **A**'s retained acuity ceiling finer and finer and slows its forgetting rate.
- **Neglect Point A** while exploring elsewhere → exponential forgetting + saccadic interference gradually return **A** to standard eccentricity-based foveation.
- **Reset POV (`R`)** → simulates an observer shift, immediately clearing the perceptual memory field.

![Foveator topographic acuity and perceptual memory contour map](docs/memory-map.webp)

### 3. Laptop Camera Eye-Gaze Tracking + Closed-Loop 3-Pass & Free-Flow Calibration
- Powered client-side by **MediaPipe FaceLandmarker** at HD (`1280×720` ideal for MacBook Pro cameras; 478 landmarks including 10 iris landmarks, roll- & eyelid-droop-invariant canthal eye vectors, eye-look blendshapes, and 3D head-pose + camera-distance features) — 100% local in the browser, zero video frames leave your device.
- **One-Euro Velocity-Adaptive Filter + Blink & Spike Suppression**: Smooths micro-jitter during fixations while snapping instantaneously during saccades, freezing gaze during blinks.
- **Closed-Loop 3-Pass Calibration (`Collect → Test & Measure Error → Adaptive Refine`)**: Fits a standardized, LOTO cross-validated dual-axis Ridge Regression + Gaussian RBF residual model, measures honest out-of-sample error on 5 independent held-out cyan targets, plots error vectors, and adaptively places up to 3 refinement rounds in the highest-error screen zones (keeping the strictly best verified model).
- **Free-Flow `Pointer + Gaze` Co-Calibration (`T`)**: Freely scan the actual scene with your pointer while following it with your eyes; velocity-gated fixation/slow-pursuit capture fills a balanced 24-zone spatial grid and continuously refits the model live while showing a converging cyan eye-lock ring — seamlessly feeding into the 3-pass verifier/refiner.

### 4. Flexible Scene Input & SSRF-Safe Image Proxy
- Upload local images, drag & drop files/URLs anywhere, paste from clipboard (`⌘V` / `Ctrl+V`), or load any direct image URL.
- Includes a same-origin `/api/image-proxy` endpoint with DNS-resolved private-IP/metadata SSRF blocking, redirect re-validation, MIME allowlisting, and size/timeout caps so remote images load cleanly into WebGL2 without CORS issues.

---

## Keyboard Shortcuts

| Key | Action |
| --- | --- |
| `Hold Space` | Peek raw uncompressed original |
| `M` | Toggle Perceptual Scene Memory |
| `R` | Reset POV / Clear Scene Memory |
| `G` | Toggle Webcam Eye Gaze |
| `T` | Toggle Free-Flow Pointer + Gaze Co-Calibration |
| `C` | Toggle Concave Dome Screen |
| `V` | Toggle Retinal / V1 Map Projection |
| `1` / `2` / `3` / `4` | Switch Lens (`Retina` / `Memory Map` / `Split` / `Raw`) |
| `H` | Toggle Zen Mode (Hide / Show HUD) |
| `⌘V` / `Ctrl+V` | Paste image or direct image URL |

---

## Local Development

```bash
npm install
npm run dev
```

Run tests and production build:

```bash
npm test
npm run build
npm start
```

## Container & Cloud Run Deployment

```bash
docker build -t foveator .
docker run -p 8080:8080 foveator
```

Deploy directly to Google Cloud Run:

```bash
gcloud run deploy foveator \
  --source . \
  --region us-central1 \
  --allow-unauthenticated \
  --memory 512Mi \
  --port 8080
```
