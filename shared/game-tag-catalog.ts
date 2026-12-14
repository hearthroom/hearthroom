// Snapshot of hearthroom/components contracts/game-tags.json at 50f3005a16a4f51ade6130755fdbeb04cd4140c6.
import gameTagCatalog from "./game-tags.json";

export const gameTagById = new Map(gameTagCatalog.tags.map(tag => [tag.id, tag]));
export const adultGameTagIds = gameTagCatalog.tags.filter(tag => tag.adult).map(tag => tag.id);

export function isGameTagId(value: unknown): value is number {
  return typeof value === "number" && gameTagById.has(value);
}
