import React, { createContext, useCallback, useContext } from 'react';
import { ThemeProvider, useTheme, type Theme } from '@mui/material/styles';

const LiveThemeContext = createContext<Theme | null>(null);

/**
 * Gives `children` a theme that never changes, so a skin change does not re-render them.
 * The theme's colours must be CSS variables for the skin to still show.
 */
export const StaticTheme: React.FC<{ theme: Theme; children: React.ReactNode }> = ({ theme, children }) => {
  const liveTheme = useTheme();
  // MUI merges a theme object into the outer theme, giving a new object on every skin change; a function replaces it.
  const getTheme = useCallback(() => theme, [theme]);
  return (
    <LiveThemeContext.Provider value={liveTheme}>
      <ThemeProvider theme={getTheme}>{children}</ThemeProvider>
    </LiveThemeContext.Provider>
  );
};

/** Restores the current skin's real theme inside `StaticTheme`, for popups whose controls calculate colours from it. */
export const LiveTheme: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const liveTheme = useContext(LiveThemeContext);
  return liveTheme ? <ThemeProvider theme={liveTheme}>{children}</ThemeProvider> : <>{children}</>;
};
