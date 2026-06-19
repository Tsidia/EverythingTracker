import { useEffect } from 'react';

// Publishes the current visual viewport rect as CSS variables on the root
// element so fixed/sticky chrome can follow the user when they pinch-zoom.
// At scale 1 with no pan the values are 0/100vw/100vh, so this is a no-op
// for normal use.
export function useVisualViewportFollow() {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const root = document.documentElement;
    const update = () => {
      root.style.setProperty('--vv-x', `${vv.offsetLeft}px`);
      root.style.setProperty('--vv-y', `${vv.offsetTop}px`);
      root.style.setProperty('--vv-w', `${vv.width}px`);
      root.style.setProperty('--vv-h', `${vv.height}px`);
    };
    update();
    vv.addEventListener('scroll', update);
    vv.addEventListener('resize', update);
    return () => {
      vv.removeEventListener('scroll', update);
      vv.removeEventListener('resize', update);
    };
  }, []);
}
