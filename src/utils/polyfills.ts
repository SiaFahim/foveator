/**
 * Feature-detected progressive enhancements following modern web platform patterns:
 * - Conditional polyfills for <input type="checkbox" switch> and Popover API
 * - Top-layer exit transition helper for browsers lacking overlay/discrete display transitions
 * - Light-dismiss fallback for <dialog closedby="any">
 * - Roving-tabindex fallback for focusgroup="toolbar wrap"
 */

export function initFeatureDetectedPolyfills(): void {
  if (typeof window === 'undefined') return;

  if (!('switch' in HTMLInputElement.prototype)) {
    void import('input-switch-polyfill/input-switch-polyfill.css');
    void import('input-switch-polyfill');
  }

  if (!Object.hasOwn(HTMLElement.prototype, 'popover')) {
    void import('@oddbird/popover-polyfill');
  }
}

let cachedDisplayTransitionSupport: boolean | undefined;

function canTransitionDisplay(): boolean {
  if (cachedDisplayTransitionSupport !== undefined) {
    return cachedDisplayTransitionSupport;
  }
  if (!window.CSS?.supports?.('transition-behavior', 'allow-discrete') || !document.body) {
    return false;
  }
  const probe = document.createElement('div');
  probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
  document.body.appendChild(probe);
  void getComputedStyle(probe).display;
  probe.style.display = 'none';
  cachedDisplayTransitionSupport = getComputedStyle(probe).display === 'block';
  probe.remove();
  return cachedDisplayTransitionSupport;
}

export function supportsTopLayerExit(): boolean {
  return Boolean(window.CSS?.supports?.('overlay', 'auto') && canTransitionDisplay());
}

export async function closeDialogSmoothly(dialog: HTMLDialogElement | null): Promise<void> {
  if (!dialog || !dialog.open) return;

  if (!supportsTopLayerExit()) {
    dialog.setAttribute('data-closing', '');
    const animations = dialog.getAnimations({ subtree: true });
    if (animations.length > 0) {
      await Promise.race([
        Promise.allSettled(animations.map((a) => a.finished)),
        new Promise((r) => setTimeout(r, 400)),
      ]);
    }
    if (!dialog.hasAttribute('data-closing')) return;
    dialog.removeAttribute('data-closing');
  }

  if (dialog.open) {
    dialog.close();
  }
}

export function attachDialogLightDismissFallback(
  dialog: HTMLDialogElement,
  onCloseRequest: () => void
): () => void {
  if ('closedBy' in HTMLDialogElement.prototype) {
    return () => {};
  }

  const isOutside = (e: PointerEvent): boolean => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };

  let pressedOutside = false;
  const handleDown = (e: PointerEvent) => {
    pressedOutside = isOutside(e);
  };
  const handleUp = (e: PointerEvent) => {
    if (pressedOutside && isOutside(e)) {
      onCloseRequest();
    }
    pressedOutside = false;
  };

  dialog.addEventListener('pointerdown', handleDown);
  dialog.addEventListener('pointerup', handleUp);

  return () => {
    dialog.removeEventListener('pointerdown', handleDown);
    dialog.removeEventListener('pointerup', handleUp);
  };
}

export function attachToolbarRovingFallback(toolbar: HTMLElement): () => void {
  if ('focusGroup' in HTMLElement.prototype) {
    return () => {};
  }

  const getItems = () =>
    Array.from(
      toolbar.querySelectorAll<HTMLElement>(
        'button:not([hidden]), input:not([hidden]), [tabindex]:not([hidden])'
      )
    ).filter((el) => el.offsetParent !== null);

  const syncTabStops = (activeEl?: HTMLElement) => {
    const items = getItems();
    if (items.length === 0) return;
    const target = activeEl && items.includes(activeEl) ? activeEl : items[0];
    items.forEach((el) => {
      el.tabIndex = el === target ? 0 : -1;
    });
  };

  syncTabStops();

  const onFocusIn = (e: FocusEvent) => {
    const target = e.target as HTMLElement | null;
    if (target) {
      const items = getItems();
      if (items.includes(target)) {
        syncTabStops(target);
      }
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const items = getItems();
    if (items.length === 0) return;
    const current = document.activeElement as HTMLElement | null;
    const idx = current ? items.indexOf(current) : -1;
    if (idx === -1) return;

    const vertical = toolbar.getAttribute('aria-orientation') === 'vertical';
    const rtl = getComputedStyle(toolbar).direction === 'rtl';

    let nextIdx: number | null = null;
    if (!vertical && e.key === 'ArrowRight') {
      nextIdx = (idx + (rtl ? -1 : 1) + items.length) % items.length;
    } else if (!vertical && e.key === 'ArrowLeft') {
      nextIdx = (idx + (rtl ? 1 : -1) + items.length) % items.length;
    } else if (vertical && e.key === 'ArrowDown') {
      nextIdx = (idx + 1) % items.length;
    } else if (vertical && e.key === 'ArrowUp') {
      nextIdx = (idx - 1 + items.length) % items.length;
    } else if (e.key === 'Home') {
      nextIdx = 0;
    } else if (e.key === 'End') {
      nextIdx = items.length - 1;
    }

    if (nextIdx !== null) {
      e.preventDefault();
      const next = items[nextIdx];
      syncTabStops(next);
      next.focus();
    }
  };

  toolbar.addEventListener('focusin', onFocusIn);
  toolbar.addEventListener('keydown', onKeyDown);

  return () => {
    toolbar.removeEventListener('focusin', onFocusIn);
    toolbar.removeEventListener('keydown', onKeyDown);
  };
}
