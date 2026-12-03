import { describe, expect, it } from 'vitest';
import { SCENE_PALETTES } from '../theme/scene';
import { HOUSE_LOOK } from '../viewport/look';
import { DEFAULT_BODY_COLORS } from '../viewport/style';
import { thumbnailLook } from './thumbnail';

describe('the thumbnail look', () => {
  const view = {
    ...HOUSE_LOOK,
    palette: SCENE_PALETTES.navy,
    shading: 'simple' as const,
    edges: 'follow' as const,
    bodyColor: DEFAULT_BODY_COLORS.steel.scene,
  };

  it('is the light theme with the default shading and edges, whatever the view uses', () => {
    const look = thumbnailLook(view);
    expect(look.palette).toBe(SCENE_PALETTES.light);
    expect(look.shading).toBe(HOUSE_LOOK.shading);
    expect(look.edges).toBe(HOUSE_LOOK.edges);
  });

  it("draws uncoloured bodies in the author's default colour", () => {
    expect(thumbnailLook(view).bodyColor).toBe(DEFAULT_BODY_COLORS.steel.scene);
    expect(thumbnailLook(HOUSE_LOOK).bodyColor).toBe(DEFAULT_BODY_COLORS.blue.scene);
  });

  it('draws no ground grid, so the picture shows the model alone', () => {
    expect(thumbnailLook(view).grid.visible).toBe(false);
  });
});
