import type { FunctionComponent } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { useI18n } from '../i18n/LanguageContext';
import { useDesktop } from '../lib/useDesktop';
import { ADVANCED_IDS, hrefFor, type AdvancedId } from '../router';

/**
 * Geavanceerd: zelfstandige onderdelen voor op de computer. Ze hebben een eigen adres en werken
 * los van de gewone taken (eigen bestanden). Op een smal scherm staat er alleen een melding; het
 * menu en de startpagina tonen Geavanceerd daar niet (zie `.desktop-only` in de stijl).
 */
export function AdvancedHome() {
  const { t } = useI18n();
  const a = t.advanced;
  return (
    <>
      <h1 id="page-title" tabIndex={-1}>
        {a.title}
      </h1>
      <p class="lead mobile-only">{a.desktopOnly}</p>
      <div class="desktop-only">
        <p class="lead">{a.intro}</p>
        <ul class="card-grid">
          {ADVANCED_IDS.map((id) => (
            <li key={id}>
              <a class="card" href={hrefFor({ name: 'advancedTool', id })}>
                <h2 class="card__title">{a.tools[id].title}</h2>
                <p class="card__text">{a.tools[id].description}</p>
              </a>
            </li>
          ))}
        </ul>
      </div>
      <p>
        <a href={hrefFor({ name: 'home' })}>{t.allTasks}</a>
      </p>
    </>
  );
}

/** De pagina van één onderdeel, met dezelfde smalle kop als een taak. */
export function AdvancedToolPage({ id }: { id: AdvancedId }) {
  const { t } = useI18n();
  const a = t.advanced;
  const tool = a.tools[id];
  // Op een smal scherm niet laden en starten: het zou toch verborgen blijven. Wordt het venster
  // breder, dan alsnog; eenmaal geladen blijft het staan als het weer smaller wordt (alleen
  // verborgen), zodat lopend werk niet stopt.
  const desktop = useDesktop();
  const opened = useRef(desktop);
  if (desktop) opened.current = true;
  return (
    <>
      <div class="task-head">
        <a class="task-head__back" href={hrefFor({ name: 'advanced' })}>
          {a.back}
        </a>
        <h1 id="page-title" class="task-head__title" tabIndex={-1}>
          {tool.title}
        </h1>
        <p class="task-head__lead">{tool.description}</p>
      </div>
      <p class="lead mobile-only">{a.desktopOnly}</p>
      {/* Op een breed scherm telt dit omhulsel niet mee voor de opmaak: dan vult het werkvak de
          ruimte en scrolt elk vak zelf, zoals bij de taken. */}
      <div class="desktop-only advanced-tool">{opened.current && <Tool id={id} />}</div>
    </>
  );
}

/** Laadt een onderdeel pas als het geopend wordt, zodat de rest van de app er niet zwaarder van wordt. */
const tools: Record<AdvancedId, () => Promise<FunctionComponent>> = {
  rename: async () => (await import('../rename/RenameTool')).RenameTool,
  compare: async () => (await import('../compare/CompareTool')).CompareTool,
  text: async () => (await import('../text/TextTool')).TextTool,
  triage: async () => (await import('../triage/TriageTool')).TriageTool,
  clip: async () => (await import('../clip/ClipTool')).ClipTool,
};

function Tool({ id }: { id: AdvancedId }) {
  const { t } = useI18n();
  const [Component, setComponent] = useState<FunctionComponent | null>(null);
  // Kon het onderdeel niet geladen worden (bijvoorbeeld na een nieuwe versie), dan een melding in
  // plaats van een leeg vak.
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    tools[id]().then(
      (loaded) => {
        if (!cancelled) setComponent(() => loaded);
      },
      () => {
        if (!cancelled) setFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [id]);
  if (failed) {
    return (
      <p class="page-editor__error" role="alert">
        {t.advanced.loadFailed}
      </p>
    );
  }
  return Component ? <Component /> : null;
}
