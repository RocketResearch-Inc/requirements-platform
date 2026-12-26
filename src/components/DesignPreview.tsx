"use client";

import "@/app/design-preview.css";
import { useLayoutEffect, useState } from "react";
import { RotateCcw, SwatchBook } from "lucide-react";
import {
  defaultLook,
  isLoopback,
  looks,
  lookSummaries,
  parseLook,
  previewKey,
  type Look,
} from "@/lib/design-preview";

function apply(look: Look) {
  const root = document.documentElement;
  if (look === "baseline") delete root.dataset.look;
  else root.dataset.look = look;
}

export function DesignPreview() {
  const [selected, setSelected] = useState<Look | null>(null);
  const [temporary, setTemporary] = useState(false);

  useLayoutEffect(() => {
    if (!isLoopback(location.hostname)) return;
    function restore() {
      try {
        const look = parseLook(localStorage.getItem(previewKey));
        apply(look);
        setSelected(look);
      } catch {
        setTemporary(true);
        setSelected(defaultLook);
        apply(defaultLook);
      }
    }
    function sync(event: StorageEvent) {
      if (event.key === previewKey || event.key === null) restore();
    }
    restore();
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);

  function choose(look: Look) {
    apply(look);
    setSelected(look);
    try {
      if (look === defaultLook) localStorage.removeItem(previewKey);
      else localStorage.setItem(previewKey, look);
      setTemporary(false);
    } catch {
      setTemporary(true);
    }
  }

  if (!selected) return null;
  return (
    <div className="look-picker">
      <label htmlFor="design-preview"><SwatchBook size={16} aria-hidden="true" />Local preview only</label>
      <select
        id="design-preview"
        aria-describedby="design-preview-summary"
        value={selected}
        onChange={(e) => choose(parseLook(e.target.value))}
      >
        {Object.entries(looks).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
      <button type="button" onClick={() => choose(defaultLook)} aria-label="Reset to Town Square">
        <RotateCcw size={14} aria-hidden="true" />Reset
      </button>
      <span id="design-preview-summary" className="look-summary">{lookSummaries[selected]}</span>
      {temporary && <span role="status">Browser storage unavailable. Applies to this page only.</span>}
    </div>
  );
}
