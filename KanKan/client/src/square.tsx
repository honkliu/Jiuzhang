import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import { LanguageProvider } from './i18n/LanguageContext';
import { CssBaseline, ThemeProvider, createTheme } from '@mui/material';
import { DEFAULT_SKIN_ID, getSkin } from './skins';
import { createSkinFoundation } from './skins/foundation';
import { SquarePage } from './components/RoomCall/SquarePage';
import { RoomCallHost } from './components/RoomCall/RoomCallHost';

document.title = 'KanKan Square';

// /square is used standalone by guests, so it always uses the default look and ignores any saved skin.
const baseTheme = createTheme(getSkin(DEFAULT_SKIN_ID).theme);
const theme = createTheme(baseTheme, createSkinFoundation(baseTheme));

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <LanguageProvider fixedLanguage="en">
      <ThemeProvider theme={theme}>
        <CssBaseline />
        <SquarePage />
        <RoomCallHost initialExpanded />
      </ThemeProvider>
    </LanguageProvider>
  </React.StrictMode>
);
