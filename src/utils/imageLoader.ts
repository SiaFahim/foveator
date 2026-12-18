export interface LoadedSceneImage {
  image: HTMLImageElement;
  label: string;
  sourceUrl?: string;
}

function decodeImageElement(src: string, crossOrigin?: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (crossOrigin) {
      img.crossOrigin = crossOrigin;
    }
    img.decoding = 'async';
    img.onload = () => {
      if (img.naturalWidth === 0 || img.naturalHeight === 0) {
        reject(new Error('Image has invalid zero dimensions.'));
        return;
      }
      resolve(img);
    };
    img.onerror = () => reject(new Error('Failed to decode image source.'));
    img.src = src;
  });
}

export async function loadImageFromFile(file: File): Promise<LoadedSceneImage> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Please choose a valid image file (PNG, JPG, WebP, or AVIF).');
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const image = await decodeImageElement(objectUrl);
    return {
      image,
      label: file.name.replace(/\.[^.]+$/, '') || 'Uploaded Image',
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function loadImageFromUrl(rawInput: string, labelOverride?: string): Promise<LoadedSceneImage> {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error('Enter an image URL first.');
  }

  // Local bundled scene path or data URL
  if (trimmed.startsWith('/') || trimmed.startsWith('data:image/')) {
    const image = await decodeImageElement(trimmed);
    return {
      image,
      label: labelOverride || 'Scene',
      sourceUrl: trimmed,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Please enter a valid http:// or https:// image URL.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// image links are supported.');
  }

  const derivedName =
    labelOverride ||
    decodeURIComponent(parsed.pathname.split('/').pop() || parsed.hostname)
      .replace(/\.[^.]+$/, '')
      .slice(0, 36) ||
    parsed.hostname;

  // 1. Attempt direct CORS fetch first (fast path for CORS-enabled image hosts)
  try {
    const direct = await decodeImageElement(parsed.toString(), 'anonymous');
    return {
      image: direct,
      label: derivedName,
      sourceUrl: parsed.toString(),
    };
  } catch {
    // 2. Fallback to same-origin SSRF-protected optical image proxy
  }

  const proxyUrl = `/api/image-proxy?url=${encodeURIComponent(parsed.toString())}`;
  const response = await fetch(proxyUrl);
  if (!response.ok) {
    let reason = `Unable to fetch remote image (HTTP ${response.status}).`;
    try {
      const json = (await response.json()) as { error?: string };
      if (json.error) reason = json.error;
    } catch {
      // Keep default reason
    }
    throw new Error(reason);
  }

  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  try {
    const image = await decodeImageElement(objectUrl);
    return {
      image,
      label: derivedName,
      sourceUrl: parsed.toString(),
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
