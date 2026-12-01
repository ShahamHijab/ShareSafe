"use client";

import { PointerEvent, useEffect, useRef, useState } from "react";
import { PenIcon } from "@/components/Icons";
import { detectionTitle, type Detection, type Rect } from "@/lib/types";

type Props = {
  src: string;
  name: string;
  detections: Detection[];
  onToggle: (id: string) => void;
  onAddBox: (rect: Rect) => void;
  loading?: boolean;
  loadingLabel?: string;
};

/** One image with tap-to-toggle detection boxes and a draw-a-box mode. Same interaction as the single-image tool. */
export function ImageReviewStage({ src, name, detections, onToggle, onAddBox, loading, loadingLabel }: Props) {
  const imageRef = useRef<HTMLImageElement>(null);
  const origin = useRef<{ x: number; y: number } | null>(null);
  const [manual, setManual] = useState(false);
  const [draft, setDraft] = useState<Rect | null>(null);
  const [, setSize] = useState(0);

  useEffect(() => {
    setManual(false); setDraft(null); origin.current = null;
    const image = imageRef.current;
    if (!image) return;
    const observer = new ResizeObserver(() => setSize(image.getBoundingClientRect().width));
    observer.observe(image);
    return () => observer.disconnect();
  }, [src]);

  function point(event: PointerEvent<HTMLDivElement>) {
    const image = imageRef.current;
    const b = image?.getBoundingClientRect();
    if (!image || !b || !b.width || !b.height) return null;
    return {
      x: Math.max(0, Math.min(image.naturalWidth, ((event.clientX - b.left) * image.naturalWidth) / b.width)),
      y: Math.max(0, Math.min(image.naturalHeight, ((event.clientY - b.top) * image.naturalHeight) / b.height)),
    };
  }
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (!manual) return;
    const p = point(e); if (!p) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    origin.current = p; setDraft({ x: p.x, y: p.y, width: 0, height: 0 });
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (!manual || !origin.current) return;
    const p = point(e); if (!p) return;
    const o = origin.current;
    setDraft({ x: Math.min(o.x, p.x), y: Math.min(o.y, p.y), width: Math.abs(p.x - o.x), height: Math.abs(p.y - o.y) });
  };
  const up = (e: PointerEvent<HTMLDivElement>) => {
    if (!manual || !origin.current) return;
    const p = point(e); const o = origin.current; origin.current = null; setDraft(null);
    if (!p) return;
    const rect = { x: Math.min(o.x, p.x), y: Math.min(o.y, p.y), width: Math.abs(p.x - o.x), height: Math.abs(p.y - o.y) };
    if (rect.width < 4 || rect.height < 4) return;
    onAddBox(rect); setManual(false);
  };

  const image = imageRef.current;
  const sx = image && image.clientWidth && image.naturalWidth ? image.clientWidth / image.naturalWidth : 1;
  const sy = image && image.clientHeight && image.naturalHeight ? image.clientHeight / image.naturalHeight : 1;

  return (
    <section className="card stage-card">
      <div className="card-bar">
        <span className="file-name" title={name}>{name}</span>
        <button className={`btn ${manual ? "btn-on" : "btn-soft"}`} onClick={() => { setManual((v) => !v); setDraft(null); origin.current = null; }} disabled={loading}>
          <PenIcon /> {manual ? "Drag on the image…" : "Draw a box"}
        </button>
      </div>
      <div className={`image-stage ${manual ? "draw-mode" : ""}`} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} style={{ touchAction: manual ? "none" : "auto" }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img ref={imageRef} src={src} alt={`${name}, being reviewed for redaction`} draggable={false} onLoad={() => setSize(imageRef.current?.getBoundingClientRect().width ?? 0)} />
        {detections.map((d) => (
          <button type="button" key={d.id}
            aria-label={`${d.selected ? "Selected" : "Unselected"} ${detectionTitle(d)}: ${d.text}. Click to toggle redaction.`}
            title={`${detectionTitle(d)}: ${d.text}`}
            onPointerDown={(e) => { if (manual) e.stopPropagation(); }}
            onClick={() => { if (!manual) onToggle(d.id); }}
            className={`redaction-overlay ${d.selected ? "is-selected" : "is-unselected"}`}
            style={{ left: d.rect.x * sx, top: d.rect.y * sy, width: Math.max(d.rect.width * sx, 2), height: Math.max(d.rect.height * sy, 2), pointerEvents: manual ? "none" : "auto" }} />
        ))}
        {draft && <div className="redaction-overlay draft-overlay" style={{ left: draft.x * sx, top: draft.y * sy, width: draft.width * sx, height: draft.height * sy }} />}
        {loading && <div className="scan-overlay"><div className="spinner" /><strong>{loadingLabel ?? "Scanning…"}</strong></div>}
      </div>
    </section>
  );
}
