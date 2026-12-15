import { useEffect, useRef, useState } from 'react';

// 只为缺封面的视频占位。接近视口后挂载一次，保留同一素材首帧及恢复状态。
export default function StoryboardVideoViewport({ children }) {
  const target = useRef(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!globalThis.IntersectionObserver) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        observer.disconnect();
        setVisible(true);
      }
    }, { rootMargin: '80px' });
    observer.observe(target.current);
    return () => observer.disconnect();
  }, []);
  return visible || !globalThis.IntersectionObserver
    ? children
    : <div ref={target} style={{ width: '100%', height: '100%' }} />;
}
