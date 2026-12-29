import { useEffect, useState } from "react";
import "./capture-import.css";

export type PhotoPack = { label: string; files: File[] };

function LocalPreview({ file }: { file: File }) {
  const [failed, setFailed] = useState(false);
  const [src, setSrc] = useState("");
  useEffect(() => {
    const url = URL.createObjectURL(file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  // Some desktop browsers cannot decode a HEIC until the upload conversion.
  if (failed) return <small>No preview</small>;
  return src && <img src={src} loading="lazy" alt="" onError={() => setFailed(true)} />;
}

export function CaptureSelection({ pack, selected, onSelect, onClear, existing = false }: {
  pack: PhotoPack;
  selected: File[];
  onSelect: (files: File[]) => void;
  onClear: () => void;
  existing?: boolean;
}) {
  return <div className="capture-selection">
    <strong>{pack.label}</strong>
    <p>{existing
      ? "Compare with your saved photos below. Select only missing photos to avoid duplicates."
      : "Selected photos will upload privately after you save this listing. The first selection becomes the cover."}</p>
    <div>
      {pack.files.map((file, i) => <label key={file.name}>
        <LocalPreview file={file} />
        <span>
          <input type="checkbox" checked={selected.includes(file)}
            onChange={event => onSelect(pack.files.filter(item =>
              item === file ? event.target.checked : selected.includes(item)))} />
          Photo {i + 1}
        </span>
      </label>)}
    </div>
    <button type="button" className="secondary-button" onClick={onClear}>Close photo pack</button>
  </div>;
}
