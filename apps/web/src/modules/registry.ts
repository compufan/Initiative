import type { ComponentType } from 'react';
import vorlesen from './vorlesen/module.js';
import type { RouteObject } from 'react-router-dom';
import messenger from './messenger/module.js';
import media from './media/module.js';
import stickers from './stickers/module.js';
import gifs from './gifs/module.js';
import files from './files/module.js';
import fernseher from './fernseher/module.js';
import calendar from './calendar/module.js';
import expenses from './expenses/module.js';
import polls from './polls/module.js';
import games from './games/module.js';
import profile from './profile/module.js';
import player from './player/module.js';
import anruf from './anruf/module.js';
import gruppenanruf from './gruppenanruf/module.js';
import mitschrift from './mitschrift/module.js';
import dokumente from './dokumente/module.js';
import office from './office/module.js';
import sitzung from './sitzung/module.js';
import aufgaben from './aufgaben/module.js';
import dienste from './dienste/module.js';
import ausleihe from './ausleihe/module.js';
import type {
  AppModuleDefinition,
  ComposerAction,
  MessageAction,
  MessageRendererProps,
  NavItem,
} from './types.js';

/**
 * Registered feature modules.
 *
 * Add a module by creating `modules/<name>/module.ts` and appending it here –
 * navigation, routes, chat renderers and composer actions follow automatically.
 */
export const appModules: AppModuleDefinition[] = [
  messenger,
  media,
  files,
  fernseher,
  calendar,
  expenses,
  games,
  stickers,
  gifs,
  polls,
  profile,
  player,
  anruf,
  gruppenanruf,
  mitschrift,
  dokumente,
  office,
  sitzung,
  aufgaben,
  dienste,
  ausleihe,
  vorlesen,
];

export function moduleRoutes(): RouteObject[] {
  return appModules.flatMap((module) => module.routes ?? []);
}

export function moduleNavItems(): NavItem[] {
  return appModules
    .flatMap((module) => module.nav ?? [])
    .sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
}

export function messageRenderers(): Record<string, ComponentType<MessageRendererProps>> {
  const renderers: Record<string, ComponentType<MessageRendererProps>> = {};
  for (const module of appModules) Object.assign(renderers, module.messageRenderers ?? {});
  return renderers;
}

export function composerActions(): ComposerAction[] {
  return appModules
    .flatMap((module) => module.composerActions ?? [])
    .sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
}

export function messageActions(): MessageAction[] {
  return appModules
    .flatMap((module) => module.messageActions ?? [])
    .sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
}

export function initModules(): () => void {
  const teardowns = appModules.map((module) => module.init?.()).filter(Boolean) as (() => void)[];
  return () => teardowns.forEach((teardown) => teardown());
}
