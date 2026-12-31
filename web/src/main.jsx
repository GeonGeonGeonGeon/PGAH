import { createRoot } from 'react-dom/client';
// CSS 순서: 층 선언과 글꼴 → Astryx 초기화·부품·테마 → 허브의 배치
import './base.css';
import '@astryxdesign/core/reset.css';
import '@astryxdesign/core/astryx.css';
import '@astryxdesign/theme-neutral/fonts.css';
import '@astryxdesign/theme-neutral/theme.css';
import './layout.css';
import './chat.css';
import './pages.css';
import './trains.css';
import './phone.css';
import { InternationalizationProvider } from '@astryxdesign/core/i18n';
import { Theme } from '@astryxdesign/core/theme';
import { neutralTheme } from '@astryxdesign/theme-neutral/built';
import korean from '@astryxdesign/core/locales/ko-KR.json';
import { App } from './App.jsx';
import { Guard } from './Guard.jsx';

createRoot(document.getElementById('root')).render(
  <InternationalizationProvider locale="ko-KR" messages={{ 'ko-KR': korean }}>
    <Theme theme={neutralTheme} mode="dark"><Guard name="화면" at="whole"><App /></Guard></Theme>
  </InternationalizationProvider>,
);
