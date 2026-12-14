// Snapshot of hearthroom/components contracts/game-tags.json at f1110cfbbcce4e62c310cc11b140e34bae7f257a.
import gameTagCatalog from "./game-tags.json";

export const gameTagById = new Map(gameTagCatalog.tags.map(tag => [tag.id, tag]));
export const adultGameTagIds = gameTagCatalog.tags.filter(tag => tag.adult).map(tag => tag.id);

export function isGameTagId(value: unknown): value is number {
  return typeof value === "number" && gameTagById.has(value);
}
