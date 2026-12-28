/** Room kept free under the top bar and above the bottom bar for what stays when the bars fade out. */
export const BAR_SPACE = 56;

/** See-through controls that stay readable over any picture. */
export const glass = { bgcolor: 'rgba(90,90,90,0.5)', backdropFilter: 'blur(8px)', color: '#fff' } as const;
export const roundButton = {
  ...glass,
  width: 44,
  height: 44,
  '&:hover': { bgcolor: 'rgba(120,120,120,0.6)' },
  '&.Mui-disabled': { bgcolor: 'rgba(90,90,90,0.3)' },
} as const;
export const smallButton = { ...roundButton, width: 32, height: 32, flexShrink: 0 } as const;
export const offButton = { ...roundButton, color: 'error.light' } as const;
export const pill = { ...glass, px: 1.5, py: 0.5, borderRadius: 4, maxWidth: '100%' } as const;
