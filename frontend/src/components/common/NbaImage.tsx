import { useState, type ImgHTMLAttributes } from "react";
import { normalizeNbaImageUrl } from "../../lib/assets";

const unavailableImage = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="12" fill="#242424"/><text x="50" y="58" text-anchor="middle" font-family="sans-serif" font-size="28" fill="#aaa">N/D</text></svg>'
)}`;

export function NbaImage({ src, alt = "", onError, loading = "lazy", ...props }: ImgHTMLAttributes<HTMLImageElement>) {
  const imageUrl = normalizeNbaImageUrl(src ?? "");
  const [failedUrl, setFailedUrl] = useState<string>();
  const unavailable = !imageUrl || failedUrl === imageUrl;

  return (
    <img
      {...props}
      src={unavailable ? unavailableImage : imageUrl}
      alt={unavailable ? alt || "Immagine non disponibile" : alt}
      title={unavailable ? "Immagine non disponibile" : props.title}
      loading={loading}
      decoding="async"
      onError={(event) => {
        if (!unavailable) {
          console.warn(`[assets] Image unavailable: ${imageUrl}`);
          setFailedUrl(imageUrl);
        }
        onError?.(event);
      }}
    />
  );
}
