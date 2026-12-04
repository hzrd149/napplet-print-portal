import { mount } from 'svelte';
import { runtimeHasDomain } from './domain-availability.js';
import { installXpTheme } from './theme-xp/theme-client.js';
import App from './ui/App.svelte';
import './styles.css';

// Authentic Luna is the stylesheet default; follow the shell's colours when it offers them.
document.documentElement.dataset.xpTheme = 'light';
if (runtimeHasDomain('theme')) {
  const close = installXpTheme();
  window.addEventListener('pagehide', close, { once: true });
}
mount(App, { target: document.querySelector('#app')! });
