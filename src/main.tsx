import React from 'react';
import ReactDOM from 'react-dom/client';
import { Toaster } from 'sonner';
import '@fontsource-variable/manrope';
import './styles/tailwind.css';
import './styles/workspace.css';
import './lib/i18n';
import App from './App';

// WebView2 uses HTML drag and drop for the play queue. Never navigate the
// app to a dropped file or link. Text inputs still accept dragged URLs.
function preventDropNavigation(event: DragEvent) {
  const types = event.dataTransfer?.types;
  if (
    types?.includes('Files') ||
    (types?.includes('text/uri-list') &&
      !(
        event.target instanceof HTMLElement &&
        event.target.closest('input,textarea')
      ))
  ) {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
  }
}
window.addEventListener('dragover', preventDropNavigation);
window.addEventListener('drop', preventDropNavigation);

// A customizable picker lives in the webview's top layer. Its keyboard
// events must not dismiss the dialog behind it or drive the media player.
// Leave the browser's default selection and focus handling intact.
if (CSS.supports('selector(select:open)')) {
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.target instanceof Element && event.target.closest('select:open'))
        event.stopPropagation();
    },
    true
  );
}

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <App />
    <Toaster position="top-right" richColors closeButton />
  </React.StrictMode>
);
