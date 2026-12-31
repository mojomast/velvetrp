import { useEffect, useState } from "react";
import type { SceneImageApi } from "../../../../api";
import { findActiveSceneImage, readSceneImagePreferences } from "../sceneImages";

/** The illustration somebody chose for this scene, or null: then the place is painted. */
export function useSceneImage(
  campaignId: string,
  sessionId: string,
  sceneKey: string,
  api: SceneImageApi | undefined,
): string | null {
  const scope = `${campaignId}:${sessionId}:${sceneKey}`;
  const [known, setKnown] = useState<{ scope: string; url: string | null } | null>(null);
  useEffect(() => {
    if (!api) return;
    let current = true;
    const read = () => {
      const { hideImages, reducedBandwidth } = readSceneImagePreferences();
      if (hideImages || reducedBandwidth) return setKnown({ scope, url: null });
      api.getGallery(campaignId, sessionId).then(
        ({ images }) => {
          const image = findActiveSceneImage(images, sceneKey, []);
          if (current) setKnown({ scope, url: image && api.assetUrl(campaignId, image.assetId) });
        },
        () => {},
      );
    };
    read();
    window.addEventListener("scene-image-selected", read);
    window.addEventListener("scene-image-preferences", read);
    return () => {
      current = false;
      window.removeEventListener("scene-image-selected", read);
      window.removeEventListener("scene-image-preferences", read);
    };
  }, [api, campaignId, sessionId, sceneKey, scope]);
  return api && known?.scope === scope ? known.url : null;
}
