/** Portrait slot only: landscape and link-preview images never replace it. */
export function hasPublicationCover(portrait: unknown): boolean {
  return typeof portrait === 'string' && portrait.trim().length > 0;
}

export const MODERATED_COVER_PATH = '/images/moderated-cover.webp';
