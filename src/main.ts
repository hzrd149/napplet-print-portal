import { mount } from 'svelte';
import { themeGet, themeOnChanged, type Theme } from '@napplet/sdk';
import { runtimeHasDomain } from './domain-availability.js';
import App from './ui/App.svelte';
import './styles.css';

function apply(theme: Theme) {
  for (const [key, value] of Object.entries(theme.colors))
    document.documentElement.style.setProperty('--' + key, value);
}
if (runtimeHasDomain('theme')) {
  themeGet()
    .then(apply)
    .catch(() => {});
  const subscription = themeOnChanged(apply);
  window.addEventListener('pagehide', () => subscription.close(), { once: true });
}
mount(App, { target: document.querySelector('#app')! });
