"use client";

import { type ImgHTMLAttributes, type ReactElement, useEffect, useRef, useState } from "react";

// The browser can preload several screens worth of lazy images, including every
// hidden frame of the demo. Wait until the containing block is near the viewport.
export function NearbyPhoto(props: ImgHTMLAttributes<HTMLImageElement>): ReactElement {
  const marker = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!marker.current || !("IntersectionObserver" in window)) {
      setVisible(true);
      return;
    }

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        observer.disconnect();
        setVisible(true);
      },
      { rootMargin: "80px 260px" },
    );

    observer.observe(marker.current);

    return () => observer.disconnect();
  }, []);

  const image = <img {...props} decoding="async" loading={visible ? "eager" : "lazy"} />;

  return visible ? (
    image
  ) : (
    <>
      <span className="photo-trigger" aria-hidden="true" ref={marker} />
      <noscript>{image}</noscript>
    </>
  );
}
