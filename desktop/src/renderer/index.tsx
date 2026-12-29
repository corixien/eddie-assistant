import { createRoot } from 'react-dom/client';
import { App } from './app.tsx';
import { paintAccent, setAvatar } from './figure.tsx';
import { Dock } from './dock.tsx';
import { ApprovePopup } from './popups.tsx';
import { Ask } from './select.tsx';
import { Snip } from './snip.tsx';
import { WebBrowser } from './web.tsx';

// Hell oder dunkel wie Windows
const light = matchMedia('(prefers-color-scheme: light)');
const theme = () => {
  document.documentElement.dataset.theme = window.eddie.theme ?? (light.matches ? 'light' : 'dark');
  paintAccent();
};
light.addEventListener('change', theme);
theme();

// die eingestellte Figur kommt mit dem Zustand der App
window.eddie.on((name, data) => name === 'state' && setAvatar(data.avatar));
void window.eddie.app('state').then((state) => setAvatar(state.avatar));

const view = new URLSearchParams(location.search).get('view') ?? 'app';
document.body.dataset.view = view;
document.body.dataset.platform = window.eddie.platform ?? 'pc';
const views = { dock: Dock, approve: ApprovePopup, snip: Snip, app: App, web: WebBrowser } as const;
const View = views[view as keyof typeof views] ?? App;
createRoot(document.getElementById('root')!).render(
  <>
    <View />
    <Ask />
  </>,
);
