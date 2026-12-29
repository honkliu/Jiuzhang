import { createTheme, darken, lighten, type PaletteOptions, type Theme } from '@mui/material/styles';
import { createSkinFoundation } from '@/skins/foundation';
import { getSkin, type Skin } from '@/skins';
import { SYSTEM_FONT_STACK } from '@/styles/fonts';

interface ChatPalette {
  /** Other people's messages, the message box and the selected chat. */
  incoming: string;
  own: string;
  ownText: string;
  /** Search, room fields and small round buttons. */
  pill: string;
  faint: string;
  accent: string;
  onAccent: string;
  mention: string;
  cell: string;
  tableHead: string;
  code: string;
}

declare module '@mui/material/styles' {
  interface Palette {
    chat?: ChatPalette;
  }
  interface PaletteOptions {
    chat?: ChatPalette;
  }
}

/** Matches Teams at every width: 14px on 20px lines, and 12px for small text. */
export const chatTextSize = '0.875rem';
export const chatLineHeight = 20 / 14;
export const chatSmallTextSize = '0.75rem';

/** WeChat and Midnight share the Music page's colours; the other skins keep their own. */
const basePalettes: Partial<Record<Skin['id'], PaletteOptions>> = {
  glass: {
    primary: { main: '#00cc70' },
    background: { default: '#f3f4f7', paper: '#ffffff' },
    text: { primary: '#212223', secondary: '#7f7f7f' },
  },
  midnight: {
    primary: { main: '#00cc70' },
    background: { default: '#0d0d0d', paper: '#1e1e1f' },
    text: { primary: '#ffffff', secondary: '#8e8e8f' },
    divider: '#343436',
  },
};

function chatPalette({ palette }: Theme, musicAccent: boolean): ChatPalette {
  const { paper } = palette.background;
  const accent = musicAccent
    ? { accent: '#00f268', onAccent: '#000000' }
    : { accent: palette.primary.main, onAccent: palette.primary.contrastText };
  return palette.mode === 'dark' ? {
    incoming: lighten(paper, 0.07),
    own: '#0d5a37',
    ownText: '#ffffff',
    pill: 'rgba(255,255,255,.12)',
    faint: 'rgba(255,255,255,.3)',
    mention: '#00cc70',
    cell: 'rgba(255,255,255,.16)',
    tableHead: 'rgba(255,255,255,.06)',
    code: 'rgba(255,255,255,.09)',
    ...accent,
  } : {
    incoming: musicAccent ? '#f3f4f7' : darken(paper, 0.045),
    own: '#c9f6db',
    ownText: '#14261c',
    pill: 'rgba(163,177,191,.2)',
    faint: 'rgba(0,0,0,.3)',
    mention: '#00935a',
    cell: 'rgba(0,0,0,.1)',
    tableHead: 'rgba(0,0,0,.03)',
    code: 'rgba(0,0,0,.05)',
    ...accent,
  };
}

export function createChatTheme(skin: Skin): Theme {
  const palette = basePalettes[skin.id];
  const base = createTheme(skin.theme, {
    ...(palette && { palette }),
    typography: { body1: { fontWeight: 400 }, body2: { fontWeight: 400 } },
  });
  return createTheme(base, createSkinFoundation(base, SYSTEM_FONT_STACK), {
    palette: { chat: chatPalette(base, Boolean(palette)) },
  });
}

/** Every skin colour used inside the message list, taken from the skin's chat theme. */
function messageColors({ palette, components }: Theme) {
  const avatar = components?.MuiAvatar?.styleOverrides?.root as { background: string };
  const popover = components?.MuiPopover?.styleOverrides?.paper as { boxShadow: string };
  return {
    ...palette.chat!,
    paper: palette.background.paper,
    canvas: palette.background.default,
    text: palette.text.primary,
    textSecondary: palette.text.secondary,
    divider: palette.divider,
    error: palette.error.main,
    selected: palette.action.selected,
    avatar: avatar.background,
    popoverShadow: popover.boxShadow,
  };
}

export function messageColorVariables(chatTheme: Theme): Record<string, string> {
  return Object.fromEntries(
    Object.entries(messageColors(chatTheme)).map(([name, value]) => [`--skin-${name}`, value]),
  );
}

function createMessageTheme(): Theme {
  const base = createChatTheme(getSkin('glass'));
  const colors = messageColors(base);
  const names = Object.keys(colors) as Array<keyof typeof colors>;
  const v = Object.fromEntries(names.map((name) => [name, `var(--skin-${name})`])) as typeof colors;
  const chatNames = Object.keys(base.palette.chat!) as Array<keyof ChatPalette>;
  return createTheme(base, {
    palette: {
      background: { paper: v.paper, default: v.canvas },
      text: { primary: v.text, secondary: v.textSecondary },
      divider: v.divider,
      error: { main: v.error },
      action: { selected: v.selected },
      chat: Object.fromEntries(chatNames.map((name) => [name, v[name]])),
    },
    components: {
      MuiAvatar: { styleOverrides: { root: { background: v.avatar, border: `1px solid ${v.divider}` } } },
      MuiPaper: { styleOverrides: { root: { background: v.paper } } },
      MuiPopover: {
        styleOverrides: {
          paper: { background: v.paper, border: `1px solid ${v.divider}`, boxShadow: v.popoverShadow },
        },
      },
    },
  });
}

/**
 * The message list's theme for every skin. Its colours are the CSS variables above, so changing skin
 * only changes the variables. Controls that calculate colours (Button, IconButton) need `LiveTheme`.
 */
export const messageTheme = createMessageTheme();
