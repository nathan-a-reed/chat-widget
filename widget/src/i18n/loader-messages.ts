/**
 * Strings the loader shows on the host page. They are apart from the frame's messages so the
 * loader bundle carries only these.
 */
export interface LoaderMessages {
  readonly launcher: string;
  readonly frameTitle: string;
}

export const loaderMessages = {
  en: { launcher: 'Voice chat', frameTitle: 'Voice chat' },
} as const satisfies Readonly<Record<string, LoaderMessages>>;
