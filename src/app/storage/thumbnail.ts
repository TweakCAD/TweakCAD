/**
 * A project thumbnail: the view drawn once in `thumbnailLook` (the light
 * theme and the default display settings, whatever theme the author uses,
 * the author's default body colour, and no ground grid, so the picture
 * shows the model alone), at twice the thumbnail's size and shrunk to it,
 * so edges and thin lines come out smooth. Encoded as WebP (PNG where WebP
 * is not encoded).
 */
import { HOUSE_LOOK, type SceneLook } from '../viewport/look';
import type { Viewport } from '../viewport/Viewport';

export const THUMBNAIL_SIZE = { width: 800, height: 600 } as const;

/** How many times larger the view is drawn than the thumbnail, before it is shrunk. */
export const THUMBNAIL_SUPERSAMPLE = 2;

/** The look a thumbnail of a view in `view` is drawn in: the house look with the view's default body colour, without the ground grid. */
export function thumbnailLook(view: SceneLook): SceneLook {
  return { ...HOUSE_LOOK, bodyColor: view.bodyColor, grid: { ...HOUSE_LOOK.grid, visible: false } };
}

export async function viewThumbnail(viewport: Viewport, quality = 0.8): Promise<Blob | null> {
  const { width, height } = THUMBNAIL_SIZE;
  const drawn = viewport.picture(
    thumbnailLook(viewport.getLook()),
    width * THUMBNAIL_SUPERSAMPLE,
    height * THUMBNAIL_SUPERSAMPLE,
  );
  if (!drawn) return null;
  const picture = new OffscreenCanvas(width, height);
  const ctx = picture.getContext('2d');
  if (!ctx) return null;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(drawn, 0, 0, width, height);
  try {
    return await picture.convertToBlob({ type: 'image/webp', quality });
  } catch {
    try {
      return await picture.convertToBlob({ type: 'image/png' });
    } catch {
      return null;
    }
  }
}
