import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import "./capture-import.css";

export type PhotoPack = { label: string; files: File[]; photoContext?: string };

function LocalPreview({ file, onUnreadable }: { file: File; onUnreadable: () => void }) {
  const [failed, setFailed] = useState(false);
  const [src, setSrc] = useState("");
  useEffect(() => {
    const url = URL.createObjectURL(file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  // Some desktop browsers cannot decode a HEIC until the upload conversion.
  const heif = file.type === "image/heic" || file.type === "image/heif";
  if (failed) return <small>{heif ? "HEIC · no preview" : "Can’t open this photo. Choose a different copy."}</small>;
  return src && <img src={src} loading="lazy" alt="" onError={() => {
    setFailed(true);
    if (!heif) onUnreadable();
  }} />;
}

export function CaptureSelection({ pack, selected, onSelect, onClear, existing = false }: {
  pack: PhotoPack;
  selected: File[];
  onSelect: Dispatch<SetStateAction<File[]>>;
  onClear: () => void;
  existing?: boolean;
}) {
  const [unreadable, setUnreadable] = useState<File[]>([]);
  return <div className="capture-selection">
    <strong>{pack.label}</strong>
    <p>{existing
      ? "Compare with your saved photos below. Select only missing photos to avoid duplicates."
      : "Selected photos will upload privately after you save this listing. The first selection becomes the cover."}</p>
    <div>
      {pack.files.map((file, i) => <label key={file.name}>
        <LocalPreview file={file} onUnreadable={() => {
          setUnreadable(current => [...current, file]);
          onSelect(current => current.filter(other => other !== file));
        }} />
        <span>
          <input type="checkbox" disabled={unreadable.includes(file)} checked={selected.includes(file)}
            onChange={event => onSelect(pack.files.filter(item =>
              item === file ? event.target.checked : selected.includes(item)))} />
          Photo {i + 1}
        </span>
      </label>)}
    </div>
    <button type="button" className="secondary-button" onClick={onClear}>Close photo pack</button>
  </div>;
}
