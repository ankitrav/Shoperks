import { render } from 'preact';
import { App } from './app';

declare module 'preact' {
  namespace JSX {
    interface IntrinsicElements {
      's-app-nav': { children?: preact.ComponentChildren };
      's-link': { href: string; rel?: string; children?: preact.ComponentChildren };
    }
  }
}

const root = document.getElementById('app')!;
root.textContent = '';
render(<App />, root);
