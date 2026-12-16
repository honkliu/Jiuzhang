import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import { LanguageProvider } from './i18n/LanguageContext';
import { SquarePage } from './components/RoomCall/SquarePage';
import { RoomCallHost } from './components/RoomCall/RoomCallHost';

document.title = 'KanKan Square';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <LanguageProvider fixedLanguage="en">
      <SquarePage />
      <RoomCallHost initialExpanded />
    </LanguageProvider>
  </React.StrictMode>
);
