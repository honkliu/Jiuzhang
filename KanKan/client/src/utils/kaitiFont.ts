const FONT_LINK_ID = 'kankan-lxgw-wenkai-font';
const FONT_CSS_URL = 'https://cdn.jsdelivr.net/npm/lxgw-wenkai-webfont@1.7.0/lxgwwenkai-regular.css';

/** Brush-style Chinese font, with the system Kaiti as fallback until the web font has loaded. */
export const KAITI_FONT = "'LXGW WenKai', 'Kaiti SC', 'STKaiti', 'KaiTi', cursive";

export const ensureKaitiFont = () => {
  if (typeof document === 'undefined' || document.getElementById(FONT_LINK_ID)) return;
  const link = document.createElement('link');
  link.id = FONT_LINK_ID;
  link.rel = 'stylesheet';
  link.href = FONT_CSS_URL;
  document.head.appendChild(link);
};
