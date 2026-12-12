import { useEffect, useRef } from 'preact/hooks';
import { useI18n } from '../i18n/LanguageContext';
import { TASK_IDS, hrefFor, type Route } from '../router';
import { LanguageSwitch } from './LanguageSwitch';
import { ThemeToggle } from './ThemeToggle';

/** Het versienummer van deze build, bijvoorbeeld "PR.009". Lokaal staat er "dev". */
export const APP_VERSION: string = import.meta.env.VITE_APP_VERSION || 'dev';

export function Header({ route, version = APP_VERSION }: { route: Route; version?: string }) {
  const { t } = useI18n();
  const nav = useRef<HTMLElement>(null);

  // Op een telefoon is het menu één rij die je zijwaarts schuift: houd de gekozen taak in beeld.
  useEffect(() => {
    const el = nav.current;
    const current = el?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!el || !current) return;
    el.scrollLeft = current.offsetLeft - (el.clientWidth - current.offsetWidth) / 2;
  }, [route]);

  return (
    <header class="site-header">
      <div class="site-header__inner">
        <div class="brand">
          {/* Naam met, klein ernaast, het versienummer; daaronder wat de site is en de belofte. */}
          <div class="brand__top">
            <a class="brand__name" href={hrefFor({ name: 'home' })}>
              {t.appName}
            </a>
            <span class="version" title={`${t.version} ${version}`}>
              {version}
            </span>
          </div>
          <p class="brand__lines">
            <span class="brand__tagline">{t.tagline}.</span>
            <span class="brand__privacy">{t.privacyNote}</span>
          </p>
        </div>
        <nav ref={nav} class="main-nav" aria-label={t.mainMenu}>
          <ul>
            {TASK_IDS.map((id) => {
              const active = route.name === 'task' && route.id === id;
              return (
                <li key={id}>
                  <a
                    href={hrefFor({ name: 'task', id })}
                    aria-current={active ? 'page' : undefined}
                  >
                    {t.tasks[id].title}
                  </a>
                </li>
              );
            })}
            {/* Geavanceerd staat alleen op een breed scherm in het menu. */}
            <li class="desktop-only">
              <a
                href={hrefFor({ name: 'advanced' })}
                aria-current={
                  route.name === 'advanced' || route.name === 'advancedTool' ? 'page' : undefined
                }
              >
                {t.advanced.title}
              </a>
            </li>
          </ul>
        </nav>
        <div class="header-controls">
          <LanguageSwitch />
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}
