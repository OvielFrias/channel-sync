import type { ClientNote } from '@/types';

/** Sentence-case names for note types, shared by the notes tab and the overview preview. */
export const NOTE_TYPE_LABEL: Record<ClientNote['type'], string> = {
  PROMO: 'Promo',
  SITE_TEST: 'Site test',
  OTHER: 'Other',
};
