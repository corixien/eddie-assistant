import { createRoot } from 'react-dom/client';
import { App } from './app.tsx';
import { ApprovePopup, ChatPopup, Dock } from './popups.tsx';

// Hell oder dunkel wie Windows
const light = matchMedia('(prefers-color-scheme: light)');
const theme = () => (document.documentElement.dataset.theme = light.matches ? 'light' : 'dark');
light.addEventListener('change', theme);
theme();

const view = new URLSearchParams(location.search).get('view') ?? 'app';
document.body.dataset.view = view;
const views = { dock: Dock, chat: ChatPopup, approve: ApprovePopup, app: App } as const;
const View = views[view as keyof typeof views] ?? App;
createRoot(document.getElementById('root')!).render(<View />);
