import { useLayoutEffect, useState } from 'react';

export function useCreationPopoverBounds(anchor, panel, open, enabled, width) {
  const [position, setPosition] = useState(null);
  useLayoutEffect(() => {
    if (!open || !enabled) return;
    const measure = () => {
      if (!anchor.current || !panel.current) return;
      const { left, top } = anchor.current.getBoundingClientRect();
      const container = anchor.current.closest('[data-creation-workspace]')?.getBoundingClientRect();
      const minLeft = Math.max(8, (container?.left ?? 0) + 8);
      const maxRight = Math.min(window.innerWidth - 8, (container?.right ?? window.innerWidth) - 8);
      const maxWidth = maxRight - minLeft;
      const availableLeft = maxRight - left - Math.min(width, maxWidth);
      setPosition({
        left: Math.max(minLeft - left, Math.min(0, availableLeft)),
        maxWidth,
        maxHeight: Math.max(72, top - Math.max(0, container?.top ?? 0) - 8),
      });
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [anchor, enabled, open, panel, width]);
  return enabled ? { maxWidth: 'calc(100vw - 16px)', overflowY: 'auto', ...position } : undefined;
}
